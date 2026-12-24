// Settings → Providers: whose models the assistants think with, and on whose account. In settings, also when what they run
// in the computer is updated.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AgentUpdates, BrainStatus } from '@shared/types'
import { api, humanError } from '@client/api'
import { accountLine, brainTrouble, endsSoon, isConnected } from '@client/brains'
import { host } from '@client/host'
import { keys, useAgentUpdates, useBrains } from '@client/queries'
import { BrainLogo, ChooseRow, Dot, LoadError, Row, Skeleton, Text, View } from '@ui'
import { LIST } from '../look'

const SCHEDULES: { value: AgentUpdates; label: string }[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'manual', label: 'Manual' },
]

/** `onOpen`: `again` wants a new sign-in from one that's signed in. `updates`: the row of when they update (settings). */
export function Providers({ onOpen, updates = false }: { onOpen: (b: BrainStatus, again: boolean) => void; updates?: boolean }) {
  const brains = useBrains()
  if (!brains.data)
    return brains.error ? <LoadError text={humanError(brains.error)} onRetry={() => void brains.refetch()} loading={brains.isFetching} /> : <Skeleton className="mt-4 h-28 rounded-2xl" />
  return (
    <>
      <View className={`mt-4 ${LIST}`}>
        {brains.data.map((b) => {
          const ends = endsSoon(b)
          const trouble = isConnected(b) ? (ends ? `Sign in again by ${ends}` : brainTrouble(b)) : null
          return (
            <Row key={b.id} title={b.name} detail={accountLine(b) ?? undefined} icon={<BrainLogo id={b.id} className="size-5 shrink-0" />} onPress={() => onOpen(b, !!ends)}>
              {trouble ? (
                <Text className="max-w-[45%] text-right text-[13px] text-warning-foreground">{trouble}</Text>
              ) : !isConnected(b) ? (
                'Connect'
              ) : b.software?.update ? (
                <Dot tone="brand" label="Update" />
              ) : null}
            </Row>
          )
        })}
      </View>
      {updates ? <Updates /> : null}
    </>
  )
}

function Updates() {
  const qc = useQueryClient()
  const schedule = useAgentUpdates()
  const set = useMutation({
    mutationFn: api.setAgentUpdates,
    onSuccess: (now) => qc.setQueryData(keys.agentUpdates, now),
    onError: (e) => host.error(humanError(e)),
  })
  if (!schedule.data) return null
  return (
    <View className={`mt-4 ${LIST}`}>
      <ChooseRow title="Updates" value={set.isPending ? set.variables : schedule.data.schedule} options={SCHEDULES} onChange={(to) => set.mutate(to)} />
    </View>
  )
}
