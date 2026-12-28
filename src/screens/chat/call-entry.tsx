// What a voice call leaves in the chat: that there was one, and what it led to. What was said is one press away.
import type { CallPart } from '@shared/types'
import { callLength } from '@shared/voice'
import { Icon, Link, Text, View } from '@ui'
import { AudioLines, ChevronRight } from '@ui/icons'
import { taskPath, useChatAgent } from './task-link'

export function CallEntry({ part: { threadId, ms, did } }: { part: CallPart }) {
  return (
    <Link
      href={taskPath(useChatAgent(), threadId)}
      label={[`Voice chat, ${callLength(ms)}`, ...did].join('. ')}
      className="w-[448px] max-w-full flex-row items-center gap-3 self-start rounded-2xl border border-border bg-card p-3 shadow-soft transition-colors hover:bg-accent/50"
    >
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
        <Icon of={AudioLines} className="size-[18px] text-foreground/80" />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-[14.5px] leading-snug font-medium">Voice chat · {callLength(ms)}</Text>
        {did.map((d) => (
          <Text key={d} className="mt-0.5 truncate text-[13px] leading-snug text-muted-foreground">
            {d}
          </Text>
        ))}
      </View>
      <Icon of={ChevronRight} className="size-4 shrink-0 text-subtle-foreground" />
    </Link>
  )
}
