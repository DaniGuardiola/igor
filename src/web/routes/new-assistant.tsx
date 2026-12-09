// /new: a first assistant comes with everything it needs, one step at a time (first-run.tsx). Any other one starts with whose
// models it thinks with. That makes a draft on the server; the rest happens at /new/<id> (setup.tsx).
import { useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowRight, RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import type { Agent, BrainId, BrainStatus } from '@shared/types'
import { ConnectProvider, isConnected, stopSignIn } from '@web/components/setup/connect-provider'
import { PickProvider } from '@web/components/setup/pick-provider'
import { StepFrame } from '@web/components/setup/step-frame'
import { Logo } from '@web/components/shell/logo'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button } from '@web/components/ui/button'
import { api, humanError } from '@web/lib/api'
import { isDesktopApp } from '@web/lib/desktop'
import { keys, useAgents, useBrains } from '@web/lib/queries'
import { agentName, browserTimezone } from '@web/lib/utils'
import { FirstRun } from './first-run'
import { Splash } from './index-redirect'

export function NewAssistantPage() {
  const brains = useBrains()
  const agents = useAgents()
  const { step } = useSearch({ from: '/new' })
  const error = brains.error ?? agents.error
  const ready = !!brains.data && !!agents.data
  const [shown, setShown] = useState(ready)
  useEffect(() => {
    if (!ready || shown) return
    // like from the welcome, also when this is the first page: after the app's own welcome
    const show = () => (document.startViewTransition ? document.startViewTransition(() => flushSync(() => setShown(true))) : setShown(true))
    if (!isDesktopApp()) return void show()
    // its cover goes when the page has loaded
    let t: ReturnType<typeof setTimeout>
    const uncovered = () => (t = setTimeout(show, 250))
    if (document.readyState === 'complete') uncovered()
    else addEventListener('load', uncovered, { once: true })
    return () => {
      removeEventListener('load', uncovered)
      clearTimeout(t)
    }
  }, [ready, shown])
  // once there is an assistant this page is on its way out: it doesn't turn into the other one
  const [first, setFirst] = useState<boolean | null>(null)
  if (first === null && agents.data) setFirst(!agents.data.some((a) => !a.setup))

  if (error && !ready)
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <Logo className="size-10" />
        <p className="max-w-sm text-muted-foreground">{humanError(error)}</p>
        <Button variant="outline" onClick={() => void Promise.all([brains.refetch(), agents.refetch()])}>
          <RotateCcw /> Try again
        </Button>
      </div>
    )
  if (!shown || !brains.data || !agents.data) return <Splash />
  // Back from the chat, into a first run that's over
  if (!first && step) return <Navigate to="/" replace />
  return first ? <FirstRun brains={brains.data} /> : <Another brains={brains.data} drafts={agents.data.filter((a) => a.setup)} />
}

function Another({ brains, drafts }: { brains: BrainStatus[]; drafts: Agent[] }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [making, setMaking] = useState<BrainId | null>(null)
  /** picked, but not signed in yet */
  const [connecting, setConnecting] = useState<BrainId | null>(null)

  const make = async (brain: BrainId) => {
    if (making) return
    setMaking(brain)
    try {
      const agent = await api.createDraft({ brain, timezone: browserTimezone() })
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => (list ? [...list.filter((a) => a.id !== agent.id), agent] : list))
      void qc.invalidateQueries({ queryKey: keys.agents })
      void navigate({ to: '/new/$agentId', params: { agentId: agent.id } })
    } catch (e) {
      toast.error(humanError(e))
      setMaking(null)
      setConnecting(null)
    }
  }

  const brain = brains.find((b) => b.id === connecting)
  if (brain)
    return (
      <StepFrame
        closable
        onBack={() => {
          stopSignIn(brain.id)
          setConnecting(null)
        }}
      >
        <ConnectProvider brain={brain} onDone={() => void make(brain.id)} />
      </StepFrame>
    )
  return (
    <StepFrame closable>
      <PickProvider title="Pick a provider" brains={brains} busy={making} onPick={(b) => (isConnected(b) ? void make(b.id) : setConnecting(b.id))} />
      {drafts.length > 0 ? (
        <ul className="mt-8 space-y-1">
          {drafts.map((d) => (
            <li key={d.id}>
              <Link
                to="/new/$agentId"
                params={{ agentId: d.id }}
                className="flex items-center gap-3 rounded-2xl px-3 py-2 text-[14px] outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                <AgentAvatar name={d.name} src={d.avatar} size={28} />
                <span className="min-w-0 flex-1 truncate">Continue with {d.name.trim() ? agentName(d) : 'the one you started'}</span>
                <ArrowRight className="size-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </StepFrame>
  )
}
