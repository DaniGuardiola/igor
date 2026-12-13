import type { AssistantNow } from '@client/attention'
import { cn, formatWhen } from '@client/format'
import { Avatar, Dot, Text, View } from '@ui'

const STATUS = {
  approval: { text: 'Needs your OK', look: 'text-warning-foreground' },
  hands: { text: 'Needs your hands', look: 'text-warning-foreground' },
  working: { text: 'Working…', look: 'text-brand-text' },
}

/** An assistant in the list of them: what they want, do, or said last. */
export function AssistantRow({ of: { agent, thread, status, unread }, now }: { of: AssistantNow; now: number }) {
  const last = thread?.last
  const doing = status === 'idle' ? null : STATUS[status]
  const said = last ? `${last.role === 'user' ? 'You: ' : ''}${last.text}` : agent.description
  return (
    <View className="min-w-0 flex-1 flex-row items-center gap-3">
      <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={36} status={status === 'idle' && thread?.working ? 'working' : status} />
      <View className="min-w-0 flex-1">
        <View className="flex-row items-baseline gap-2">
          <Text className={cn('min-w-0 flex-1 truncate text-[14px]', unread ? 'font-bold' : 'font-medium')}>{agent.name}</Text>
          {last ? <Text className="text-[11.5px] text-subtle-foreground">{formatWhen(last.at, now)}</Text> : null}
        </View>
        <View className="min-h-[19px] flex-row items-center gap-2">
          <Text className={cn('min-w-0 flex-1 truncate text-[12.5px]', doing ? doing.look : unread ? 'text-foreground' : 'text-muted-foreground')}>{doing?.text ?? (thread ? said : '')}</Text>
          {unread ? <Dot tone="brand" label="New" /> : null}
        </View>
      </View>
    </View>
  )
}
