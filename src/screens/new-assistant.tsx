// Who a new assistant is: a face, a name, what they're for, and which model they think with.
import { AGENT_NAME_MAX } from '@shared/api'
import type { BrainId, BrainStatus } from '@shared/types'
import { modelFor, type NewAssistant } from '@client/new-assistant'
import { Choose, Input, Segmented, View, type IconType } from '@ui'
import { AvatarPicker } from './avatar-picker'

interface FieldsProps {
  value: NewAssistant
  onChange: (change: Partial<NewAssistant>) => void
  onSubmit: () => void
  /** the providers to choose from; none, where that comes later */
  brains?: BrainStatus[]
  logos?: Record<BrainId, IconType>
  /** its face is on its way to the chat */
  leaving?: boolean
}

export function NewAssistantFields({ value: { name, job, picture, brain, model }, onChange, onSubmit, brains = [], logos, leaving }: FieldsProps) {
  const used = brains.find((b) => b.id === brain) ?? brains[0]
  return (
    <View className="mx-auto w-full max-w-xs gap-3">
      <View className={leaving ? 'face self-center' : 'self-center'}>
        <AvatarPicker name={name} value={picture} onChange={(p) => onChange({ picture: p })} />
      </View>
      <Input
        autoFocus
        value={name}
        onChange={(v) => onChange({ name: v.slice(0, AGENT_NAME_MAX) })}
        onSubmit={onSubmit}
        label="Their name"
        placeholder="Name"
        className="mt-2 h-14 rounded-2xl text-center text-[19px] font-medium sm:text-[19px]"
      />
      <Input value={job} onChange={(v) => onChange({ job: v.slice(0, 300) })} onSubmit={onSubmit} label="What they’re for" placeholder="What for? (optional)" className="text-center" />
      {used && brains.length > 1 ? (
        <View className="mt-1 items-center">
          <Segmented label="Provider" value={used.id} onChange={(id) => onChange({ brain: id, model: null })} options={brains.map((b) => ({ value: b.id, label: b.name, icon: logos?.[b.id] }))} />
        </View>
      ) : null}
      {used?.models.length ? (
        <Choose label="Model" value={modelFor(used, model)} onChange={(id) => onChange({ brain: used.id, model: id })} options={used.models.map((m) => ({ value: m.id, label: m.name }))} />
      ) : null}
    </View>
  )
}
