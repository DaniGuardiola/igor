import type { Agent } from '@shared/types'
import { useTasks } from '@client/queries'
import { groupTasks } from '@client/tasks'
import { useNow } from '@client/use-now'
import { Empty, View } from '@ui'
import { Group, Loaded, TaskRow, useAsks } from './parts'

const TITLE = { needs: 'Needs you', working: 'Working', recent: 'Recent' }

/** What the assistant does, and did, by itself: a row for each schedule, watch and helper. */
export function Background({ agent }: { agent: Agent }) {
  const tasks = useTasks(agent.id)
  const asks = useAsks(agent.id)
  const now = useNow()
  return (
    <Loaded what="background work" from={[tasks]}>
      {() => {
        const groups = groupTasks(tasks.data!, asks)
        const some = (['needs', 'working', 'recent'] as const).filter((g) => groups[g].length)
        if (!some.length) return <Empty title="Nothing in the background" />
        return (
          <View className="gap-4">
            {some.map((g) => (
              <Group key={g} title={some.length > 1 && TITLE[g]}>
                {groups[g].map((t) => (
                  <TaskRow key={t.from?.id ?? t.id} agent={agent} task={t} asks={asks} now={now} title={t.title || 'Background task'} />
                ))}
              </Group>
            ))}
          </View>
        )
      }}
    </Loaded>
  )
}
