// The web app inside the desktop app (macos/Window.swift). It is the same app: the shell marks <html> with
// `data-desktop` before the first paint, and styles.css does the rest ("In the desktop app"). The other
// things between them are here.
import { useEffect, useEffectEvent } from 'react'

export const isDesktopApp = () => document.documentElement.hasAttribute('data-desktop')

export const isMac = /Mac|iP(hone|ad|od)/.test(navigator.platform)
/** what opens the list of everything (shell/palette.tsx), as keys are written here */
export const SHORTCUT = isMac ? '⌘K' : 'Ctrl+K'

/** The Mac app's own page for choosing which igor its window shows (src/web/welcome) */
export const CHOOSE_IGOR = 'igor-app://choose'

/** 'sidebar', 'search', 'hang-up' (its window closes: nobody would see that a call is on), or the address of a page in igor ('/settings') */
type Command = 'sidebar' | 'search' | 'hang-up' | `/${string}`

/** Return true when it was for you. When nobody takes a page's address, the shell loads that page. */
export function useDesktopCommand(onCommand: (command: Command) => boolean) {
  const handle = useEffectEvent(onCommand)
  useEffect(() => {
    const on = (e: Event) => {
      if (handle((e as CustomEvent<Command>).detail)) e.preventDefault()
    }
    window.addEventListener('igor:command', on)
    return () => window.removeEventListener('igor:command', on)
  }, [])
}

/** What to say when the microphone is blocked: the web app's browser decides that, the desktop app's Mac does. */
export function microphoneHelp(): [string, { description: string; action?: { label: string; onClick: () => void } }] {
  if (!isDesktopApp()) return ['The microphone is blocked', { description: 'Allow it for igor in your browser, then record again.' }]
  return [
    'igor can’t use the microphone',
    {
      description: 'Allow it in System Settings, under Privacy & Security, Microphone. Then record again.',
      // the one address of the Mac's own that the shell opens (macos/Logic.swift)
      action: { label: 'Open', onClick: () => location.assign('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone') },
    },
  ]
}
