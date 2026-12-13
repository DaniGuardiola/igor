import type { AssistantNow } from '@client/attention'
import { cn, formatWhen } from '@client/format'
import { useShowsWork } from '@client/queries'
import { doing } from '@client/timeline'
import { Avatar, Dot, Text, View } from '@ui'

const STATUS = {
  approval: { text: 'Needs your OK', look: 'text-warning-foreground' },
  hands: { text: 'Needs your hands', look: 'text-warning-foreground' },
}

/** An assistant in the list of them: what they want, do, or said last. `large`: the list is the whole screen. */
export function AssistantRow({ of: { agent, thread, status, unread }, now, large }: { of: AssistantNow; now: number; large?: boolean }) {
  const last = thread?.last
  const { showsWork } = useShowsWork()
  const does = status === 'idle' ? null : status === 'working' ? { text: doing({ activity: null }, showsWork), look: 'text-brand-text' } : STATUS[status]
  const said = last ? `${last.role === 'user' ? 'You: ' : ''}${last.text}` : agent.description
  return (
    <View className={cn('min-w-0 flex-1 flex-row items-center', large ? 'gap-3.5' : 'gap-3')}>
      <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={large ? 48 : 36} status={status === 'idle' && thread?.working ? 'working' : status} />
      <View className="min-w-0 flex-1">
        <View className="flex-row items-baseline gap-2">
          <Text className={cn('min-w-0 flex-1 truncate', large ? 'text-[16px]' : 'text-[14px]', unread ? 'font-bold' : 'font-medium')}>{agent.name}</Text>
          {last ? <Text className={cn('text-subtle-foreground', large ? 'text-[12.5px]' : 'text-[11.5px]')}>{formatWhen(last.at, now)}</Text> : null}
        </View>
        <View className="min-h-[19px] flex-row items-center gap-2">
          <Text className={cn('min-w-0 flex-1 truncate', large ? 'text-[14px]' : 'text-[12.5px]', does ? does.look : unread ? 'text-foreground' : 'text-muted-foreground')}>
            {does?.text ?? (thread ? said : '')}
          </Text>
          {unread ? <Dot tone="brand" label="New" /> : null}
        </View>
      </View>
    </View>
  )
}
