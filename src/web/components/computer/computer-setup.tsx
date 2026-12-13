// The computer while it isn't running: set up or started (a first time takes minutes), off, or why it couldn't start.
import { motion, useReducedMotion } from 'motion/react'
import type { ReactNode } from 'react'
import type { ComputerSetup, ComputerStatus } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { computerTitle, setupWords, useStartComputer } from '@client/computer'
import { cn } from '@client/format'

const progressProps = (fraction: number | null | undefined, words: string) => ({
  role: 'progressbar' as const,
  'aria-label': 'Setting up the computer',
  'aria-valuetext': words,
  ...(fraction == null ? {} : { 'aria-valuenow': Math.round(fraction * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }),
})

/** How far along it is; it keeps moving where nobody knows. */
function SetupBar({ setup, className }: { setup: ComputerSetup | null | undefined; className?: string }) {
  const still = useReducedMotion()
  const fraction = setup?.fraction
  return (
    <div {...progressProps(fraction, setupWords(setup))} className={cn('h-1.5 overflow-hidden rounded-full bg-muted', className)}>
      {fraction != null ? (
        <div className="h-full rounded-full bg-brand transition-[width] duration-700 motion-reduce:transition-none" style={{ width: `${fraction * 100}%` }} />
      ) : still ? (
        <div className="h-full bg-brand/40" />
      ) : (
        <motion.div className="h-full w-2/5 rounded-full bg-brand" animate={{ x: ['-100%', '250%'] }} transition={{ duration: 1.6, ease: 'easeInOut', repeat: Infinity }} />
      )}
    </div>
  )
}

/** The same around something round, like a face. */
export function SetupRing({ setup, size = 80, width = 3, className, children }: { setup: ComputerSetup | null | undefined; size?: number; width?: number; className?: string; children?: ReactNode }) {
  const still = useReducedMotion()
  const fraction = setup?.fraction
  const r = (size - width) / 2
  const circle = { cx: size / 2, cy: size / 2, r, fill: 'none', strokeWidth: width }
  return (
    <div {...progressProps(fraction, setupWords(setup))} className={cn('relative grid place-items-center', className)} style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className={cn('absolute inset-0 -rotate-90', fraction == null && !still && 'animate-spin [animation-duration:1.6s]')} aria-hidden="true">
        <circle {...circle} className="stroke-muted" />
        <circle
          {...circle}
          pathLength={1}
          strokeLinecap="round"
          strokeDasharray={`${fraction ?? (still ? 1 : 0.25)} 1`}
          className={cn('transition-[stroke-dasharray] duration-700 motion-reduce:transition-none', fraction == null && still ? 'stroke-brand/40' : 'stroke-brand')}
        />
      </svg>
      {children}
    </div>
  )
}

/** while it's off or couldn't start; there's nothing to press otherwise */
export function StartComputerButton({ status: c, size = 'sm' }: { status: ComputerStatus | undefined; size?: 'xs' | 'sm' | 'md' }) {
  const { start, starting } = useStartComputer()
  if (c?.state !== 'stopped' && c?.state !== 'unavailable') return null
  return (
    <Button variant="outline" size={size} onClick={start} loading={starting}>
      {c.failed ? 'Try again' : 'Start'}
    </Button>
  )
}

export function ComputerSetupCard({ status: c, className }: { status: ComputerStatus; className?: string }) {
  const { start, starting } = useStartComputer()
  const going = c.state === 'starting' || starting
  return (
    <div className={cn('rounded-2xl border bg-card p-4 text-left shadow-soft sm:p-5', className)}>
      <p className="text-[15px] font-semibold">{computerTitle(going ? { ...c, state: 'starting' } : c)}</p>
      {going ? (
        <div className="mt-3.5">
          <SetupBar setup={c.setup} />
          <p className="mt-2.5 text-[13.5px] text-muted-foreground tabular-nums">{setupWords(c.setup)}</p>
        </div>
      ) : (
        <>
          {c.detail ? <p className="mt-1 text-[13.5px] leading-snug break-words text-muted-foreground">{c.detail}</p> : null}
          <Button variant="outline" size="sm" className="mt-3" onClick={start}>
            {c.failed ? 'Try again' : 'Start'}
          </Button>
        </>
      )}
    </div>
  )
}
