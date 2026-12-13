import { createContext, useContext } from 'react'

interface ShellCtx {
  /** show or hide the navigation: the sidebar where there's room for it, else a drawer */
  toggleNav: () => void
  sidebarHidden: boolean
  openPalette: () => void
}

export const ShellContext = createContext<ShellCtx>({ toggleNav: () => {}, sidebarHidden: false, openPalette: () => {} })
export const useShell = () => useContext(ShellContext)

/** Whoever reads with a screen reader or goes on with the keyboard starts at the new page's title. */
export function focusTitle() {
  const title = document.querySelector<HTMLElement>('main header h1')
  if (!title) return
  title.tabIndex = -1
  title.style.outline = 'none'
  title.focus({ preventScroll: true })
}
