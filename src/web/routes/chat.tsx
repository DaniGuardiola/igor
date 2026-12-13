import { Link, useParams } from '@tanstack/react-router'
import { Layers, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Agent } from '@shared/types'
import { AgentPanel } from '@web/components/chat/agent-panel'
import { MovedRedirect } from '@web/components/moved-redirect'
import type { ComposerHandle } from '@web/components/chat/composer'
import { EmptyChat, Suggestions } from '@web/components/chat/empty-chat'
import { ThreadView } from '@web/components/chat/thread-view'
import { PageHeader } from '@web/components/shell/app-shell'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Sheet } from '@web/components/ui/dialog'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Tooltip } from '@web/components/ui/tooltip'
import { useAgentBySlug, useTasks } from '@client/queries'
import { threadActivity } from '@shared/thread-reducer'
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
  const ask = { onSend: thread.send, onType: (text: string) => composer.current?.setText(text) }
  const { messages, hasMore, running } = thread.state
  // nobody has answered their hello yet
  const helloOnly = messages.length > 0 && !hasMore && !running && !thread.pending.length && messages.every((m) => m.role === 'assistant')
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

      <ThreadView
        thread={thread}
        threadId={agent.mainThreadId}
        agent={agent}
        composerRef={composer}
        empty={<EmptyChat agent={agent} {...ask} />}
        end={helloOnly ? <Suggestions agent={agent} {...ask} /> : null}
      />

      <Sheet open={panelOpen} onOpenChange={setPanelOpen} side="right" title={agent.name} showTitle>
        <AgentPanel agent={agent} />
      </Sheet>
    </div>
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
