import { Link, useParams } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import type { Agent, Thread } from '@shared/types'
import { ApiError, humanError } from '@client/api'
import { useAgentBySlug, useAgents, useThreadMeta } from '@client/queries'
import { useThread } from '@client/use-thread'
import { usePlan } from '@screens/panel/later'
import { TaskStory } from '@screens/task'
import { TaskAction, TaskWhen } from '@screens/task-bar'
import { MovedRedirect } from '@web/components/moved-redirect'
import { PageHeader } from '@web/components/shell/app-shell'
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
  const isGone = task.error instanceof ApiError && task.error.status === 404
  const broken = error ? agents : task.error && !isGone ? task : null
  return (
    <>
      <PageHeader>{null}</PageHeader>
      {!isLoading && !agent && !error ? (
        <Empty title="No assistant by that name" className="pt-24" />
      ) : broken ? (
        <LoadError text={humanError(broken.error)} onRetry={broken.refetch} loading={broken.isFetching} className="pt-24" />
      ) : isGone ? (
        <Empty title="This isn’t here any more" className="pt-24">
          <Link to="/a/$slug" params={{ slug }} search={{ panel: 'background' }} className="underline underline-offset-2">
            Background
          </Link>
        </Empty>
      ) : null}
    </>
  )
}

function TaskView({ agent, task }: { agent: Agent; task: Thread }) {
  const thread = useThread(task.id, { agentId: agent.id })
  const title = task.title || 'Background task'
  useTitle(title)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader back={`/a/${encodeURIComponent(agent.slug)}?panel=background`} actions={<TaskAction agent={agent} task={task} />}>
        <div className="min-w-0 leading-tight">
          <TaskTitle agent={agent} task={task} title={title} />
          <TaskWhen task={task} />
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
