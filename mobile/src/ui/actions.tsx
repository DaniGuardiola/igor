import { setStringAsync } from 'expo-clipboard'
import { File } from 'expo-file-system'
import { AndroidHaptics, performAndroidHapticsAsync } from 'expo-haptics'
import { launchImageLibraryAsync } from 'expo-image-picker'
import { router, type Href } from 'expo-router'
import { openBrowserAsync } from 'expo-web-browser'
import { host } from '@client/host'
import { Press, type Box } from './base'

/** To a path of igor's, the same one as in the browser. */
export const go = (path: string) => router.push(path as Href)
export const back = () => (router.canGoBack() ? router.back() : router.replace('/'))

export const Link = ({ to, ...rest }: Box & { to: string }) => <Press onPress={() => go(to)} {...rest} />

/** In the phone's browser: a page of igor's when it's a path. */
export const openWeb = (url: string) => void openBrowserAsync(url.startsWith('/') ? host.address + url : url)

export const copy = async (text: string) => void (await setStringAsync(text))

const FEEL = { tap: AndroidHaptics.Context_Click, yes: AndroidHaptics.Confirm, no: AndroidHaptics.Reject }
export const haptic = (kind: keyof typeof FEEL = 'tap') => void performAndroidHapticsAsync(FEEL[kind])

/** A picture the person picks; null when they don't. */
export async function pickImage(): Promise<Blob | null> {
  const { assets } = await launchImageLibraryAsync({ mediaTypes: 'images', quality: 0.9 })
  return assets?.[0] ? new File(assets[0].uri) : null
}
