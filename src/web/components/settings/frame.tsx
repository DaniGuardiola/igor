// What the pages of settings have in common: where a page was when somebody comes back to it.
import { useRouter } from '@tanstack/react-router'
import { useCallback, type ReactNode } from 'react'

const kept = new Map<string, number>()

/** The page’s one column. It scrolls, and Back finds it where it was. `of`: what's in it now, which may come later than its address. */
export function Column({ of, children }: { of: string; children: ReactNode }) {
  const { history } = useRouter()
  const keep = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return
      const at = history.location.state.__TSR_key ?? ''
      el.scrollTop = kept.get(at) ?? 0
      const note = () => void kept.set(at, el.scrollTop)
      el.addEventListener('scroll', note, { passive: true })
      return () => el.removeEventListener('scroll', note)
    },
    [of, history],
  )
  return (
    <div ref={keep} className="min-h-0 flex-1 scroll-pb-24 overflow-y-auto scrollbar-thin">
      <div className="mx-auto w-full max-w-[640px] px-4 pb-12 sm:px-6">{children}</div>
    </div>
  )
}
