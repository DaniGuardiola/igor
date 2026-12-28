import { useLocalSearchParams } from 'expo-router'
import { ApiError, humanError } from '@client/api'
import { useThreadMeta } from '@client/queries'
import { useThread } from '@client/use-thread'
import { usePlan } from '@screens/panel/later'
import { CallStory, useIsOn } from '@screens/call'
import { TaskStory } from '@screens/task'
import { CallWhen, TaskAction, TaskWhen } from '@screens/task-bar'
import type { Agent, Thread } from '@shared/types'
import { Empty, go, Icon, LoadError, Page, Press, Text } from '@ui'
import { ChevronRight } from '@ui/icons'
import { useRouteAgent } from '../../../../src/route-agent'

/** One background task: a run of a schedule or a watch, or a helper. Or a voice call. */
export default function TaskPage() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { agent, trouble } = useRouteAgent()
  const task = useThreadMeta(id)
  if (agent && task.data) return task.data.kind === 'call' ? <Call agent={agent} call={task.data} /> : <Task agent={agent} task={task.data} />
  if (task.error instanceof ApiError && task.error.status === 404)
    return (
      <Page>
        <Empty title="This task isn’t here any more" />
      </Page>
    )
  return <Page>{trouble ?? (task.error ? <LoadError text={humanError(task.error)} onRetry={() => void task.refetch()} loading={task.isFetching} /> : null)}</Page>
}

function Task({ agent, task }: { agent: Agent; task: Thread }) {
  const thread = useThread(task.id, { agentId: agent.id })
  return (
    <Page title={<Title agent={agent} task={task} />} detail={<TaskWhen task={task} />} actions={<TaskAction agent={agent} task={task} />}>
      <TaskStory agent={agent} task={task} thread={thread} />
    </Page>
  )
}

function Call({ agent, call }: { agent: Agent; call: Thread }) {
  const thread = useThread(call.id, { agentId: agent.id })
  return (
    <Page title={call.title} detail={<CallWhen call={call} />} follows={useIsOn(call.id)}>
      <CallStory agent={agent} thread={thread} />
    </Page>
  )
}

/** The schedule or the watch it's from is one press away, while there is one. */
function Title({ agent, task }: { agent: Agent; task: Thread }) {
  const plan = usePlan(agent.id, task.from?.id ?? undefined)
  const title = (
    <Text heading className="shrink truncate text-[16px] leading-tight font-semibold tracking-tight">
      {task.title || 'Background task'}
    </Text>
  )
  return plan ? (
    <Press onPress={() => go(`/a/${encodeURIComponent(agent.slug)}/plan/${encodeURIComponent(task.from!.id!)}`)} className="flex-row items-center gap-0.5 self-start">
      {title}
      <Icon of={ChevronRight} className="text-subtle-foreground" />
    </Press>
  ) : (
    title
  )
}
