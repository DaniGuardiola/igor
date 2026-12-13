import { useLayoutEffect, useRef, type ReactNode } from 'react'

const CAN_FOCUS = 'a[href], button:not(:disabled), input:not(:disabled, [tabindex="-1"]), textarea:not(:disabled)'

/** Rows. When what the keyboard is on goes, with its row or for something else, the keyboard is on the row that's there now, or on what comes after the last one. */
export function List({ children, ...props }: { className?: string; 'aria-label'?: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = ref.current!
    let was: { on: Element; row: number } | null = null
    const focused = ({ target }: FocusEvent) => {
      const on = target as Element
      was = on.matches(':focus-visible') ? { on, row: [...list.children].findIndex((row) => row.contains(on)) } : null
    }
    // it went somewhere else; what is taken away isn't there any more by then, or folds up first
    const left = () => queueMicrotask(() => was?.on.isConnected && !was.on.matches(':focus, [inert] *') && (was = null))
    const changes = new MutationObserver(() => {
      if (!was || was.on.isConnected) return
      const { row } = was
      was = null
      if (document.activeElement !== document.body) return
      const all = [...document.querySelectorAll<HTMLElement>(CAN_FOCUS)]
      const now = list.children[row] ?? list.lastElementChild
      const to = all.find((x) => (now ? now.contains(x) : list.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING))
      to?.focus()
    })
    changes.observe(list, { childList: true, subtree: true })
    list.addEventListener('focusin', focused)
    list.addEventListener('focusout', left)
    return () => {
      changes.disconnect()
      list.removeEventListener('focusin', focused)
      list.removeEventListener('focusout', left)
    }
  }, [])
  return (
    <div ref={ref} role="list" {...props}>
      {children}
    </div>
  )
}
