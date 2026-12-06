// /new — step 1 of making an assistant (first run too): pick the brain it thinks with. Continue makes a
// draft on the server, which greets you right away; the rest happens at /new/<id> (setup.tsx).
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Cable, Check, MenuIcon, Monitor, RotateCcw, Settings, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { Agent, BrainId, BrainStatus } from '@shared/types'
import { ChatGptSignIn } from '@web/components/chatgpt-sign-in'
import { ClaudeSignIn } from '@web/components/claude-sign-in'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { Logo } from '@web/components/shell/logo'
import { BrainMark, brainState } from '@web/components/status'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Menu } from '@web/components/ui/menu'
import { Pill } from '@web/components/ui/pill'
import { api, humanError } from '@web/lib/api'
import { keys, useAgents, useBrains } from '@web/lib/queries'
import { agentName, browserTimezone, cn } from '@web/lib/utils'
import { Splash } from './index-redirect'

const BRAIN_BLURB: Record<BrainId, string> = {
  claude: 'Anthropic’s Claude, through your Claude plan. Thoughtful and careful with words.',
  chatgpt: 'OpenAI’s models, through your ChatGPT plan. Quick and capable.',
}

/** Claude when it's ready (or nothing is), otherwise the first brain that is. */
export function defaultBrain(brains: BrainStatus[]): BrainId {
  const claude = brains.find((b) => b.id === 'claude')
  if (claude?.state === 'ready' || !brains.some((b) => b.state === 'ready')) return 'claude'
  return brains.find((b) => b.state === 'ready')?.id ?? 'claude'
}

export function NewAssistantPage() {
  const brains = useBrains()
  const agents = useAgents()
  const error = brains.error ?? agents.error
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
  if (!brains.data || !agents.data) return <Splash />
  return <PickBrain brains={brains.data} agents={agents.data} />
}

function PickBrain({ brains, agents }: { brains: BrainStatus[]; agents: Agent[] }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const firstRun = !agents.some((a) => !a.setup)
  const drafts = agents.filter((a) => a.setup)
  const [brain, setBrain] = useState<BrainId>(() => defaultBrain(brains))
  const [creating, setCreating] = useState(false)
  const picked = brains.find((b) => b.id === brain)
  const computer = useComputerSetup()
  // the sign-ins happen on the computer: the first time, it's what everything waits for
  const settingUp = computer && computer.state !== 'running' && (firstRun || brains.some((b) => b.state === 'waiting')) ? computer : null
  const canAnswer = picked?.state === 'ready' || picked?.state === 'rate_limited'

  const create = async () => {
    setCreating(true)
    try {
      const agent = await api.createDraft({ brain, timezone: browserTimezone() })
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => (list ? [...list.filter((a) => a.id !== agent.id), agent] : list))
      void qc.invalidateQueries({ queryKey: keys.agents })
      void navigate({ to: '/new/$agentId', params: { agentId: agent.id } })
    } catch (e) {
      toast.error(humanError(e))
      setCreating(false)
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex h-16 shrink-0 items-center gap-3 px-4 pt-safe sm:px-6">
        <Logo className="size-7" />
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

      <main className="flex flex-1 flex-col items-center px-4 pb-6 sm:px-6">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.32, 0.72, 0, 1] }}
          className="flex w-full max-w-[560px] flex-1 flex-col"
        >
          <div className="mb-6 pt-4 sm:pt-12">
            <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] sm:text-[30px]">
              {firstRun ? 'Welcome to igor' : 'A new assistant'}
            </h1>
            <p className="mt-2 text-[15.5px] leading-relaxed text-muted-foreground">
              {firstRun
                ? 'Let’s set up your first assistant. Start by picking the brain they think with. You can switch any time.'
                : 'Start by picking the brain they think with. You can switch any time.'}
            </p>
          </div>

          {drafts.length > 0 ? (
            <div className="mb-5 space-y-2">
              {drafts.map((d) => (
                <Link
                  key={d.id}
                  to="/new/$agentId"
                  params={{ agentId: d.id }}
                  className="flex items-center gap-3 rounded-2xl border border-dashed border-border-strong px-4 py-3 text-[14px] transition-colors hover:bg-accent"
                >
                  <AgentAvatar name={d.name} src={d.avatar} size={28} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{agentName(d)}</span>
                    <span className="block text-[12.5px] text-muted-foreground">You didn’t finish setting this one up.</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-brand">
                    Continue <ArrowRight className="size-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          ) : null}

          <div
            role="radiogroup"
            aria-label="Brain"
            className="space-y-3"
            onKeyDown={(e) => {
              // one tab stop; the arrow keys move the choice (the radio group pattern)
              const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
              if (!step || !(e.target as HTMLElement).matches('[role=radio]')) return
              e.preventDefault()
              const i = brains.findIndex((b) => b.id === brain)
              const next = brains[(i + step + brains.length) % brains.length]
              setBrain(next.id)
              e.currentTarget.querySelector<HTMLElement>(`[data-brain="${next.id}"]`)?.focus()
            }}
          >
            {brains.map((b) => (
              <BrainOption key={b.id} brain={b} selected={b.id === brain} onSelect={() => setBrain(b.id)} />
            ))}
          </div>
          {settingUp ? <ComputerSetupCard status={settingUp} className="mt-4" /> : null}
          {picked && !canAnswer ? (
            <p className="mt-4 text-[13.5px] text-muted-foreground">
              {picked.state === 'waiting'
                ? `You can sign in to ${picked.name} as soon as the computer is up.`
                : picked.state === 'signed_out'
                  ? `Your assistant says hello as soon as ${picked.name} is signed in.`
                  : `Your assistant says hello as soon as ${picked.name} works again.`}
            </p>
          ) : null}

          <div className="flex-1" />
          <div className="mt-8 pb-[max(8px,env(safe-area-inset-bottom))]">
            <div className="flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center">
              <p className="flex-1 text-[13px] leading-snug text-subtle-foreground max-sm:text-center">
                Next, you’ll chat with them to set things up. Rather fill in a form? That’s right there too.
              </p>
              <Button size="lg" variant={canAnswer ? 'primary' : 'outline'} onClick={() => void create()} loading={creating}>
                {canAnswer || picked?.state === 'unavailable' ? 'Continue' : 'Continue without signing in'} <ArrowRight />
              </Button>
            </div>
          </div>
        </motion.div>
      </main>
    </div>
  )
}

function BrainOption({ brain: b, selected, onSelect }: { brain: BrainStatus; selected: boolean; onSelect: () => void }) {
  const st = brainState(b)
  return (
    <div
      className={cn(
        'rounded-2xl border bg-card shadow-soft transition-all',
        selected ? 'border-foreground/70 ring-1 ring-foreground/70' : 'hover:border-border-strong',
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        data-brain={b.id}
        onClick={onSelect}
        className="w-full rounded-2xl p-4 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring sm:p-5"
      >
        <div className="flex items-center gap-3">
          <BrainMark id={b.id} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[16px] font-semibold">{b.name}</span>
              {b.id === 'claude' ? <span className="text-[12px] text-subtle-foreground">recommended</span> : null}
            </div>
            <p className="mt-0.5 text-[13.5px] leading-snug text-muted-foreground">{BRAIN_BLURB[b.id]}</p>
          </div>
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors',
              selected ? 'border-foreground bg-foreground text-background' : 'border-border-strong',
            )}
          >
            {selected ? <Check className="size-3" strokeWidth={3} /> : null}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-[52px]">
          <Pill tone={st.tone} dot>
            {st.label}
          </Pill>
          {b.state !== 'ready' && b.state !== 'waiting' && b.detail ? <span className="min-w-0 text-[13px] break-words text-muted-foreground">{b.detail}</span> : null}
        </div>
      </button>
      {/* the sign-in of the picked one; outside the radio button, which must not hold buttons */}
      {!selected ? null : b.id === 'chatgpt' ? (
        <ChatGptSignIn brain={b} primary className="mr-4 mb-4 ml-[68px] sm:mr-5 sm:mb-5 sm:ml-[72px]" />
      ) : (
        <ClaudeSignIn brain={b} primary className="mr-4 mb-4 ml-[68px] sm:mr-5 sm:mb-5 sm:ml-[72px]" />
      )}
    </div>
  )
}
