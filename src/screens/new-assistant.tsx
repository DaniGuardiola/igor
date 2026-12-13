// Who a new assistant is: a face, a name, what they're for, and whose models they think with when there's a choice.
import type { BrainId, BrainStatus } from '@shared/types'
import type { NewAssistant } from '@client/new-assistant'
import { Input, Segmented, View, type IconType } from '@ui'
import { AvatarPicker } from './avatar-picker'

interface FieldsProps {
  value: NewAssistant
  onChange: (change: Partial<NewAssistant>) => void
  onSubmit: () => void
  /** the providers to choose from, if there's more than one */
  brains?: BrainStatus[]
  logos?: Record<BrainId, IconType>
  /** its face is on its way to the chat */
  leaving?: boolean
}

export function NewAssistantFields({ value: { name, job, picture, brain }, onChange, onSubmit, brains = [], logos, leaving }: FieldsProps) {
  return (
    <View className="mx-auto w-full max-w-xs gap-3">
      <View className={leaving ? 'face self-center' : 'self-center'}>
        <AvatarPicker name={name} value={picture} onChange={(p) => onChange({ picture: p })} />
      </View>
      <Input
        autoFocus
        value={name}
        onChange={(v) => onChange({ name: v.slice(0, 60) })}
        onSubmit={onSubmit}
        label="Their name"
        placeholder="Name"
        className="mt-2 h-14 rounded-2xl text-center text-[19px] font-medium sm:text-[19px]"
      />
      <Input value={job} onChange={(v) => onChange({ job: v.slice(0, 300) })} onSubmit={onSubmit} label="What they’re for" placeholder="What for? (optional)" className="text-center" />
      {brains.length > 1 ? (
        <View className="mt-1 items-center">
          <Segmented label="Provider" value={brain ?? brains[0].id} onChange={(id) => onChange({ brain: id })} options={brains.map((b) => ({ value: b.id, label: b.name, icon: logos?.[b.id] }))} />
        </View>
      ) : null}
    </View>
  )
}
