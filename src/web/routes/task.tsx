import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useRouter } from '@tanstack/react-router'
import { ChevronRight, RotateCcw, Square } from 'lucide-react'
import { useState } from 'react'
import type { Agent, Thread } from '@shared/types'
import { api, humanError } from '@client/api'
import { browserTimezone, formatDue } from '@client/format'
import { host } from '@client/host'
import { keys, useAgentBySlug, useAgents, useThreadMeta } from '@client/queries'
import { canRetry, isGoing, lasted } from '@client/tasks'
import { useNow } from '@client/use-now'
import { useThread } from '@client/use-thread'
import { usePlan } from '@screens/panel/later'
import { TaskStory } from '@screens/task'
import { MovedRedirect } from '@web/components/moved-redirect'
import { PageHeader } from '@web/components/shell/app-shell'
import { Button } from '@web/components/ui/button'
import { Empty, LoadError } from '@web/components/ui/misc'
import { useTitle } from '@web/lib/title'

/** One background task: a run of a schedule or a watch, or a helper. */
export function TaskPage() {
  const { slug, threadId } = useParams({ from: '/shell/a/$slug/t/$threadId' })
  const { agent, moved, isLoading, error } = useAgentBySlug(slug)
  const agents = useAgents()
  const task = useThreadMeta(threadId)
  if (moved) return <MovedRedirect slug={moved} />
  if (agent && task.data) return <TaskView key={threadId} agent={agent} task={task.data} />
  const broken = error ? agents : task.error ? task : null
  return (
    <>
      <PageHeader>{null}</PageHeader>
      {broken ? (
        <LoadError text={humanError(broken.error)} onRetry={broken.refetch} loading={broken.isFetching} className="pt-24" />
      ) : !isLoading && !agent ? (
        <Empty title="No assistant by that name" className="pt-24" />
      ) : null}
    </>
  )
}

function TaskView({ agent, task }: { agent: Agent; task: Thread }) {
  const thread = useThread(task.id, { agentId: agent.id })
  const { history } = useRouter()
  const navigate = useNavigate()
  const title = task.title || 'Background task'
  useTitle(title)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        onBack={() => (history.canGoBack() ? history.back() : void navigate({ to: '/a/$slug', params: { slug: agent.slug }, search: { panel: 'background' }, replace: true }))}
        actions={<TaskActions agent={agent} task={task} />}
      >
        <div className="min-w-0 leading-tight">
          <TaskTitle agent={agent} task={task} title={title} />
          <When task={task} />
        </div>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin">
        <div className="mx-auto w-full max-w-[740px] px-4 pt-4 pb-10 sm:px-6">
          <TaskStory agent={agent} task={task} thread={thread} />
        </div>
      </div>
    </div>
  )
}

/** The schedule or the watch it's from is one press away, while there is one. */
function TaskTitle({ agent, task, title }: { agent: Agent; task: Thread; title: string }) {
  const plan = usePlan(agent.id, task.from?.id ?? undefined)
  if (!plan) return <h1 className="truncate text-[15px] font-semibold tracking-tight">{title}</h1>
  return (
    <h1 className="text-[15px] font-semibold tracking-tight">
      <Link
        to="/a/$slug"
        params={{ slug: agent.slug }}
        search={{ panel: 'later', open: task.from!.id! }}
        className="group flex items-center gap-0.5 rounded outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <span className="truncate underline-offset-2 group-hover:underline">{title}</span>
        <ChevronRight className="size-4 shrink-0 text-subtle-foreground" />
      </Link>
    </h1>
  )
}

/** "Today 8:02 · 40 s" */
function When({ task }: { task: Thread }) {
  const run = task.lastRun
  const now = useNow(run?.status === 'running' ? 1_000 : 30_000)
  const took = run?.startedAt && lasted((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt))
  return (
    <p className="truncate text-[12.5px] text-muted-foreground">
      {formatDue(run?.startedAt ?? task.createdAt, browserTimezone(), now)}
      {took ? ` · ${took}` : null}
    </p>
  )
}

function TaskActions({ agent, task }: { agent: Agent; task: Thread }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const act = (what: (id: string) => Promise<unknown>) => async () => {
    setBusy(true)
    try {
      await what(task.id)
    } catch (e) {
      host.error(humanError(e))
    }
    await Promise.all([qc.invalidateQueries({ queryKey: keys.thread(task.id) }), qc.invalidateQueries({ queryKey: keys.tasks(agent.id) })])
    setBusy(false)
  }
  if (isGoing(task))
    return (
      <Button variant="outline" size="sm" onClick={act(api.interrupt)} loading={busy}>
        <Square className="fill-current" /> Stop
      </Button>
    )
  if (canRetry(task))
    return (
      <Button variant="outline" size="sm" onClick={act(api.retryTask)} loading={busy}>
        <RotateCcw /> Try again
      </Button>
    )
  return null
}
