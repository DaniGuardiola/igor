// Whether igor can be reached, as the stream of its events knows it (app-events.ts). Everything that shows it asks here.
import { useSyncExternalStore } from 'react'
import type { StreamStatus } from './stream'

export type Connection = 'here' | 'away'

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

/** The stream says how it goes. */
export function setConnection(status: StreamStatus) {
  if (status !== 'open') {
    soon ??= setTimeout(set, SAID_AFTER, 'away')
    return
  }
  clearTimeout(soon)
  soon = undefined
  set('here')
}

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

const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/** 'away': igor doesn’t answer, for two seconds now. What was shown stays; nothing is off, empty or gone because of it. */
export const useConnection = () =>
  useSyncExternalStore(
    watch,
    () => now,
    () => now,
  )
