// What the pages of settings have in common: the way back, and where a page was when somebody comes back to it.
import { useCanGoBack, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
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

/** The page’s one column. It scrolls, and Back finds it where it was. */
export function Column({ children }: { children: ReactNode }) {
  const at = useRouterState({ select: (s) => s.location.state.__TSR_key ?? '' })
  const keep = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return
      el.scrollTop = kept.get(at) ?? 0
      const note = () => void kept.set(at, el.scrollTop)
      el.addEventListener('scroll', note, { passive: true })
      return () => el.removeEventListener('scroll', note)
    },
    [at],
  )
  return (
    <div ref={keep} className="min-h-0 flex-1 scroll-pb-24 overflow-y-auto scrollbar-thin">
      <div className="mx-auto w-full max-w-[640px] px-4 pb-12 sm:px-6">{children}</div>
    </div>
  )
}
