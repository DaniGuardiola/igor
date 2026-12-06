// "Back to setting up <name>": an action card or a link in the setup panel took you somewhere else in
// the app (Settings, a connector). The pages in the shell then offer a way straight back to the
// setup chat. Per tab (sessionStorage); cleared when you go back, finish or discard.
import { useSyncExternalStore } from 'react'

const KEY = 'igor.returnToSetup'
const listeners = new Set<() => void>()

function read(): string | null {
  try {
    return sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}

function write(agentId: string | null) {
  try {
    if (agentId) sessionStorage.setItem(KEY, agentId)
    else sessionStorage.removeItem(KEY)
  } catch {
    // blocked storage: there's just no shortcut back
  }
  for (const fn of listeners) fn()
}

/** call before leaving the setup page for another page */
export const markReturnToSetup = (agentId: string) => write(agentId)
export const clearReturnToSetup = () => write(null)

/** the draft to offer a way back to, if any */
export function useReturnToSetup(): string | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    read,
    () => null,
  )
}
