// The computer isn't running: what the Screen and Terminal tabs show, and the Start button the Files
// and Health tabs reuse.
import { useQueryClient } from '@tanstack/react-query'
import { MonitorOff, Play } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { ComputerStatus } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { LoadError } from '@web/components/ui/misc'
import { api, humanError } from '@client/api'
import { keys } from '@client/queries'
import { cn } from '@client/format'
import { ComputerSetupCard } from './computer-setup'

/** "Start it", when the computer is stopped (starting and unavailable have nothing to press) */
export function StartComputerButton({ status, size, className }: { status: ComputerStatus | undefined; size?: 'xs' | 'sm' | 'md'; className?: string }) {
  const qc = useQueryClient()
  const [starting, setStarting] = useState(false)
  if (status?.state !== 'stopped') return null
  const start = async () => {
    setStarting(true)
    try {
      const next = await api.startComputer()
      qc.setQueryData(keys.computer, next)
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
      void qc.invalidateQueries({ queryKey: keys.fileRoots })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setStarting(false)
    }
  }
  return (
    <Button onClick={start} loading={starting} size={size} className={className}>
      {starting ? null : <Play className="fill-current" />} Start it
    </Button>
  )
}

export function ComputerOff({ status: c, error, className }: { status: ComputerStatus | undefined; error: unknown; className?: string }) {
  const qc = useQueryClient()
  if (!c && error) return <LoadError text={humanError(error)} onRetry={() => void qc.refetchQueries({ queryKey: keys.computer })} className={cn('h-full justify-center bg-muted/40', className)} />
  // a first start takes minutes: the steps and the download's progress
  if (c?.setup && c.setup.step !== 'start')
    return (
      <div className={cn('flex h-full flex-col items-center justify-center bg-muted/40 px-4', className)}>
        <ComputerSetupCard status={c} className="w-full max-w-md" />
      </div>
    )
  return (
    <div className={cn('flex h-full flex-col items-center justify-center gap-4 bg-muted/40 px-6 text-center', className)}>
      <span className="flex size-14 items-center justify-center rounded-2xl bg-card text-muted-foreground shadow-soft">
        <MonitorOff className="size-6" strokeWidth={1.5} />
      </span>
      <div>
        <p className="text-[16px] font-medium">{c?.state === 'starting' ? 'The computer is waking up…' : c?.state === 'unavailable' ? "The computer can't run right now" : 'The computer is off'}</p>
        <p className="mt-1 max-w-sm text-[14px] break-words text-muted-foreground">{c?.detail ?? 'It starts by itself when an assistant needs it.'}</p>
      </div>
      <StartComputerButton status={c} />
    </div>
  )
}
