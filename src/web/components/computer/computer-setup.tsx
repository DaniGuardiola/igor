// The computer being set up (the first start: minutes) or starting: what it's doing, how far the
// download is, and what went wrong with a way to try again.
import { useQueryClient } from '@tanstack/react-query'
import { Check, RotateCcw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { ComputerSetupStep, ComputerStatus } from '@shared/types'
import { StepTitle } from '@web/components/setup/step-frame'
import { Button } from '@web/components/ui/button'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@web/lib/api'
import { keys, useComputer, useMachine } from '@web/lib/queries'
import { cn } from '@web/lib/utils'

/** a build on igor's machine takes the download's place */
const STEPS: { ids: ComputerSetupStep[]; label: (s: ComputerSetupStep, machine: string) => string }[] = [
  { ids: ['vm'], label: () => 'Create a small Linux machine' },
  { ids: ['download', 'build'], label: (s, machine) => (s === 'build' ? `Build its software on ${machine} (this takes a while)` : 'Download its software') },
  { ids: ['test'], label: () => 'Check that everything works' },
  { ids: ['start'], label: () => 'Start it' },
]

/** polls while the computer isn't running; the events cover the rest */
export function useComputerSetup() {
  const first = useComputer()
  const pending = !!first.data && first.data.state !== 'running'
  const c = useComputer(pending ? 2_500 : undefined)
  return c.data
}

/** `page`: it has the screen to itself, with the title and without the card */
export function ComputerSetupCard({ status: c, page = false, className }: { status: ComputerStatus; page?: boolean; className?: string }) {
  const machine = useMachine()
  const qc = useQueryClient()
  const [retrying, setRetrying] = useState(false)
  const failed = c.state === 'stopped' || c.state === 'unavailable'
  const retry = async () => {
    setRetrying(true)
    try {
      qc.setQueryData(keys.computer, await api.startComputer())
      void qc.invalidateQueries({ queryKey: keys.brains })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setRetrying(false)
    }
  }
  // "Try again" answers once it has been going for a while: show what it does meanwhile
  if (failed && !c.setup && !retrying)
    return page ? (
      <div className={className} role="status">
        <StepTitle>The computer isn’t ready</StepTitle>
        {c.detail ? <p className="mx-auto mt-4 max-w-sm text-center text-[14.5px] leading-relaxed break-words text-muted-foreground">{c.detail}</p> : null}
        <Button size="lg" className="mx-auto mt-7 flex" onClick={() => void retry()}>
          Try again
        </Button>
      </div>
    ) : (
      <div className={cn('rounded-2xl border border-warning/40 bg-warning-soft/60 p-4 text-left sm:p-5', className)} role="status">
        <p className="flex items-center gap-2 text-[14.5px] font-semibold">
          <TriangleAlert className="size-4 shrink-0 text-warning-foreground" /> Your assistants’ computer isn’t ready
        </p>
        {c.detail ? <p className="mt-1.5 text-[13.5px] leading-snug break-words text-muted-foreground">{c.detail}</p> : null}
        <Button variant="outline" size="sm" className="mt-3" onClick={() => void retry()}>
          <RotateCcw /> Try again
        </Button>
      </div>
    )

  const step = c.setup?.step ?? (c.state === 'starting' ? 'start' : 'vm')
  const at = STEPS.findIndex((s) => s.ids.includes(step))
  return (
    <div className={cn(!page && 'rounded-2xl border bg-card p-4 text-left shadow-soft sm:p-5', className)}>
      {page ? <StepTitle>Setting up the computer</StepTitle> : <p className="text-[14.5px] font-semibold">Getting your assistants’ computer ready</p>}
      <ol className={page ? 'mx-auto mt-9 max-w-xs space-y-4' : 'mt-3.5 space-y-2.5'}>
        {STEPS.map((s, i) => {
          const now = i === at
          const pct = now && c.setup?.fraction != null ? Math.round(c.setup.fraction * 100) : null
          return (
            <li key={s.ids[0]} aria-current={now ? 'step' : undefined} className={cn('flex gap-2.5 leading-5', page ? 'text-[15px]' : 'text-[13.5px]', i > at && 'text-subtle-foreground')}>
              <span className="flex size-5 shrink-0 items-center justify-center">
                {i < at ? (
                  <Check className="size-4 text-success" strokeWidth={2.5} aria-label="Done" />
                ) : now ? (
                  <Spinner className="size-4" />
                ) : (
                  <span className="size-1.5 rounded-full bg-border-strong" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn('flex flex-wrap justify-between gap-x-3', now && 'font-medium')}>
                  {s.label(step, machine)}
                  {now && c.setup?.progress ? <span className="font-normal text-muted-foreground tabular-nums">{c.setup.progress}</span> : null}
                </span>
                {pct != null ? (
                  <span role="progressbar" aria-label="Download" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-muted">
                    <span className="block h-full rounded-full bg-brand transition-[width] duration-700" style={{ width: `${pct}%` }} />
                  </span>
                ) : null}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
