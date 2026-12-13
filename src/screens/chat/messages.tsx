import { memo, useState, type ComponentType, type ReactNode } from 'react'
import type { Message, MessagePart, MessageSource } from '@shared/types'
import { toBlocks } from '@client/blocks'
import type { PendingMessage } from '@client/chat'
import { cn } from '@client/format'
import { Appear, Icon, Markdown, Press, Spinner, Text, View, Working, type IconType } from '@ui'
import { AlertCircle, CalendarClock, Eye, Hand, MessageSquare, RotateCcw, Square, Users, X } from '@ui/icons'
import { ActionCard } from './action-card'
import { FilePart } from './file-part'
import { StepsBlock } from './steps'

const SOURCE: Partial<Record<MessageSource, { label: string; icon: IconType }>> = {
  matrix: { label: 'via Matrix', icon: MessageSquare },
  schedule: { label: 'scheduled', icon: CalendarClock },
  watch: { label: 'from a watch', icon: Eye },
  agent: { label: 'from another assistant', icon: Users },
  takeover: { label: 'after the takeover', icon: Hand },
}

function SourceBadge({ source, className }: { source: MessageSource; className?: string }) {
  const s = SOURCE[source]
  if (!s) return null
  return (
    <View className={cn('flex-row items-center gap-1', className)}>
      <Icon of={s.icon} className="size-3 text-subtle-foreground" strokeWidth={2} />
      <Text className="text-[11.5px] text-subtle-foreground">{s.label}</Text>
    </View>
  )
}

const MINE = 'items-end gap-1.5 pl-10 sm:pl-16'

function Files({ files, className }: { files: Parameters<typeof FilePart>[0][]; className?: string }) {
  return files.length > 0 ? (
    <View className={cn('flex-row flex-wrap gap-2', className)}>
      {files.map((f) => (
        <FilePart key={f.fileId} {...f} />
      ))}
    </View>
  ) : null
}

function Bubble({ text, className }: { text: string; className?: string }) {
  return text ? (
    <View className={cn('max-w-full rounded-[20px] rounded-br-md bg-bubble px-4 py-2.5', className)}>
      <Text className="text-[16px] leading-relaxed break-words whitespace-pre-wrap sm:text-[15.5px]">{text}</Text>
    </View>
  ) : null
}

/** When a message was sent, where the app shows that */
export type SentAt = ComponentType<{ at: string }>

export const UserMessage = memo(function UserMessage({ message, reactions: live = [], SentAt }: { message: Message; reactions?: string[]; SentAt?: SentAt }) {
  // stored reactions (parts) survive a reload; live ones arrive as igor.reaction events
  const reactions = [...new Set([...message.parts.flatMap((p) => (p.type === 'reaction' ? [p.emoji] : [])), ...live])]
  return (
    <View className={cn('group', MINE)}>
      <Files files={message.parts.filter((p) => p.type === 'file')} className="justify-end" />
      <Bubble text={textOf(message, '\n\n')} />
      {reactions.length > 0 ? (
        <View className="-mt-3 mr-2 flex-row gap-1" label={`Reacted with ${reactions.join(' ')}`}>
          {reactions.map((emoji) => (
            <View key={emoji} className="h-6 min-w-6 items-center justify-center rounded-full border border-border bg-card px-1.5 shadow-soft">
              <Text className="text-[13px] leading-none">{emoji}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <View className="flex-row items-center gap-2 pr-1">
        {SentAt ? <SentAt at={message.createdAt} /> : null}
        <SourceBadge source={message.source} />
      </View>
    </View>
  )
})

export function PendingBubble({ p, onRetry, onDiscard }: { p: PendingMessage; onRetry: () => void; onDiscard: () => void }) {
  return (
    <Appear className={MINE}>
      <Files files={p.files.map(({ id, name, mime, size }) => ({ fileId: id, name, mime, size }))} className="justify-end" />
      <Bubble text={p.text} className={cn(p.status === 'sending' && 'opacity-70', p.status === 'failed' && 'ring-1 ring-destructive/40')} />
      {p.status === 'failed' ? (
        <View className="flex-row items-center gap-2">
          <Icon of={AlertCircle} className="size-3.5 text-destructive" strokeWidth={2} />
          <Text className="shrink text-[12.5px] text-destructive">{p.error ?? 'Not sent'}</Text>
          <Press onPress={onRetry} className="flex-row items-center gap-1">
            <Icon of={RotateCcw} className="size-3 text-destructive" strokeWidth={2} />
            <Text className="text-[12.5px] font-medium text-destructive underline-offset-2 hover:underline">Retry</Text>
          </Press>
          <Press onPress={onDiscard} label="Discard">
            <Icon of={X} className="size-3.5 text-subtle-foreground hover:text-foreground" strokeWidth={2} />
          </Press>
        </View>
      ) : (
        <Text className="pr-1 text-[11.5px] text-subtle-foreground">{p.status === 'sending' ? 'Sending…' : 'Sent'}</Text>
      )}
    </Appear>
  )
}

/** Assistant output: no bubble, reading column. `streaming` animates the last text block. */
export const AssistantParts = memo(function AssistantParts({
  parts,
  streaming = false,
  live = false,
  source,
  after,
}: {
  parts: MessagePart[]
  streaming?: boolean
  live?: boolean
  source?: MessageSource
  after?: ReactNode
}) {
  const blocks = toBlocks(parts)
  const lastText = [...blocks].reverse().find((b) => b.kind === 'text')
  // the last block of the run's flow (cards sit after it)
  const flowEnd = blocks.findLastIndex((b) => b.kind !== 'action')
  return (
    <View className="min-w-0">
      {source && source !== 'matrix' ? <SourceBadge source={source} className="mb-1.5" /> : null}
      {blocks.map((b, i) => (
        <View key={b.key} className={cn(i < blocks.length - 1 && (b.kind === 'steps' || b.kind === 'action' ? 'mb-1' : 'mb-2'))}>
          {b.kind === 'steps' ? (
            <StepsBlock parts={b.parts} live={live && i === flowEnd} />
          ) : b.kind === 'text' ? (
            <Markdown text={b.text} streaming={streaming && b === lastText && i === flowEnd} />
          ) : b.kind === 'action' ? (
            <ActionCard part={b.part} />
          ) : (
            <Files files={b.parts} />
          )}
        </View>
      ))}
      {after}
    </View>
  )
})

/** What a message says, without its steps and files. */
const textOf = (m: Message, between: string) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(between)

/** A note in the chat (a helper's result, a notice): one line, the rest on a click. */
export function SystemMarker({ message }: { message: Message }) {
  const [open, setOpen] = useState(false)
  const text = textOf(message, ' ')
  const words = 'text-center text-[12.5px] text-subtle-foreground'
  return (
    <View className="flex-row items-center gap-3 py-1">
      <View className="h-px flex-1 bg-border" />
      {text.length > 120 ? (
        <Press onPress={() => setOpen((o) => !o)} expanded={open} className="max-w-[80%]">
          <Text className={cn(words, 'hover:text-muted-foreground', !open && 'line-clamp-1')}>{text}</Text>
        </Press>
      ) : (
        <Text className={cn(words, 'max-w-[80%]')}>{text}</Text>
      )}
      <View className="h-px flex-1 bg-border" />
    </View>
  )
}

export function DayMarker({ label }: { label: string }) {
  return (
    <View className="items-center py-2">
      <Text className="text-[12px] font-medium text-subtle-foreground">{label}</Text>
    </View>
  )
}

export function OutcomeMarker({ status, error }: { status: 'error' | 'interrupted'; error: string | null }) {
  if (status === 'interrupted') {
    return (
      <View className="mt-2 flex-row items-center gap-1.5">
        <Icon of={Square} className="size-3 fill-current text-subtle-foreground" strokeWidth={2} />
        <Text className="text-[12.5px] text-subtle-foreground">Stopped</Text>
      </View>
    )
  }
  return (
    <View className="mt-2 flex-row items-start gap-2 rounded-xl bg-destructive-soft px-3 py-2">
      <Icon of={AlertCircle} className="mt-0.5 size-4 shrink-0 text-destructive" strokeWidth={2} />
      <Text className="shrink text-[13.5px] text-destructive">{error || 'Something went wrong in that turn.'}</Text>
    </View>
  )
}

export function WorkingIndicator({ activity }: { activity: string | null }) {
  return (
    <View role="status" className="flex-row items-center gap-2 py-1">
      <Spinner className="size-3.5 text-brand-text" />
      <Working className="text-[13.5px]">{activity ?? 'Working on it'}</Working>
    </View>
  )
}
