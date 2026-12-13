// Whether igor can be reached, as the stream of its events knows it (app-events.ts), and whether it still lets this client in
// (send.ts). Everything that shows it asks here.
import { useSyncExternalStore } from 'react'
import type { StreamStatus } from './stream'

export type Connection = 'here' | 'away' | 'signed-out'

/** most gaps are shorter than this, and nobody needs to hear of them */
const SAID_AFTER = 2_000

let now: Connection = 'here'
let soon: ReturnType<typeof setTimeout> | undefined
const watchers = new Set<() => void>()
const waiting = new Set<() => void>()

function set(next: Connection) {
  if (next === now) return
  now = next
  for (const fn of watchers) fn()
}

/** How it goes. Signed out is said at once, and stays until igor lets this client in again. */
export function setConnection(status: StreamStatus) {
  if (status === 'connecting' || status === 'reconnecting') {
    soon ??= setTimeout(() => now === 'here' && set('away'), SAID_AFTER)
    return
  }
  clearTimeout(soon)
  soon = undefined
  set(status === 'open' ? 'here' : status)
}
export const connection = () => now

/** igor is back: whoever waited for that goes on. */
export function backAgain() {
  for (const fn of waiting) {
    waiting.delete(fn)
    fn()
  }
}

/** Once, the next time igor is back after something may have been missed. Returns what stops waiting. */
export function whenBack(fn: () => void) {
  waiting.add(fn)
  return () => void waiting.delete(fn)
}

/** igor didn't answer, though nothing else says so: it's asked again after this */
const AGAIN = 3_000

/** Once, when it's worth asking igor again after it didn't answer. Returns what stops waiting. */
export function tryAgain(fn: () => void) {
  const stop = whenBack(() => go())
  const soon = now === 'here' ? setTimeout(() => go(), AGAIN) : undefined
  const end = () => {
    stop()
    clearTimeout(soon)
  }
  const go = () => {
    end()
    fn()
  }
  return end
}

const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/**
 * 'away': igor doesn’t answer, for two seconds now. 'signed-out': the sign-in in front of igor is over. What was shown stays;
 * nothing is off, empty or gone because of either.
 */
export const useConnection = () =>
  useSyncExternalStore(
    watch,
    () => now,
    () => now,
  )
