import { Link, useParams } from '@tanstack/react-router'
import { Layers, Settings2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { Agent } from '@shared/types'
import { MovedRedirect } from '@web/components/moved-redirect'
import type { ComposerHandle } from '@web/components/chat/composer'
import { EmptyChat, Suggestions } from '@web/components/chat/empty-chat'
import { NEEDS, showCard, ThreadView } from '@web/components/chat/thread-view'
import { Panel } from '@web/components/panel/panel'
import { usePanel } from '@web/components/panel/use-panel'
import { PageHeader } from '@web/components/shell/app-shell'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Empty, LoadError, Skeleton } from '@web/components/ui/misc'
import { Tooltip } from '@web/components/ui/tooltip'
import { humanError } from '@client/api'
import { useAgentBySlug, useAgents, useProfile, useTasks, useTodos } from '@client/queries'
import { groupTasks } from '@client/tasks'
import { isHello } from '@client/timeline'
import { useThread } from '@client/use-thread'
import { useNow } from '@client/use-now'
import { browserTimezone, cn } from '@client/format'
import { useAsks } from '@screens/panel/parts'
import { dueState } from '@shared/due'
import { threadActivity } from '@shared/thread-reducer'
import { writeLocal } from '@web/lib/storage'
import { LAST_AGENT_KEY } from './index-redirect'

export function ChatPage() {
  const { slug } = useParams({ from: '/shell/a/$slug' })
  const { agent, moved, isLoading, error } = useAgentBySlug(slug)
  const { refetch, isFetching } = useAgents()

  useEffect(() => {
    if (agent) writeLocal(LAST_AGENT_KEY, agent.slug)
  }, [agent])

  if (moved) return <MovedRedirect slug={moved} />
  if (!agent)
    return (
      <>
        <PageHeader>
          {isLoading ? (
            <>
              <Skeleton className="size-[30px] rounded-full" />
              <Skeleton className="h-4 w-24" />
            </>
          ) : null}
        </PageHeader>
        {isLoading ? (
          <div className="mx-auto w-full max-w-[740px] flex-1 space-y-6 px-6 pt-12">
            <Skeleton className="ml-auto h-10 w-52 rounded-[20px]" />
            <Skeleton className="h-4 w-10/12" />
            <Skeleton className="h-4 w-8/12" />
          </div>
        ) : error ? (
          <LoadError text={humanError(error)} onRetry={refetch} loading={isFetching} className="pt-24" />
        ) : (
          <Empty title="No assistant by that name" className="pt-24">
            <Link to="/" className="text-brand-text underline underline-offset-2">
              Go back home
            </Link>
          </Empty>
        )}
      </>
    )
  return <Chat key={agent.mainThreadId} agent={agent} />
}

function Chat({ agent }: { agent: Agent }) {
  const thread = useThread(agent.mainThreadId, { agentId: agent.id, isMain: true })
  const place = usePanel(agent.slug)
  const composer = useRef<ComposerHandle>(null)
  const tasks = useTasks(agent.id)
  const { needs, working } = groupTasks(tasks.data ?? [], useAsks(agent.id))
  const now = useNow()
  const zone = useProfile().data?.timezone ?? browserTimezone()
  const due = useTodos(agent.id).data?.map((t) => (t.done ? 'none' : dueState(t.due, zone, new Date(now)))) ?? []
  const dot = needs.length ? 'bg-warning' : due.includes('late') ? 'bg-destructive' : due.includes('today') ? 'bg-brand' : null
  const activity = isHello(thread.state) ? 'idle' : threadActivity(thread.state)
  const ask = { onSend: thread.send, onType: (text: string) => composer.current?.setText(text) }
  const { messages, hasMore, running } = thread.state
  // nobody has answered their hello yet
  const helloOnly = messages.length > 0 && !hasMore && !running && !thread.pending.length && messages.every((m) => m.role === 'assistant')

  const status = activity === 'working' ? { text: thread.state.activity ? `${thread.state.activity}…`.replace(/……$/, '…') : 'Working…', className: 'text-brand-text' } : null

  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          actions={
            <>
              <Button
                variant="quiet"
                size="icon"
                aria-label={`Background, later and todos${needs.length ? ' (needs you)' : dot ? ' (something is due)' : working.length ? ' (working)' : ''}`}
                tooltip="Background, later & todos"
                aria-expanded={!!place.tab}
                onClick={() => (place.tab ? place.close() : place.show(needs.length ? 'background' : dot ? 'todos' : undefined))}
                className={cn('relative', place.tab && 'bg-accent text-foreground')}
              >
                <Layers strokeWidth={1.75} className={cn(working.length > 0 && 'text-brand-text motion-safe:animate-pulse')} />
                {dot ? <span className={cn('absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-background', dot)} /> : null}
              </Button>
              <Tooltip label={`${agent.name}'s settings`}>
                <Link to="/a/$slug/settings" params={{ slug: agent.slug }} aria-label={`${agent.name}'s settings`} className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
                  <Settings2 strokeWidth={1.75} />
                </Link>
              </Tooltip>
            </>
          }
        >
          <AgentAvatar className="face" name={agent.name} src={agent.avatar} colorOf={agent.folder} size={30} status={activity === 'idle' ? null : activity} />
          <div className="min-w-0 leading-tight">
            <h1 className="truncate text-[15px] font-semibold tracking-tight">{agent.name}</h1>
            {NEEDS[activity] ? (
              <button
                type="button"
                onClick={() => showCard(thread)}
                className="block truncate rounded text-[12.5px] text-warning-foreground outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                {NEEDS[activity]}
              </button>
            ) : (
              <p className={cn('truncate text-[12.5px] text-muted-foreground transition-colors', status?.className)}>{status?.text ?? agent.description}</p>
            )}
          </div>
        </PageHeader>

        <ThreadView
          thread={thread}
          threadId={agent.mainThreadId}
          agent={agent}
          composerRef={composer}
          empty={<EmptyChat agent={agent} {...ask} />}
          end={helloOnly ? <Suggestions agent={agent} {...ask} className="pt-6" /> : null}
        />
      </div>
      <Panel agent={agent} place={place} />
    </div>
  )
}
