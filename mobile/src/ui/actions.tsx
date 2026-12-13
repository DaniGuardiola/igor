import { setStringAsync } from 'expo-clipboard'
import { File, Paths } from 'expo-file-system'
import { AndroidHaptics, performAndroidHapticsAsync } from 'expo-haptics'
import { launchImageLibraryAsync } from 'expo-image-picker'
import { openURL } from 'expo-linking'
import { router, type Href } from 'expo-router'
import { shareAsync } from 'expo-sharing'
import { openBrowserAsync } from 'expo-web-browser'
import { host } from '@client/host'
import { Press, type Box } from './base'
import { source } from './source'

/** To a path of igor's, the same one as in the browser. */
export const go = (path: string) => router.push(path as Href)
export const back = () => (router.canGoBack() ? router.back() : router.replace('/'))

/** Goes to a place in igor or on the web, or opens a file in the app for its kind, under the name in `download`. Without one it can be shared. */
export const Link = ({ href, download, ...rest }: Box & { href: string; download?: string }) => <Press onPress={() => (download ? void hand(href, download) : follow(href))} {...rest} />

async function hand(href: string, name: string) {
  try {
    const { uri, headers } = source(href)
    const file = await File.downloadFileAsync(uri, new File(Paths.cache, name.replaceAll('/', '_')), { headers, idempotent: true })
    // Android doesn't see what a file is when its name has a space or an accent
    const kind = { mimeType: new File(Paths.cache, `file${file.extension}`).type || undefined }
    await ((await file.canPreview(kind)) ? file.preview(kind) : shareAsync(file.uri, kind))
  } catch {
    host.error(`Couldn’t get ${name}`)
  }
}

/** In the phone's browser, a page of igor's when it's a path; an address of another kind (mailto:) in the app it's for. */
export async function openWeb(url: string) {
  const { uri } = source(url)
  try {
    await (/^https?:/.test(uri) ? openBrowserAsync(uri) : openURL(uri))
  } catch {
    host.error(`Couldn’t open ${uri}`)
  }
}

/** Where a link in a text leads: to the app when it's a place in igor. */
export function follow(url: string) {
  const path = url.startsWith(`${host.address}/`) ? url.slice(host.address.length) : url
  if (path.startsWith('/')) go(path)
  else void openWeb(path)
}

export const copy = async (text: string) => void (await setStringAsync(text))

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

/** A picture for an assistant, cut to a square, as a data: URL; null when they don't pick one. */
export async function pickAvatar(): Promise<string | null> {
  const { assets } = await launchImageLibraryAsync({ mediaTypes: 'images', allowsEditing: true, aspect: [1, 1], quality: 0.7, base64: true })
  const a = assets?.[0]
  return a?.base64 ? `data:${a.mimeType ?? 'image/jpeg'};base64,${a.base64}` : null
}
