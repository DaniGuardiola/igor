import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Hand, Maximize2, MonitorOff, MousePointerClick, Play, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { ComputerStatus } from '@shared/types'
import { PageHeader } from '@web/components/shell/app-shell'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Skeleton } from '@web/components/ui/misc'
import { Pill, type Tone } from '@web/components/ui/pill'
import { api, humanError } from '@web/lib/api'
import { keys, useAgents, useComputer } from '@web/lib/queries'

const STATE: Record<ComputerStatus['state'], { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'success' },
  starting: { label: 'Starting', tone: 'brand' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  unavailable: { label: 'Unavailable', tone: 'danger' },
}

export function takeoverToken(url: string, id: string) {
  return url.split('/').filter(Boolean).pop() ?? id
}

export function ComputerPage() {
  const qc = useQueryClient()
  const computer = useComputer(5_000)
  const agents = useAgents()
  const [starting, setStarting] = useState(false)
  const [frameKey, setFrameKey] = useState(0)
  const c = computer.data
  const st = c ? STATE[c.state] : null
  const takeover = c?.takeover && (c.takeover.status === 'requested' || c.takeover.status === 'active') ? c.takeover : null
  const who = takeover ? agents.data?.find((a) => a.id === takeover.agentId)?.name.trim() || 'Your assistant' : null

  const start = async () => {
    setStarting(true)
    try {
      const status = await api.startComputer()
      qc.setQueryData(keys.computer, status)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          c?.state === 'running' ? (
            <>
              <Button variant="quiet" size="icon" aria-label="Reload the view" onClick={() => setFrameKey((k) => k + 1)}>
                <RefreshCw strokeWidth={1.75} />
              </Button>
              <a href={c.viewUrl} target="_blank" rel="noopener" aria-label="Open full screen" className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
                <Maximize2 strokeWidth={1.75} />
              </a>
            </>
          ) : null
        }
      >
        <h1 className="text-[15px] font-semibold tracking-tight">Computer</h1>
        {st ? (
          <Pill tone={st.tone} dot pulse={c?.state === 'starting'}>
            {st.label}
          </Pill>
        ) : null}
        {c?.state === 'running' ? (
          <span className="hidden items-center gap-1.5 text-[12.5px] text-muted-foreground md:flex">
            <MousePointerClick className="size-3.5" /> Click and type right in the view. You and the assistants share it.
          </span>
        ) : null}
      </PageHeader>

      {takeover ? (
        <div className="mx-3 mb-2 flex flex-col gap-2 rounded-2xl border border-brand/30 bg-brand-soft/70 px-4 py-3 sm:mx-4 sm:flex-row sm:items-center">
          <Hand className="size-[18px] shrink-0 text-brand" strokeWidth={1.75} />
          <p className="min-w-0 flex-1 text-[14px]">
            <span className="font-medium">{who} needs your hands:</span> <span className="text-muted-foreground">{takeover.reason}</span>
          </p>
          <Link
            to="/takeover/$token"
            params={{ token: takeoverToken(takeover.url, takeover.id) }}
            className={buttonVariants({ variant: 'brand', size: 'sm' })}
          >
            Take over
          </Link>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 px-3 pb-3 sm:px-4 sm:pb-4">
        <div className={`relative h-full overflow-hidden rounded-2xl border shadow-soft ${c?.state === 'running' ? 'bg-[#101010]' : 'bg-card'}`}>
          {computer.isLoading ? (
            <Skeleton className="h-full w-full rounded-none" />
          ) : c?.state === 'running' ? (
            <iframe
              key={frameKey}
              src={c.viewUrl}
              title="The assistants' computer"
              className="absolute inset-0 size-full border-0"
              allow="clipboard-read; clipboard-write; fullscreen; autoplay"
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 bg-muted/40 px-6 text-center">
              <span className="flex size-14 items-center justify-center rounded-2xl bg-card text-muted-foreground shadow-soft">
                <MonitorOff className="size-6" strokeWidth={1.5} />
              </span>
              <div>
                <p className="text-[16px] font-medium">
                  {c?.state === 'starting' ? 'The computer is waking up…' : c?.state === 'unavailable' ? "The computer can't run right now" : 'The computer is off'}
                </p>
                <p className="mt-1 max-w-sm text-[14px] text-muted-foreground">
                  {c?.detail ?? (computer.error ? humanError(computer.error) : 'It starts by itself when an assistant needs it.')}
                </p>
              </div>
              {c?.state === 'stopped' ? (
                <Button onClick={start} loading={starting}>
                  {starting ? null : <Play className="fill-current" />} Start it
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
