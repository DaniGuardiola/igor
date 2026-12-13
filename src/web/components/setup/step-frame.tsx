// One thing at a time on an otherwise empty page: the steps of the first run, and a new assistant.
import { Link } from '@tanstack/react-router'
import { ArrowLeft, X } from 'lucide-react'
import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { Logo } from '@web/components/shell/logo'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { Tooltip } from '@web/components/ui/tooltip'
import { cn } from '@web/lib/utils'

/** `at`/`of`: how far along, when it's a series. `closable`: there's an igor to go back to. */
export function StepFrame({ at, of, onBack, closable, children }: { at?: number; of?: number; onBack?: () => void; closable?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="top-bar relative flex h-16 shrink-0 items-center gap-2 px-4 pt-safe sm:px-6 desktop:sticky desktop:top-0 desktop:z-10 desktop:bg-background/85 desktop:backdrop-blur-md">
        <Logo className={cn('mark size-7 desktop:size-6', closable && 'desktop:hidden')} />
        {onBack ? (
          <Button variant="quiet" size="icon" aria-label="Back" className="step-back" onClick={onBack}>
            <ArrowLeft strokeWidth={1.75} />
          </Button>
        ) : null}
        {of ? (
          <div role="img" aria-label={`Step ${(at ?? 0) + 1} of ${of}`} className="pointer-events-none absolute inset-x-0 flex justify-center gap-1.5">
            {Array.from({ length: of }, (_, i) => (
              <span
                key={i}
                style={{ viewTransitionName: `step-${i}` }}
                className={cn('step-dot h-1.5 rounded-full', i === at ? 'w-5 bg-brand' : 'w-1.5', i < (at ?? 0) ? 'bg-brand/45' : i > (at ?? 0) && 'bg-border-strong')}
              />
            ))}
          </div>
        ) : null}
        <div className="flex-1" />
        {closable ? (
          <Tooltip label="Cancel">
            <Link to="/" aria-label="Cancel" className={cn(buttonVariants({ variant: 'quiet', size: 'icon' }), 'step-close')}>
              <X />
            </Link>
          </Tooltip>
        ) : null}
      </header>
      <main className="flex flex-1 flex-col items-center justify-center px-4 pt-4 pb-24 sm:px-6">
        <div className="w-full max-w-[460px]">{children}</div>
      </main>
    </div>
  )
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

/** What leads on. As high as its button, also when there isn't one yet. */
export const Next = ({ children }: { children: ReactNode }) => <div className="mt-8 flex h-11 justify-center">{children}</div>
