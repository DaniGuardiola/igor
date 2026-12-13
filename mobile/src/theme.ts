// Light or dark: as the phone is, unless the person says otherwise here.
import { useSyncExternalStore } from 'react'
import { Appearance } from 'react-native'
import { Uniwind } from 'uniwind'
import { host } from '@client/host'
import { Phone } from '../modules/phone'

export type ThemePref = 'system' | 'light' | 'dark'
const KEY = 'theme'

const read = () => (host.store.get(KEY) ?? 'system') as ThemePref
let pref = read()
// also 'system': after Disconnect the app starts anew in the same process, with the theme it had
Uniwind.setTheme(pref)

// React Native doesn't hear of the phone's getting dark while the app's window is closed
host.onAwake(() => {
  if (pref !== 'system' || !host.awake()) return
  Appearance.setColorScheme('unspecified')
  Uniwind.setTheme(pref)
})

const watchers = new Set<() => void>()
export function setTheme(next: ThemePref) {
  pref = next
  host.store.set(KEY, next === 'system' ? null : next)
  Uniwind.setTheme(next)
  Phone.theme(next)
  for (const fn of watchers) fn()
}
export const useThemePref = () =>
  useSyncExternalStore(
    (fn) => {
      watchers.add(fn)
      return () => void watchers.delete(fn)
    },
    () => pref,
  )
