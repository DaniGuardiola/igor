import { Link, useParams } from '@tanstack/react-router'
import { Layers, Settings2 } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { Agent } from '@shared/types'
import { AgentPanel } from '@web/components/chat/agent-panel'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { MovedRedirect } from '@web/components/moved-redirect'
import type { ComposerHandle } from '@web/components/chat/composer'
import { ThreadView } from '@web/components/chat/thread-view'
import { PageHeader } from '@web/components/shell/app-shell'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Sheet } from '@web/components/ui/dialog'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Tooltip } from '@web/components/ui/tooltip'
import { useAgentBySlug, useBrains, useTasks } from '@client/queries'
import { threadActivity } from '@shared/thread-reducer'
import { suggestionsFor } from '@client/suggestions'
import { useThread } from '@client/use-thread'
import { cn } from '@client/format'
import { writeLocal } from '@web/lib/storage'
import { LAST_AGENT_KEY } from './index-redirect'

export function ChatPage() {
  const { slug } = useParams({ from: '/shell/a/$slug' })
  const { agent, moved, isLoading } = useAgentBySlug(slug)

  useEffect(() => {
    if (agent) writeLocal(LAST_AGENT_KEY, agent.slug)
  }, [agent])

  if (isLoading) return <ChatSkeleton />
  if (moved) return <MovedRedirect slug={moved} />
  if (!agent)
    return (
      <>
        <PageHeader>
          <span />
        </PageHeader>
        <Empty title="No assistant by that name" className="pt-24">
          <Link to="/" className="text-brand-text underline underline-offset-2">
            Go back home
          </Link>
        </Empty>
      </>
    )
  return <Chat key={agent.mainThreadId} agent={agent} />
}

function Chat({ agent }: { agent: Agent }) {
  const thread = useThread(agent.mainThreadId, { agentId: agent.id, isMain: true })
  const [panelOpen, setPanelOpen] = useState(false)
  const composer = useRef<ComposerHandle>(null)
  const tasks = useTasks(agent.id)
  const runningTasks = tasks.data?.filter((t) => t.status === 'running').length ?? 0
  const activity = threadActivity(thread.state)
  const reconnecting = thread.streamStatus === 'reconnecting'

  const status =
    activity === 'approval'
      ? { text: 'Needs your OK', className: 'text-warning-foreground' }
      : activity === 'hands'
        ? { text: 'Needs your hands', className: 'text-warning-foreground' }
        : activity === 'working'
          ? { text: thread.state.activity ? `${thread.state.activity}…`.replace(/……$/, '…') : 'Working…', className: 'text-brand-text' }
          : reconnecting
            ? { text: 'Reconnecting…', className: 'text-muted-foreground' }
            : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <>
            <Button variant="quiet" size="icon" aria-label="Background, later and todos" tooltip="Background, later & todos" onClick={() => setPanelOpen(true)} className="relative">
              <Layers strokeWidth={1.75} />
              {runningTasks > 0 ? (
                <span className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full bg-brand text-[10px] font-semibold text-brand-foreground tabular-nums">
                  {runningTasks}
                </span>
              ) : null}
            </Button>
            <Tooltip label={`${agent.name}'s settings`}>
              <Link to="/a/$slug/settings" params={{ slug: agent.slug }} aria-label={`${agent.name}'s settings`} className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
                <Settings2 strokeWidth={1.75} />
              </Link>
            </Tooltip>
          </>
        }
      >
        <AgentAvatar className="face" name={agent.name} src={agent.avatar} size={30} status={activity === 'idle' ? null : activity} />
        <div className="min-w-0 leading-tight">
          <h1 className="truncate text-[15px] font-semibold tracking-tight">{agent.name}</h1>
          <p className={cn('truncate text-[12.5px] text-muted-foreground transition-colors', status?.className)}>{status?.text ?? agent.description}</p>
        </div>
      </PageHeader>

      <ThreadView thread={thread} threadId={agent.mainThreadId} agent={agent} composerRef={composer} empty={<EmptyChat agent={agent} onPick={(t) => composer.current?.setText(t)} />} />

      <Sheet open={panelOpen} onOpenChange={setPanelOpen} side="right" title={agent.name} showTitle>
        <AgentPanel agent={agent} />
      </Sheet>
    </div>
  )
}

function EmptyChat({ agent, onPick }: { agent: Agent; onPick: (text: string) => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex min-h-[55dvh] flex-col items-center justify-center px-2 text-center">
      <AgentAvatar name={agent.name} src={agent.avatar} size={64} />
      <h2 className="mt-4 text-[22px] font-semibold tracking-tight">Hi, I'm {agent.name}.</h2>
      <p className="mt-1 max-w-sm text-[15px] text-muted-foreground">{agent.description}</p>
      <BrainNotice agent={agent} />
      <div className="mt-7 flex w-full max-w-md flex-col gap-2">
        {suggestionsFor(agent).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onPick(s)}
            className="rounded-2xl border bg-card px-4 py-3 text-left text-[14.5px] shadow-soft transition-all hover:-translate-y-px hover:border-border-strong hover:shadow-float"
          >
            {s}
          </button>
        ))}
      </div>
    </motion.div>
  )
}

/** When its provider can't answer yet: the computer's first start, or a sign-in. */
function BrainNotice({ agent }: { agent: Agent }) {
  const brains = useBrains()
  const brain = brains.data?.find((b) => b.id === agent.brain)
  const computer = useComputerSetup()
  if (!brain || brain.state === 'ready' || brain.state === 'rate_limited') return null
  if (brain.state === 'waiting' && computer && computer.state !== 'running')
    return (
      <div className="mt-6 w-full max-w-md text-left">
        <ComputerSetupCard status={computer} />
      </div>
    )
  return (
    <p className="mt-4 max-w-sm rounded-xl bg-warning-soft px-3 py-2 text-[13.5px] text-warning-foreground">
      {brain.state === 'signed_out' ? `${brain.name} isn’t connected.` : (brain.detail ?? `${brain.name} isn’t answering right now.`)}{' '}
      <Link to="/settings" hash="brains" className="font-medium underline underline-offset-2">
        {brain.state === 'signed_out' ? 'Connect it' : 'Open Settings'}
      </Link>
    </p>
  )
}

function ChatSkeleton() {
  return (
    <div className="flex flex-1 flex-col">
      <PageHeader>
        <Skeleton className="size-[30px] rounded-full" />
        <Skeleton className="h-4 w-24" />
      </PageHeader>
      <div className="mx-auto w-full max-w-[740px] flex-1 space-y-6 px-6 pt-12">
        <Skeleton className="ml-auto h-10 w-52 rounded-[20px]" />
        <Skeleton className="h-4 w-10/12" />
        <Skeleton className="h-4 w-8/12" />
      </div>
    </div>
  )
}
