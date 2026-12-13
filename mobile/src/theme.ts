// Light or dark: as the phone is, unless the person says otherwise here.
import { useSyncExternalStore } from 'react'
import { Uniwind } from 'uniwind'
import { host } from '@client/host'

export type ThemePref = 'system' | 'light' | 'dark'
const KEY = 'theme'

const read = () => (host.store.get(KEY) ?? 'system') as ThemePref
let pref = read()
if (pref !== 'system') Uniwind.setTheme(pref)

const watchers = new Set<() => void>()
export function setTheme(next: ThemePref) {
  pref = next
  host.store.set(KEY, next === 'system' ? null : next)
  Uniwind.setTheme(next)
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
