// The computer's first start, small, while something else is being done. Nothing when it's there.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { useComputerSetup } from '@web/components/computer/computer-setup'
import { Button } from '@web/components/ui/button'
import { Tooltip } from '@web/components/ui/tooltip'
import { api } from '@client/api'
import { cn } from '@client/format'
import { keys } from '@client/queries'

const ROUND = 2 * Math.PI * 9

/** `quiet`: what went wrong is on the page already */
export function ComputerRing({ quiet }: { quiet: boolean }) {
  const c = useComputerSetup()
  const qc = useQueryClient()
  const again = useMutation({ mutationFn: api.startComputer, onSuccess: (now) => qc.setQueryData(keys.computer, now) })
  if (!c || c.state === 'running') return null
  if (c.state !== 'starting' && !c.setup && !again.isPending)
    return quiet ? null : (
      <Button variant="quiet" size="icon" aria-label="The computer couldn’t start. Try again" onClick={() => again.mutate()}>
        <RotateCcw className="text-warning" />
      </Button>
    )
  const done = c.setup?.fraction ?? null
  return (
    <Tooltip label={['Setting up the computer', c.setup?.progress].filter(Boolean).join(' · ')} side="bottom">
      <span
        role="progressbar"
        aria-label="Setting up the computer"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={done === null ? undefined : Math.round(done * 100)}
        className="flex size-9 items-center justify-center"
      >
        <svg viewBox="0 0 24 24" className={cn('size-6 -rotate-90', done === null && 'animate-spin motion-reduce:animate-none')}>
          <circle cx="12" cy="12" r="9" fill="none" strokeWidth="2.5" className="stroke-border-strong" />
          <circle
            cx="12"
            cy="12"
            r="9"
            fill="none"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={ROUND}
            strokeDashoffset={ROUND * (1 - (done ?? 0.25))}
            className="stroke-brand transition-[stroke-dashoffset] duration-700"
          />
        </svg>
      </span>
    </Tooltip>
  )
}
