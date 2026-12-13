import { useEffect, useSyncExternalStore } from 'react'
import { readLocal, writeLocal } from './storage'

export type ThemePref = 'system' | 'light' | 'dark'
const KEY = 'igor.theme'
const listeners = new Set<() => void>()

function getPref(): ThemePref {
  const v = readLocal(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

const media = () => window.matchMedia('(prefers-color-scheme: dark)')

export function applyTheme() {
  const pref = getPref()
  const dark = pref === 'dark' || (pref === 'system' && media().matches)
  document.documentElement.classList.toggle('dark', dark)
  colorBars()
}

/** what the page has at its top, when that isn't the app's background */
let own: string | null = null

/** The phone's status bar and the browser's own bars go with the page. index.html does the same before the first paint. */
function colorBars() {
  const dark = document.documentElement.classList.contains('dark')
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', own ?? (dark ? '#131311' : '#fafaf9'))
}

/** For a page with a color of its own up there; null: it hasn't. */
export function useThemeColor(color: string | null) {
  useEffect(() => {
    own = color
    colorBars()
    return () => {
      own = null
      colorBars()
    }
  }, [color])
}

export function setThemePref(pref: ThemePref) {
  writeLocal(KEY, pref === 'system' ? null : pref)
  applyTheme()
  for (const l of listeners) l()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getPref, () => 'system')
}

/** Is the page currently dark (for the toaster, etc.) */
export function useIsDark(): boolean {
  return useSyncExternalStore(
    (fn) => {
      const obs = new MutationObserver(fn)
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
      return () => obs.disconnect()
    },
    () => document.documentElement.classList.contains('dark'),
    () => false,
  )
}

/** Follow the system setting while the preference is "system" */
export function useSystemThemeSync() {
  useEffect(() => {
    const m = media()
    const onChange = () => applyTheme()
    m.addEventListener('change', onChange)
    // it may have changed between the page's first paint (index.html) and now: the Mac app's window does that
    onChange()
    return () => m.removeEventListener('change', onChange)
  }, [])
}
