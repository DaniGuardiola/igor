// Whose models an assistant thinks with. One that isn't connected is connected first, and only then it's theirs.
import { modelLabel } from '@shared/models'
import type { AgentDetail } from '@shared/api'
import type { BrainStatus, Effort } from '@shared/types'
import { humanError } from '@client/api'
import { accountLine, brainTrouble, isConnected } from '@client/brains'
import { useBrains } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { BrainLogo, Choose, LoadError, Options, Section, Segmented, Skeleton, View } from '@ui'

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'low', label: 'Quick' },
  { value: 'medium', label: 'Balanced' },
  { value: 'high', label: 'Thorough' },
  { value: 'xhigh', label: 'Deepest' },
]

/** `onConnect`: the screen that connects one. `onConnected` is for when it is. */
export function Provider({ detail: { agent }, onConnect }: { detail: AgentDetail; onConnect: (b: BrainStatus, onConnected: () => void) => void }) {
  const brains = useBrains()
  const save = useSaveAgent(agent.id)
  if (!brains.data)
    return brains.error ? <LoadError text={humanError(brains.error)} onRetry={() => void brains.refetch()} loading={brains.isFetching} /> : <Skeleton className="mt-4 h-64 rounded-2xl" />
  const brain = brains.data.find((b) => b.id === agent.brain)
  const models = (brain?.models ?? []).map((m) => ({ value: m.id, label: m.name }))
  const pick = (b: BrainStatus) => {
    const use = () => save.mutate({ brain: b.id, model: b.defaultModel })
    if (!isConnected(b)) onConnect(b, use)
    else if (b.id !== agent.brain) use()
  }
  return (
    <>
      <View className="pt-4 pb-2">
        <Options
          label="Provider"
          value={agent.brain}
          onChange={(id) => pick(brains.data.find((b) => b.id === id)!)}
          options={brains.data.map((b) => ({
            value: b.id,
            label: b.name,
            detail: isConnected(b) ? (brainTrouble(b) ?? accountLine(b) ?? undefined) : 'Connect',
            icon: <BrainLogo id={b.id} className="size-5 shrink-0" />,
          }))}
        />
      </View>
      <Section title="Model">
        <Choose
          label="Model"
          value={agent.model}
          onChange={(model) => save.mutate({ model })}
          options={models.some((m) => m.value === agent.model) ? models : [...models, { value: agent.model, label: modelLabel(brain?.models, agent.model) }]}
        />
      </Section>
      <Section title="Effort">
        <Segmented label="Effort" value={agent.effort} onChange={(effort) => save.mutate({ effort })} options={EFFORTS} />
      </Section>
    </>
  )
}
