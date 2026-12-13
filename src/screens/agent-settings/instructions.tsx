import type { AgentDetail } from '@shared/api'
import { useSaveAgent } from '@client/save-agent'
import { both, useTyped } from '@client/typed'
import { SaveBar, TextArea, View } from '@ui'
import { Theirs } from '../theirs'

export function Instructions({ detail: { agent, instructions } }: { detail: AgentDetail }) {
  const save = useSaveAgent(agent.id)
  const text = useTyped(instructions)
  // they can write their own, too
  const isChanged = text.dirty && !save.isPending && instructions.trim() !== text.was.trim()
  const store = (next: string) => save.mutate({ instructions: next }, { onSuccess: () => (next === text.text ? text.saved(next) : text.drop()) })
  return (
    <View className="pt-4">
      {isChanged ? <Theirs text={instructions} /> : null}
      <TextArea value={text.text} onChange={text.set} label="Instructions" placeholder="How they talk, and what they look after" className="min-h-72" />
      <SaveBar show={text.dirty} saving={save.isPending} onSave={() => store(text.text)} onBoth={isChanged ? () => store(both(text.was, instructions, text.text)) : undefined} onDiscard={text.drop} />
    </View>
  )
}
