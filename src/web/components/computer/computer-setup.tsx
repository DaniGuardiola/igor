// The computer while it isn't running: set up or started (a first time takes minutes), off, or why it couldn't start.
import { useQueryClient } from '@tanstack/react-query'
import { motion, useReducedMotion } from 'motion/react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { ComputerSetup, ComputerStatus } from '@shared/types'
import { StepTitle } from '@web/components/setup/step-frame'
import { Button } from '@web/components/ui/button'
import { api, humanError } from '@client/api'
import { keys, useComputer } from '@client/queries'
import { cn } from '@client/format'

/** polls while the computer isn't running; the events cover the rest */
export function useComputerSetup() {
  const first = useComputer()
  const pending = !!first.data && first.data.state !== 'running'
  const c = useComputer(pending ? 2_500 : undefined)
  return c.data
}

/** its state as a title, the same words everywhere */
export const computerTitle = (c: ComputerStatus | undefined) => (c?.state === 'starting' ? 'Setting up the computer' : c?.failed ? 'The computer couldn’t start' : 'The computer is off')

const timeLeft = (seconds: number) => {
  const min = Math.ceil(seconds / 60)
  return seconds < 60 ? 'less than a minute left' : min < 90 ? `${min} min left` : `${Math.round(min / 60)} h left`
}

/** "1.1 of 2.4 GB · 4 min left" */
export function setupWords(s: ComputerSetup | null | undefined): string {
  if (s?.step === 'download') return [s.progress ?? 'Downloading it', s.secondsLeft == null ? null : timeLeft(s.secondsLeft)].filter(Boolean).join(' · ')
  if (s?.step === 'build') return ['Building it', s.progress].filter(Boolean).join(' · ')
  return s?.step === 'test' ? 'Checking it' : 'Starting'
}

const progressProps = (fraction: number | null | undefined, words: string) => ({
  role: 'progressbar' as const,
  'aria-label': 'Setting up the computer',
  'aria-valuetext': words,
  ...(fraction == null ? {} : { 'aria-valuenow': Math.round(fraction * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }),
})

/** How far along it is; it keeps moving where nobody knows. */
export function SetupBar({ setup, className }: { setup: ComputerSetup | null | undefined; className?: string }) {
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

/** Starts the computer. It answers once that has been going for a while. */
export function useStartComputer() {
  const qc = useQueryClient()
  const [starting, setStarting] = useState(false)
  const start = async () => {
    setStarting(true)
    try {
      qc.setQueryData(keys.computer, await api.startComputer())
      for (const queryKey of [keys.brains, keys.computerHealth, keys.fileRoots]) void qc.invalidateQueries({ queryKey })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setStarting(false)
    }
  }
  return { start: () => void start(), starting }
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

/** `page`: it has the screen to itself, with the title and without the card */
export function ComputerSetupCard({ status: c, page = false, className }: { status: ComputerStatus; page?: boolean; className?: string }) {
  const { start, starting } = useStartComputer()
  const going = c.state === 'starting' || starting
  const title = computerTitle(going ? { ...c, state: 'starting' } : c)
  return (
    <div className={cn(page ? 'text-center' : 'rounded-2xl border bg-card p-4 text-left shadow-soft sm:p-5', className)}>
      {page ? <StepTitle>{title}</StepTitle> : <p className="text-[15px] font-semibold">{title}</p>}
      {going ? (
        <div className={page ? 'mx-auto mt-9 max-w-xs' : 'mt-3.5'}>
          <SetupBar setup={c.setup} />
          <p className={cn('mt-2.5 text-muted-foreground tabular-nums', page ? 'text-[15px]' : 'text-[13.5px]')}>{setupWords(c.setup)}</p>
        </div>
      ) : (
        <>
          {c.detail ? (
            <p className={cn('break-words text-muted-foreground', page ? 'mx-auto mt-4 max-w-sm text-[15px] leading-relaxed text-pretty' : 'mt-1 text-[13.5px] leading-snug')}>{c.detail}</p>
          ) : null}
          <Button variant={page ? 'primary' : 'outline'} size={page ? 'lg' : 'sm'} className={page ? 'mt-7' : 'mt-3'} onClick={start}>
            {c.failed ? 'Try again' : 'Start'}
          </Button>
        </>
      )}
    </div>
  )
}
