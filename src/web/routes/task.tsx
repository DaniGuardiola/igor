import { Tooltip } from '@web/components/ui/tooltip'
import { Link, useParams } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import type { Agent } from '@shared/types'
import { ThreadView } from '@web/components/chat/thread-view'
import { MovedRedirect } from '@web/components/moved-redirect'
import { PageHeader } from '@web/components/shell/app-shell'
import { buttonVariants } from '@web/components/ui/button'
import { Empty } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { useAgentBySlug, useThreadMeta } from '@client/queries'
import { useThread } from '@client/use-thread'
import { formatRelative } from '@client/format'
import { useNow } from '@client/use-now'

/** Read-only view of a background task thread (reminder, watch, helper). */
export function TaskPage() {
  const { slug, threadId } = useParams({ from: '/shell/a/$slug/t/$threadId' })
  const { agent, moved, isLoading } = useAgentBySlug(slug)
  if (isLoading) return null
  if (moved) return <MovedRedirect slug={moved} />
  if (!agent) return <Empty title="No assistant by that name" className="pt-24" />
  return <TaskView key={threadId} agent={agent} threadId={threadId} />
}

function TaskView({ agent, threadId }: { agent: Agent; threadId: string }) {
  const meta = useThreadMeta(threadId)
  const thread = useThread(threadId, { agentId: agent.id })
  const now = useNow()
  const running = thread.state.running || meta.data?.status === 'running'
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          running ? (
            <Pill tone="brand" dot pulse>
              Working
            </Pill>
          ) : meta.data?.status === 'error' ? (
            <Pill tone="danger" dot>
              Problem
            </Pill>
          ) : (
            <Pill tone="neutral">Done</Pill>
          )
        }
      >
        <Tooltip label={`Back to ${agent.name}`}>
          <Link to="/a/$slug" params={{ slug: agent.slug }} aria-label={`Back to ${agent.name}`} className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}>
            <ArrowLeft />
          </Link>
        </Tooltip>
        <div className="min-w-0 leading-tight">
          <h1 className="truncate text-[15px] font-semibold tracking-tight">{meta.data?.title || 'Background task'}</h1>
          <p className="truncate text-[12.5px] text-muted-foreground">
            {agent.name} · in the background{meta.data ? ` · ${formatRelative(meta.data.createdAt, now)}` : ''}
          </p>
        </div>
      </PageHeader>
      <ThreadView thread={thread} threadId={threadId} agent={agent} readOnly empty={<Empty title="Nothing here yet" className="pt-24" />} />
    </div>
  )
}
