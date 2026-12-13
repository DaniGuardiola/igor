import type { AgentDetail } from '@shared/api'
import { useSaveAgent } from '@client/save-agent'
import { useTyped } from '@client/typed'
import { SaveBar, TextArea, View } from '@ui'

export function Instructions({ detail: { agent, instructions } }: { detail: AgentDetail }) {
  const save = useSaveAgent(agent.id)
  const text = useTyped(instructions)
  return (
    <View className="pt-4">
      <TextArea value={text.text} onChange={text.set} label="Instructions" placeholder="How they talk, and what they look after" className="min-h-72" />
      <SaveBar show={text.dirty} saving={save.isPending} onSave={() => save.mutate({ instructions: text.text }, { onSuccess: () => text.saved(text.text) })} onDiscard={text.drop} />
    </View>
  )
}
