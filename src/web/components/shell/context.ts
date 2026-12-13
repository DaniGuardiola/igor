import { createContext, useContext } from 'react'

interface ShellCtx {
  /** show or hide the navigation: the sidebar where there's room for it, else a drawer */
  toggleNav: () => void
  sidebarHidden: boolean
  openPalette: () => void
}

export const ShellContext = createContext<ShellCtx>({ toggleNav: () => {}, sidebarHidden: false, openPalette: () => {} })
export const useShell = () => useContext(ShellContext)
