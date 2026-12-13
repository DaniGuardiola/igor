// A page that stayed open while igor was updated asks for files the new igor doesn't have. Loading it again is all
// it takes; but not over and over, when that isn't it.
import { whenBack } from '@client/connection'

const KEY = 'igor.reloadedAt'
const PAUSE = 60_000

/** a page's code couldn't be loaded (router.tsx) */
export class MissingPart extends Error {}

/** that, or what browsers and Vite say when a part of the app can't be loaded */
export const isMissingPart = (error: unknown) =>
  error instanceof MissingPart || (error instanceof Error && /dynamically imported module|importing a module script failed|unable to preload css/i.test(error.message))

export const session = () => {
  try {
    return sessionStorage
  } catch {
    return null
  }
}

/** May the page load itself again? Once a minute at most. */
export function mayReload(storage: Pick<Storage, 'getItem' | 'setItem'> | null, now = Date.now()): boolean {
  if (!storage) return false
  try {
    if (now - Number(storage.getItem(KEY) ?? 0) < PAUSE) return false
    storage.setItem(KEY, String(now))
    // where nothing can be remembered, it could go on forever
    return storage.getItem(KEY) === String(now)
  } catch {
    return false
  }
}

const ENTRY = 'script[type=module][src]'
const FIELD = 'input, textarea, select, [contenteditable]'

/** Is this page of an igor from before the one that answers now? Anything else that answers, like a sign-in in front of it, has no say. */
export async function isOutdated(doc: Pick<Document, 'querySelector'> = document, load: typeof fetch = fetch): Promise<boolean> {
  const mine = doc.querySelector(ENTRY)?.getAttribute('src')
  if (!mine) return false
  try {
    const res = await load('/', { cache: 'no-store', headers: { accept: 'text/html' } })
    const theirs = res.ok ? entryOf(await res.text()) : null
    return !!theirs && theirs !== mine
  } catch {
    return false
  }
}

/** the script an index.html of igor's starts with */
export const entryOf = (html: string) => /<script type="module"[^>]* src="(\/assets\/[^"]+)"/.exec(html)?.[1] ?? null

/** Nobody is in the middle of something here: a form, a question, a file on its way, text that isn't saved */
function isFree() {
  const field = document.activeElement?.closest<HTMLInputElement>(FIELD)
  if (field && (field.value ?? field.textContent)) return false
  if (document.querySelector('[role=dialog], [role=alertdialog]')) return false
  // whatever asks before the page is closed has a reason
  return window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
}

/**
 * igor was updated while this page was open: it loads itself again, as soon as that's in nobody's way. Asked each time igor is
 * back after a pause, and then at every page until it's done.
 */
export function keepCurrent(onPage: (look: () => void) => void) {
  let isOld = false
  const look = () => {
    if (isOld && isFree() && mayReload(session())) location.reload()
  }
  const ask = async () => {
    isOld = await isOutdated()
    if (isOld) look()
    else whenBack(ask)
  }
  whenBack(ask)
  onPage(look)
  document.addEventListener('visibilitychange', look)
}
