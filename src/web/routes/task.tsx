import { Link, useParams } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Agent, Thread } from '@shared/types'
import { ApiError, humanError } from '@client/api'
import { cn } from '@client/format'
import { useAgentBySlug, useAgents, useThreadMeta } from '@client/queries'
import { useThread } from '@client/use-thread'
import { usePlan } from '@screens/panel/later'
import { CallStory, useIsOn } from '@screens/call'
import { TaskStory } from '@screens/task'
import { CallWhen, TaskAction, TaskWhen } from '@screens/task-bar'
import { MovedRedirect } from '@web/components/moved-redirect'
import { PageHeader } from '@web/components/shell/app-shell'
import { Empty, LoadError } from '@web/components/ui/misc'
import { useTitle } from '@web/lib/title'

/** One background task: a run of a schedule or a watch, or a helper. Or a voice call. */
export function TaskPage() {
  const { slug, threadId } = useParams({ from: '/shell/a/$slug/t/$threadId' })
  const { agent, moved, isLoading, error } = useAgentBySlug(slug)
  const agents = useAgents()
  const task = useThreadMeta(threadId)
  if (moved) return <MovedRedirect slug={moved} />
  if (agent && task.data) return task.data.kind === 'call' ? <CallView key={threadId} agent={agent} call={task.data} /> : <TaskView key={threadId} agent={agent} task={task.data} />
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
    <Story
      back={`${chatPath(agent)}?panel=background`}
      title={<TaskTitle agent={agent} task={task} title={title} />}
      when={<TaskWhen task={task} />}
      actions={<TaskAction agent={agent} task={task} />}
    >
      <TaskStory agent={agent} task={task} thread={thread} />
    </Story>
  )
}

function CallView({ agent, call }: { agent: Agent; call: Thread }) {
  const thread = useThread(call.id, { agentId: agent.id })
  useTitle(call.title)
  // one that ends while they read stays where it is
  const isOn = useIsOn(call.id)
  const [follows, setFollows] = useState(isOn)
  if (isOn && !follows) setFollows(true)
  return (
    <Story follows={follows} back={chatPath(agent)} title={<h1 className="truncate text-[15px] font-semibold tracking-tight">{call.title}</h1>} when={<CallWhen call={call} />}>
      <CallStory agent={agent} thread={thread} />
    </Story>
  )
}

const chatPath = (agent: Agent) => `/a/${encodeURIComponent(agent.slug)}`

/** `follows`: it stays at its end while more comes, unless they scroll up. */
const Story = ({ back, title, when, actions, follows, children }: { back: string; title: ReactNode; when: ReactNode; actions?: ReactNode; follows?: boolean; children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 flex-col">
    <PageHeader back={back} actions={actions}>
      <div className="min-w-0 leading-tight">
        {title}
        {when}
      </div>
    </PageHeader>
    <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin', follows && 'flex flex-col-reverse')}>
      <div className={cn('mx-auto w-full max-w-[740px] px-4 pt-4 pb-10 sm:px-6', follows && 'mb-auto')}>{children}</div>
    </div>
  </div>
)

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
