import type { AgentDetail } from '@shared/api'
import type { ConnectorInfo } from '@shared/types'
import { humanError } from '@client/api'
import { useGive, useWho } from '@client/plugins'
import { useConnectors } from '@client/queries'
import { LoadError, Row, Skeleton, SwitchRow, View } from '@ui'
import { Plus } from '@ui/icons'
import { ConnectorIcon } from '../icons'
import { LIST } from '../look'
import { RowIcon } from '../row-icon'

export function Plugins({ detail: { agent } }: { detail: AgentDetail }) {
  const connectors = useConnectors()
  const theirs = (useWho()?.find((a) => a.id === agent.id) ?? agent).connectors
  if (!connectors.data)
    return connectors.error ? (
      <LoadError text={humanError(connectors.error)} onRetry={() => void connectors.refetch()} loading={connectors.isFetching} />
    ) : (
      <Skeleton className="mt-4 h-64 rounded-2xl" />
    )
  return (
    <View className={`mt-4 ${LIST}`}>
      {connectors.data
        .filter((c) => c.state !== 'disabled' || theirs.includes(c.id))
        .map((c) => (
          <Plugin key={c.id} c={c} agentId={agent.id} isTheirs={theirs.includes(c.id)} />
        ))}
      <Row href="/plugins" icon={<RowIcon of={Plus} />} title="Connect something else" />
    </View>
  )
}

function Plugin({ c, agentId, isTheirs }: { c: ConnectorInfo; agentId: string; isTheirs: boolean }) {
  const give = useGive(c.id)
  const icon = <ConnectorIcon name={c.icon} className="size-[18px] shrink-0 text-muted-foreground" />
  // one that doesn't work is put right first, on its own page, which says who can use it, too
  return c.state === 'ready' || c.state === 'starting' ? (
    <SwitchRow title={c.name} icon={icon} checked={isTheirs} onChange={(on) => give(agentId, on)} />
  ) : (
    <Row href={`/plugins/${encodeURIComponent(c.id)}`} title={c.name} detail={c.stateDetail ?? 'Not connected'} icon={icon}>
      {isTheirs ? 'On' : 'Off'}
    </Row>
  )
}
