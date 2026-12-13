// What the pages of settings have in common: the way back, and where a page was when somebody comes back to it.
import { useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useCallback, type ReactNode } from 'react'
import { Button } from '@web/components/ui/button'

/** To where they came from; `to` when igor was opened right here. */
export function BackButton({ to }: { to: string }) {
  const navigate = useNavigate()
  const { history } = useRouter()
  const canGoBack = useCanGoBack()
  return (
    <Button variant="quiet" size="icon-sm" aria-label="Back" onClick={() => (canGoBack ? history.back() : void navigate({ href: to, replace: true }))}>
      <ArrowLeft />
    </Button>
  )
}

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
