import { getStringAsync, setStringAsync } from 'expo-clipboard'
import { Directory, File, Paths } from 'expo-file-system'
import { AndroidHaptics, performAndroidHapticsAsync } from 'expo-haptics'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import { launchImageLibraryAsync } from 'expo-image-picker'
import { openURL } from 'expo-linking'
import { router, type Href } from 'expo-router'
import { shareAsync } from 'expo-sharing'
import { openBrowserAsync } from 'expo-web-browser'
import { host } from '@client/host'
import { send } from '@client/send'
import { Press, type Box } from './base'

/** A place in igor without its address: '/a/juniper'. Another site's stays as it is. */
const pathOf = (url: string) => (url.startsWith(`${host.address}/`) ? url.slice(host.address.length) : url)

let last = { path: '', at: 0 }
/** To a path of igor's, the same one as in the browser. A second press while the page comes isn't for a second one. */
export function go(path: string) {
  const now = Date.now()
  if (path === last.path && now - last.at < 800) return
  last = { path, at: now }
  router.push(path as Href)
}
export const back = () => (router.canGoBack() ? router.back() : router.replace('/'))

/** Goes to a place in igor or on the web, or opens a file in the app for its kind, under the name in `download`. Without one it can be shared. */
export const Link = ({ href, download, ...rest }: Box & { href: string; download?: string }) => <Press onPress={() => (download ? void hand(href, download) : follow(href))} {...rest} />

async function hand(href: string, name: string) {
  try {
    // not downloadFileAsync: it goes wherever a redirect leads, and takes along what lets this phone in
    const res = await send(pathOf(href))
    if (!res.ok || !res.body) throw new Error(`${res.status}`)
    const folder = new Directory(Paths.cache, 'files')
    folder.create({ idempotent: true })
    const file = new File(folder, name.replaceAll('/', '_'))
    file.create({ overwrite: true })
    await res.body.pipeTo(file.writableStream())
    // Android doesn't see what a file is when its name has a space or an accent
    const kind = { mimeType: new File(Paths.cache, `file${file.extension}`).type || undefined }
    await ((await file.canPreview(kind)) ? file.preview(kind) : shareAsync(file.uri, kind))
  } catch {
    host.error(`Couldn’t get ${name}`)
  }
}

/** Opens a page on the web: one of igor's here, where the phone is signed in, another site's in the browser, and an address of another kind (mailto:) in the app it's for. */
export async function openWeb(url: string) {
  const path = pathOf(url)
  if (path.startsWith('/')) return go(`/web?path=${encodeURIComponent(path)}`)
  try {
    await (/^https?:/.test(url) ? openBrowserAsync(url) : openURL(url))
  } catch {
    host.error(`Couldn’t open ${url}`)
  }
}

/** Where a link in a text leads: to the app's own page when it's a place in igor. */
export function follow(url: string) {
  const path = pathOf(url)
  if (path.startsWith('/')) go(path)
  else void openWeb(path)
}

export const copy = async (text: string) => void (await setStringAsync(text))
/** What was copied last. */
export const paste: (() => Promise<string>) | null = async () => (await getStringAsync()).trim()

const FEEL = { tap: AndroidHaptics.Context_Click, yes: AndroidHaptics.Confirm, no: AndroidHaptics.Reject }
export const haptic = (kind: keyof typeof FEEL = 'tap') => void performAndroidHapticsAsync(FEEL[kind])

/** A text file they pick; null when they don't. */
export async function pickText(): Promise<{ name: string; text: string } | null> {
  const picked = await File.pickFileAsync({})
  return picked.canceled ? null : { name: picked.result.name, text: await picked.result.text() }
}

/** A picture the person picks; null when they don't. */
export async function pickImage(): Promise<Blob | null> {
  const { assets } = await launchImageLibraryAsync({ mediaTypes: 'images', quality: 0.9 })
  return assets?.[0] ? new File(assets[0].uri) : null
}

const SIZE = 256

/** The middle square of a picture they pick, small, as a data: URL; null when they don't pick one. */
export async function pickAvatar(): Promise<string | null> {
  const { assets } = await launchImageLibraryAsync({ mediaTypes: 'images' })
  const picked = assets?.[0]
  if (!picked) return null
  try {
    const side = Math.min(picked.width, picked.height)
    const square = await ImageManipulator.manipulate(picked.uri)
      .crop({ originX: (picked.width - side) / 2, originY: (picked.height - side) / 2, width: side, height: side })
      .resize({ width: SIZE, height: SIZE })
      .renderAsync()
    const { base64 } = await square.saveAsync({ base64: true, compress: 0.88, format: SaveFormat.JPEG })
    return `data:image/jpeg;base64,${base64}`
  } catch {
    host.error('Couldn’t read that image.')
    return null
  }
}
