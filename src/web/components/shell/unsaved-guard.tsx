// Asks before a page with unsaved text is left for another one.
import { useBlocker } from '@tanstack/react-router'
import { forgetUnsaved, hasUnsaved } from '@web/lib/unsaved'
import { Confirm } from '../ui/dialog'

export const UNSAVED = { title: 'Discard your changes?', description: 'What you changed here isn’t saved yet.', confirmLabel: 'Discard', destructive: true }

export function UnsavedGuard() {
  const leaving = useBlocker({
    // to another section of the same page is no leaving
    shouldBlockFn: ({ current, next }) => hasUnsaved() && (current.pathname !== next.pathname || JSON.stringify(current.search) !== JSON.stringify(next.search)),
    enableBeforeUnload: false,
    withResolver: true,
  })
  return (
    <Confirm
      {...UNSAVED}
      open={leaving.status === 'blocked'}
      onOpenChange={(o) => !o && leaving.reset?.()}
      onConfirm={() => {
        forgetUnsaved()
        leaving.proceed?.()
      }}
    />
  )
}
