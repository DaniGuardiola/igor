// The Matrix account an assistant writes from. One that nobody has can be theirs, or a new one is made for them.
import type { AgentDetail } from '@shared/api'
import { humanError } from '@client/api'
import { useMatrixAccounts } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { Button, Empty, Icon, LoadError, Options, Skeleton, Text, View } from '@ui'
import { MessageSquare, Plus } from '@ui/icons'
import { MatrixFix, matrixTrouble } from '../matrix-fix'

const NONE = ''

/** `onConnect`: the steps. A new account is theirs when it's there. */
export function AgentMatrix({ detail: { agent }, onConnect }: { detail: AgentDetail; onConnect: (again?: string) => void }) {
  const accounts = useMatrixAccounts()
  const save = useSaveAgent(agent.id)
  if (!accounts.data)
    return accounts.error ? <LoadError text={humanError(accounts.error)} onRetry={() => void accounts.refetch()} loading={accounts.isFetching} /> : <Skeleton className="mt-4 h-40 rounded-2xl" />
  const own = accounts.data.find((a) => a.agentId === agent.id)
  const free = accounts.data.filter((a) => !a.agentId || a === own)
  if (!free.length)
    return (
      <View className="items-center pt-8">
        <Empty icon={<Icon of={MessageSquare} className="size-6 text-subtle-foreground" />} title={`${agent.name} isn’t on Matrix`} />
        <Button onPress={() => onConnect()}>Connect Matrix</Button>
      </View>
    )
  const trouble = own && matrixTrouble(own)
  // what was chosen, while it's on its way
  const chosen = save.isPending && save.variables.matrixBotId !== undefined ? save.variables.matrixBotId : own?.id
  return (
    <View className="gap-4 pt-4">
      <Options
        label="Matrix account"
        value={chosen ?? NONE}
        onChange={(id) => id !== (own?.id ?? NONE) && save.mutate({ matrixBotId: id || null })}
        options={[...free.map((a) => ({ value: a.id, label: a.userId })), { value: NONE, label: 'Not on Matrix' }]}
      />
      {own && trouble ? (
        <View className="flex-row items-center gap-3 px-1">
          <Text className="min-w-0 flex-1 text-[13.5px] text-warning-foreground">{trouble}</Text>
          <MatrixFix id={own.id} state={own.state} onSignIn={() => onConnect(own.id)} />
        </View>
      ) : null}
      <View className="flex-row">
        <Button variant="outline" size="sm" icon={Plus} onPress={() => onConnect()}>
          {own ? 'Another account' : 'Connect Matrix'}
        </Button>
      </View>
    </View>
  )
}
