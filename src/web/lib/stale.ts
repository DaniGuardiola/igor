// A page that stayed open while igor was updated asks for files the new igor doesn't have. Loading it again is all
// it takes; but not over and over, when that isn't it.
const KEY = 'igor.reloadedAt'
const PAUSE = 60_000

/** a page's code couldn't be loaded (router.tsx) */
export class MissingPart extends Error {}

/** that, or what browsers and Vite say when a part of the app can't be loaded */
export const isMissingPart = (error: unknown) =>
  error instanceof MissingPart || (error instanceof Error && /dynamically imported module|importing a module script failed|unable to preload css/i.test(error.message))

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
