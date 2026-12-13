import type { AgentDetail } from '@shared/api'
import { humanError } from '@client/api'
import { useConnectors } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { LoadError, Row, Skeleton, SwitchRow, View } from '@ui'
import { Plus } from '@ui/icons'
import { ConnectorIcon } from '../icons'
import { LIST } from '../look'
import { RowIcon } from '../row-icon'

export function Connectors({ detail: { agent } }: { detail: AgentDetail }) {
  const connectors = useConnectors()
  const save = useSaveAgent(agent.id)
  if (!connectors.data)
    return connectors.error ? (
      <LoadError text={humanError(connectors.error)} onRetry={() => void connectors.refetch()} loading={connectors.isFetching} />
    ) : (
      <Skeleton className="mt-4 h-64 rounded-2xl" />
    )
  const set = (id: string, on: boolean) => save.mutate({ connectors: on ? [...agent.connectors, id].sort() : agent.connectors.filter((x) => x !== id) })
  return (
    <View className={`mt-4 ${LIST}`}>
      {connectors.data
        .filter((c) => c.state !== 'disabled' || agent.connectors.includes(c.id))
        .map((c) => (
          <SwitchRow
            key={c.id}
            title={c.name}
            detail={c.state === 'ready' || c.state === 'starting' ? undefined : (c.stateDetail ?? 'Not connected')}
            icon={<ConnectorIcon name={c.icon} className="size-[18px] shrink-0 text-muted-foreground" />}
            checked={agent.connectors.includes(c.id)}
            onChange={(on) => set(c.id, on)}
          />
        ))}
      <Row href="/connectors" icon={<RowIcon of={Plus} />} title="Connect something else" />
    </View>
  )
}
