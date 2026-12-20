// igor for Mac and this app come out together, and the Mac updates itself: one that is newer there is out for phones, too.
import Constants from 'expo-constants'
import { openURL } from 'expo-linking'
import { host } from '@client/host'
import { useService } from '@client/queries'

export const VERSION = Constants.expoConfig!.version!

const RELEASES = 'https://github.com/DaniGuardiola/igor/releases'

export function isNewer(version: string, than: string) {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number)) as [number[], number[]]
  const i = a.findIndex((n, at) => n !== b[at])
  return i >= 0 && a[i]! > (b[i] ?? 0)
}

/** The version this app can be, when that's a newer one. */
export function useNewerVersion(): string | null {
  const there = useService().data?.version
  return there && isNewer(there, VERSION) ? there : null
}

/** The browser gets the one for that version, and Android asks the rest. */
export const update = (version: string) => void openURL(`${RELEASES}/download/v${version}/igor.apk`).catch(() => host.error('Couldn’t open the browser'))
