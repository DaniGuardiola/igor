// One thing at a time on an otherwise empty page: the steps of the first run, and a new assistant.
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, X } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react'
import { Logo } from '@web/components/shell/logo'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { Tooltip } from '@web/components/ui/tooltip'
import { useKey } from '@web/welcome/frame'
import { cn } from '@client/format'

interface FrameProps {
  /** how far along, when it's a series */
  at?: number
  of?: number
  onBack?: () => void
  /** there's an igor to go back to */
  closable?: boolean
  /** at the top right */
  corner?: ReactNode
  children: ReactNode
}

/** Escape goes back, and Enter on. */
export function StepFrame({ at = 0, of = 0, onBack, closable, corner, children }: FrameProps) {
  const navigate = useNavigate()
  const main = useRef<HTMLElement>(null)
  const keyboard = useKeyboard()
  useKey('Escape', (e) => {
    if (e.defaultPrevented || e.isComposing) return
    if (onBack) onBack()
    else if (closable) void navigate({ to: '/' })
  })
  useKey('Enter', (e) => {
    if (e.target instanceof Element && e.target.closest('a, button, input, textarea, select')) return
    main.current?.querySelector<HTMLElement>('[data-next=""] button, button[data-next=""], a[data-next=""]')?.click()
  })
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="top-bar relative flex h-16 shrink-0 items-center gap-2 px-4 pt-safe sm:px-6 desktop:sticky desktop:top-0 desktop:z-10 desktop:bg-background/85 desktop:backdrop-blur-md">
        <div className={cn('-ml-2 flex size-11 items-center justify-center desktop:size-9', closable && !onBack && 'desktop:hidden')}>
          {onBack ? (
            <Button variant="quiet" size="icon" aria-label="Back" className="size-full" onClick={onBack}>
              <ArrowLeft className="size-5" strokeWidth={1.75} />
            </Button>
          ) : (
            <Logo className="mark size-7 desktop:size-6" />
          )}
        </div>
        {of ? (
          <div role="img" aria-label={`Step ${at + 1} of ${of}`} className="pointer-events-none absolute inset-x-0 flex justify-center gap-1.5">
            {Array.from({ length: of }, (_, i) => (
              <span
                key={i}
                style={{ viewTransitionName: `step-${i}` }}
                className={cn('step-dot h-1.5 rounded-full', i === at ? 'w-5 bg-brand' : 'w-1.5', i < at ? 'bg-brand/45' : i > at && 'bg-border-strong')}
              />
            ))}
          </div>
        ) : null}
        <div className="flex-1" />
        {corner}
        {closable ? (
          <Tooltip label="Cancel">
            <Link to="/" aria-label="Cancel" className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
              <X />
            </Link>
          </Tooltip>
        ) : null}
      </header>
      <main ref={main} data-keyboard={keyboard ? '' : undefined} style={{ '--keyboard': `${keyboard}px` } as CSSProperties} className="step flex-1 px-4 sm:px-6">
        <div className="step-content mx-auto w-full max-w-[460px]">{children}</div>
      </main>
    </div>
  )
}

/** How much of the page a phone's keyboard covers. Not in browsers that make the page smaller for it, as index.html asks. */
function useKeyboard(): number {
  const [covered, setCovered] = useState(0)
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const look = () => {
      const below = Math.round(window.innerHeight - view.height - view.offsetTop)
      // a little is the browser's own bar, and zoomed in it's something else
      setCovered(view.scale === 1 && below > 100 ? below : 0)
    }
    look()
    view.addEventListener('resize', look)
    view.addEventListener('scroll', look)
    return () => {
      view.removeEventListener('resize', look)
      view.removeEventListener('scroll', look)
    }
  }, [])
  return covered
}

/** It takes the focus the last step leaves behind, unless a field wants it. */
export function StepTitle({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) ref.current?.focus({ preventScroll: true })
  }, [])
  return (
    <h1 ref={ref} tabIndex={-1} className="outline-none text-center text-[26px] leading-tight font-semibold tracking-[-0.02em] text-balance sm:text-[30px]">
      {children}
    </h1>
  )
}

export const BigInput = ({ className, ...props }: ComponentProps<'input'>) => (
  <Input maxLength={60} {...props} className={cn('mx-auto block h-14 max-w-xs rounded-2xl text-center text-[19px] font-medium sm:text-[19px]', className)} />
)

/** What leads on; Enter presses it, unless that takes a `decision`. As high as its button, also when there isn't one yet. */
export const Next = ({ decision = false, children }: { decision?: boolean; children: ReactNode }) => (
  <div data-next={decision ? 'decision' : ''} className="mt-8 flex h-11 justify-center">
    {children}
  </div>
)
