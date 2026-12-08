// /new — making an assistant (the first one, too) starts with whose models it thinks with. That makes a draft on the
// server; the rest, like signing in, happens at /new/<id> (setup.tsx).
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Cable, MenuIcon, Monitor, RotateCcw, Settings, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import type { Agent, BrainId, BrainStatus } from '@shared/types'
import { Logo } from '@web/components/shell/logo'
import { BrainLogo } from '@web/components/status'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Menu } from '@web/components/ui/menu'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@web/lib/api'
import { isDesktopApp } from '@web/lib/desktop'
import { keys, useAgents, useBrains } from '@web/lib/queries'
import { agentName, browserTimezone, cn } from '@web/lib/utils'
import { Splash } from './index-redirect'

export function NewAssistantPage() {
  const brains = useBrains()
  const agents = useAgents()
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
  if (error)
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
  return <PickProvider brains={brains.data} agents={agents.data} />
}

function PickProvider({ brains, agents }: { brains: BrainStatus[]; agents: Agent[] }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const firstRun = !agents.some((a) => !a.setup)
  const drafts = agents.filter((a) => a.setup)
  const [picked, setPicked] = useState<BrainId | null>(null)

  const pick = async (brain: BrainId) => {
    if (picked) return
    setPicked(brain)
    try {
      const agent = await api.createDraft({ brain, timezone: browserTimezone() })
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => (list ? [...list.filter((a) => a.id !== agent.id), agent] : list))
      void qc.invalidateQueries({ queryKey: keys.agents })
      void navigate({ to: '/new/$agentId', params: { agentId: agent.id } })
    } catch (e) {
      toast.error(humanError(e))
      setPicked(null)
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="top-bar flex h-16 shrink-0 items-center gap-3 px-4 pt-safe sm:px-6 desktop:sticky desktop:top-0 desktop:z-10 desktop:bg-background/85 desktop:backdrop-blur-md">
        <Logo className={cn('mark size-7 desktop:size-6', !firstRun && 'desktop:hidden')} />
        <div className="flex-1" />
        {!firstRun ? (
          <Link to="/" aria-label="Cancel" className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
            <X />
          </Link>
        ) : (
          // nothing to go back to yet, but the rest of igor is there to look at (while the computer downloads)
          <Menu
            trigger={
              <Button variant="quiet" size="icon" aria-label="Menu">
                <MenuIcon strokeWidth={1.75} />
              </Button>
            }
            items={[
              { label: 'Computer', icon: <Monitor />, onSelect: () => void navigate({ to: '/computer' }) },
              { label: 'Connectors', icon: <Cable />, onSelect: () => void navigate({ to: '/connectors' }) },
              { label: 'Settings', icon: <Settings />, onSelect: () => void navigate({ to: '/settings' }) },
            ]}
          />
        )}
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-24 sm:px-6">
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: [0.32, 0.72, 0, 1] }} className="w-full max-w-[460px]">
          <h1 className="text-center text-[26px] leading-tight font-semibold tracking-[-0.02em] sm:text-[30px]">Pick a provider</h1>
          <div className="mt-7 grid grid-cols-2 gap-3 sm:mt-8 sm:gap-4">
            {brains.map((b) => (
              <button
                key={b.id}
                type="button"
                aria-busy={picked === b.id}
                onClick={() => void pick(b.id)}
                className={cn(
                  'flex flex-col items-center gap-4 rounded-3xl border bg-card px-4 pt-9 pb-7 shadow-soft transition-all outline-none hover:-translate-y-0.5 hover:border-border-strong hover:shadow-float focus-visible:ring-[3px] focus-visible:ring-ring active:translate-y-0 active:scale-[0.98]',
                  picked && picked !== b.id && 'opacity-50',
                )}
              >
                <span className="flex size-12 items-center justify-center">{picked === b.id ? <Spinner className="size-6" /> : <BrainLogo id={b.id} className="size-12" />}</span>
                <span className="text-[17px] font-semibold">{b.name}</span>
              </button>
            ))}
          </div>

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
        </motion.div>
      </main>
    </div>
  )
}
