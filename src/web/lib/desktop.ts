// The web app inside the desktop app (macos/Window.swift). It is the same app: the shell marks <html> with
// `data-desktop` before the first paint, and styles.css does the rest ("In the desktop app"). This is the one other
// thing between them: what the person picked in the shell's menus.
import { useEffect, useEffectEvent } from 'react'

/** 'sidebar', 'search', or the address of a page in igor ('/settings') */
type Command = 'sidebar' | 'search' | `/${string}`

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
