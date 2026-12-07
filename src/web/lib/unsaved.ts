// Text that was typed and not saved. Leaving it asks first, whichever way: links, menus, back (UnsavedGuard in
// components/shell/unsaved-guard.tsx), and closing or reloading the page.
import { useEffect, useId } from 'react'

const places = new Set<string>()

const onBeforeUnload = (e: BeforeUnloadEvent) => {
  e.preventDefault()
  e.returnValue = ''
}

function mark(place: string, dirty: boolean) {
  const before = places.size
  if (dirty) places.add(place)
  else places.delete(place)
  if (!before && places.size) window.addEventListener('beforeunload', onBeforeUnload)
  if (before && !places.size) window.removeEventListener('beforeunload', onBeforeUnload)
}

/** `dirty`: there are changes here that would be lost */
export function useUnsaved(dirty: boolean) {
  const place = useId()
  useEffect(() => {
    mark(place, dirty)
    return () => mark(place, false)
  }, [place, dirty])
}

export const hasUnsaved = () => places.size > 0

/** The person said so, or it was just saved: go on without asking. */
export function forgetUnsaved() {
  for (const place of places) mark(place, false)
}
