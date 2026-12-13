import { setStringAsync } from 'expo-clipboard'
import { File } from 'expo-file-system'
import { AndroidHaptics, performAndroidHapticsAsync } from 'expo-haptics'
import { launchImageLibraryAsync } from 'expo-image-picker'
import { openURL } from 'expo-linking'
import { router, type Href } from 'expo-router'
import { openBrowserAsync } from 'expo-web-browser'
import { useContext, useState } from 'react'
import { host } from '@client/host'
import { Hold, openFile } from '../files'
import { Press, Spinner, type Box } from './base'

/** A place in igor without its address: '/a/juniper'. Another site's stays as it is. */
const pathOf = (url: string) => (url.startsWith(`${host.address}/`) ? url.slice(host.address.length) : url)

/** To a path of igor's, the same one as in the browser. */
export const go = (path: string) => router.push(path as Href)
export const back = () => (router.canGoBack() ? router.back() : router.replace('/'))

/** Goes to a place in igor or on the web, or opens a file in the app for its kind, under the name in `download`. */
export function Link({ href, download, children, ...rest }: Box & { href: string; download?: string }) {
  const hold = useContext(Hold)
  const [isComing, setComing] = useState(false)
  const file = download ? { src: href, name: download } : null
  const open = async () => {
    if (!file) return follow(href)
    // one that's here already needs no sign of it
    const soon = setTimeout(setComing, 250, true)
    await openFile(file)
    clearTimeout(soon)
    setComing(false)
  }
  return (
    <Press onPress={() => void open()} onLongPress={file && hold ? () => hold(file) : undefined} disabled={isComing} {...rest}>
      {children}
      {isComing ? <Spinner /> : null}
    </Press>
  )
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
