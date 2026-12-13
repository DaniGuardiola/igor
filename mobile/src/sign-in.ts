// Asks for the sign-in in front of igor; it's shown in igor-page.tsx.
import { useSyncExternalStore } from 'react'
import { Phone } from '../modules/phone'

export interface Asked {
  address: string
  done: (isIn: boolean) => void
}
let asked: Asked | null = null
const watchers = new Set<() => void>()
const set = (next: Asked | null) => {
  asked = next
  for (const fn of watchers) fn()
}
const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/** Opens the sign-in in front of this address. True: there is a new cookie for it, and `then` is done. Never by a link: it forgets the sign-in there was. */
export function signIn(address: string, then?: () => Promise<void>): Promise<boolean> {
  asked?.done(false)
  // so a cookie there means a new one; the team's stay, and where its session goes on nothing has to be typed
  Phone.dropCookies(address)
  return new Promise((resolve) =>
    set({
      address,
      done: async (isIn) => {
        // a wrong account isn't remembered
        if (!isIn) Phone.dropCookies()
        else await then?.()
        set(null)
        resolve(isIn)
      },
    }),
  )
}
export const useAsked = () => useSyncExternalStore(watch, () => asked)
