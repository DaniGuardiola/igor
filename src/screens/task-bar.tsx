// What the bar over a background task has in every app: when it was, and what can be done with it.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Agent, Thread } from '@shared/types'
import { api, humanError } from '@client/api'
import { browserTimezone, formatDue } from '@client/format'
import { host } from '@client/host'
import { keys } from '@client/queries'
import { canRetry, isGoing, lasted } from '@client/tasks'
import { useNow } from '@client/use-now'
import { Button, Text } from '@ui'
import { RotateCcw, Square } from '@ui/icons'

/** "Today 8:02 · 40 s" */
export function TaskWhen({ task }: { task: Thread }) {
  const run = task.lastRun
  const now = useNow(run?.status === 'running' ? 1_000 : 30_000)
  const took = run?.startedAt && lasted((run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt))
  return <Text className="truncate text-[12.5px] text-muted-foreground">{[formatDue(run?.startedAt ?? task.createdAt, browserTimezone(), now), took].filter(Boolean).join(' · ')}</Text>
}

/** When a call was. How long it took is in the chat. */
export const CallWhen = ({ call }: { call: Thread }) => <Text className="truncate text-[12.5px] text-muted-foreground">{formatDue(call.createdAt, browserTimezone(), useNow(30_000))}</Text>

export function TaskAction({ agent, task }: { agent: Agent; task: Thread }) {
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
      <Button variant="outline" size="sm" icon={Square} onPress={() => void act(api.interrupt)()} loading={busy}>
        Stop
      </Button>
    )
  if (canRetry(task))
    return (
      <Button variant="outline" size="sm" icon={RotateCcw} onPress={() => void act(api.retry)()} loading={busy}>
        Try again
      </Button>
    )
  return null
}
