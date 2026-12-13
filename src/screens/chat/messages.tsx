import { memo, useState, type ComponentType, type ReactNode } from 'react'
import type { Agent, Message, MessagePart, ReplyPart } from '@shared/types'
import { toBlocks } from '@client/blocks'
import type { PendingMessage } from '@client/chat'
import { useConnection } from '@client/connection'
import { cn, formatClock } from '@client/format'
import { asTyped } from '@client/markdown'
import { oneLine } from '@client/reply'
import { isMine } from '@client/timeline'
import { useAgents } from '@client/queries'
import { Appear, Avatar, Expand, Fold, Icon, Markdown, Press, Spinner, Text, Typing, View, Working } from '@ui'
import { AlertCircle, ChevronRight, RotateCcw, Square, X } from '@ui/icons'
import { ActionCard, ProblemCard } from './action-card'
import { FilePart, isPicture } from './file-part'
import { Line, Quiet } from './line'
import { StepsBlock } from './steps'
import { Label, TaskLabel, useChatAgent } from './task-link'

/**
 * What an app puts around a message: copying it and answering it work differently with a mouse and on a phone.
 * `foot`: the line under it (when it was sent), if it has one.
 */
export type MessageFrame = ComponentType<{ id: string; parts: MessagePart[]; mine: boolean; from: string | null; at: string; foot: ReactNode; children: ReactNode }>

const Plain: MessageFrame = ({ mine, foot, children }) => (
  <View className={cn('min-w-0', mine && 'items-end')}>
    {children}
    {foot}
  </View>
)

const SentAt = ({ at }: { at: string }) => <Text className="text-[11.5px] text-subtle-foreground tabular-nums">{formatClock(at)}</Text>

const FOOT = 'min-h-5 flex-row items-center gap-2'

export function Files({ files, className }: { files: Parameters<typeof FilePart>[0][]; className?: string }) {
  const pictures = files.filter((f) => isPicture(f.mime))
  const rest = files.filter((f) => !isPicture(f.mime))
  return [pictures, rest].map((list, i) =>
    list.length > 0 ? (
      <View key={i} className={cn('max-w-full flex-row flex-wrap gap-2', className)}>
        {list.map((f) => (
          <FilePart key={f.fileId} {...f} inRow={pictures.length > 1} />
        ))}
      </View>
    ) : null,
  )
}

/** twelve lines */
const FOLDED = 12 * 26

function Bubble({ text, className }: { text: string; className?: string }) {
  return text ? (
    <View className={cn('max-w-full rounded-[20px] rounded-br-md bg-bubble px-4 py-2.5', className)}>
      <Fold height={FOLDED}>
        <Markdown text={asTyped(text)} />
      </Fold>
    </View>
  ) : null
}

/** What a message answers. */
const Answered = ({ to, className }: { to: ReplyPart; className?: string }) => {
  const { name } = useChatAgent()
  return (
    <View className={cn('max-w-full min-w-0 border-l-2 border-border-strong pl-2.5', className)}>
      <Text className="truncate text-[12.5px] font-medium">{to.mine ? 'You' : name}</Text>
      <Text className="truncate text-[13px] text-muted-foreground">{oneLine(to.text)}</Text>
    </View>
  )
}
const answered = (parts: MessagePart[]) => {
  const to = parts.find((p) => p.type === 'reply')
  return to ? <Answered to={to} /> : null
}

const Reactions = ({ of, className }: { of: string[]; className?: string }) =>
  of.length > 0 ? (
    <View className={cn('flex-row gap-1', className)} label={`Reacted with ${of.join(' ')}`}>
      {of.map((emoji) => (
        <View key={emoji} className="h-6 min-w-6 items-center justify-center rounded-full border border-border bg-card px-1.5 shadow-soft">
          <Text className="text-[13px] leading-none">{emoji}</Text>
        </View>
      ))}
    </View>
  ) : null

/** beside it there is room for what can be done with it */
const MINE = 'max-w-full items-end gap-1.5 pl-10 sm:pl-16'

export const UserMessage = memo(function UserMessage({
  message,
  reactions,
  showsTime,
  showsSource,
  seen,
  Frame = Plain,
}: {
  message: Message
  reactions: string[]
  showsTime: boolean
  showsSource: boolean
  seen: boolean
  Frame?: MessageFrame
}) {
  const files = message.parts.filter((p) => p.type === 'file')
  const text = textOf(message, '\n\n')
  const agents = useAgents().data
  if (!isMine(message)) {
    const from = agents?.find((a) => a.id === message.fromAgent)
    return (
      <Frame id={message.id} parts={message.parts} mine={false} from={from?.name ?? null} at={message.createdAt} foot={showsTime ? <Foot at={message.createdAt} /> : null}>
        <View className="gap-1.5">
          <Label source="agent" text={from && `from ${from.name}`} href={from && `/a/${encodeURIComponent(from.slug)}`} />
          <Files files={files} />
          {text ? <Markdown text={text} /> : null}
        </View>
      </Frame>
    )
  }
  const foot =
    showsTime || seen ? (
      <View className={cn(FOOT, 'mt-1 pr-1')}>
        {!showsSource || message.source === 'web' ? null : <Label source={message.source} />}
        {seen ? <Text className="text-[11.5px] text-subtle-foreground">Seen</Text> : <SentAt at={message.createdAt} />}
      </View>
    ) : null
  return (
    <Frame id={message.id} parts={message.parts} mine from={null} at={message.createdAt} foot={foot}>
      <View className={MINE}>
        {answered(message.parts)}
        <Files files={files} className="justify-end" />
        <Bubble text={text} />
        <Reactions of={reactions} className="-mt-3 mr-2" />
      </View>
    </Frame>
  )
})

const Foot = ({ at }: { at: string }) => (
  <View className={cn(FOOT, 'mt-1')}>
    <SentAt at={at} />
  </View>
)

/** `onEdit`: for one that was refused */
export function PendingBubble({ p, onRetry, onEdit, onDiscard }: { p: PendingMessage; onRetry: () => void; onEdit?: () => void; onDiscard: () => void }) {
  const isRetry = !p.refused || !onEdit
  const discard = (
    <Press onPress={onDiscard} label="Discard">
      <Icon of={X} className="size-3.5 text-subtle-foreground hover:text-foreground" strokeWidth={2} />
    </Press>
  )
  const isAway = useConnection() !== 'here'
  const isOnItsWay = p.status === 'sending' || p.status === 'waiting'
  return (
    <Appear className="items-end">
      <View className={cn(MINE, isOnItsWay && 'opacity-70')}>
        {p.reply ? <Answered to={p.reply} /> : null}
        <Files files={p.files.map(({ id, name, mime, size, uri, isVoice }) => ({ fileId: id, name: isVoice ? 'Voice note' : name, mime, size, uri }))} className="justify-end" />
        <Bubble text={p.text} className={cn(p.status === 'failed' && 'ring-1 ring-destructive/40')} />
      </View>
      <View className={cn(FOOT, 'mt-1 pr-1')}>
        {p.status === 'failed' ? (
          <>
            <Icon of={AlertCircle} className="size-3.5 shrink-0 text-destructive" strokeWidth={2} />
            <Text className="min-w-0 shrink truncate text-[12.5px] text-destructive">{p.error ?? 'Not sent'}</Text>
            <Press onPress={isRetry ? onRetry : onEdit} className="flex-row items-center gap-1">
              {isRetry ? <Icon of={RotateCcw} className="size-3 text-destructive" strokeWidth={2} /> : null}
              <Text className="text-[12.5px] font-medium text-destructive underline-offset-2 hover:underline">{isRetry ? 'Retry' : 'Edit'}</Text>
            </Press>
            {discard}
          </>
        ) : isOnItsWay && (p.status === 'waiting' || p.files.some((f) => f.uri)) ? (
          <>
            <Text className="text-[11.5px] text-subtle-foreground">{isAway ? 'Not sent yet' : 'Sending…'}</Text>
            {discard}
          </>
        ) : (
          <Text className="text-[11.5px] text-subtle-foreground tabular-nums">{formatClock(p.createdAt)}</Text>
        )}
      </View>
    </Appear>
  )
}

interface AssistantMessageProps {
  /** null: it's being written */
  message: Message | null
  parts: MessagePart[]
  reactions?: string[]
  live: boolean
  /** what it says next comes here */
  typing?: boolean
  failed: boolean
  showsTime: boolean
  showsSource: boolean
  /** answers the person gave in this turn: they stand before what came of them */
  answers?: ReactNode
  outcome?: ReactNode
  Frame?: MessageFrame
}

/** Assistant output: no bubble, reading column. While it's live the last words come in softly. */
export function AssistantMessage({ message, parts, reactions = [], live, typing, failed, showsTime, showsSource, answers, outcome, Frame = Plain }: AssistantMessageProps) {
  const blocks = toBlocks(parts)
  // the run's flow; cards sit after it
  const flow = blocks.filter((b) => b.kind !== 'action')
  const answersAt = flow.at(-1)?.kind === 'text' ? flow.length - 1 : flow.length
  const content = (
    <View className="min-w-0 gap-2">
      {showsSource && message ? message.taskId ? <TaskLabel id={message.taskId} source={message.source} /> : PROACTIVE.has(message.source) ? <Label source={message.source} /> : null : null}
      {answered(parts)}
      {flow.map((b, i) => (
        <View key={b.key} className="min-w-0 gap-2">
          {i === answersAt ? answers : null}
          {b.kind === 'steps' ? (
            <StepsBlock parts={b.parts} live={live && i === flow.length - 1} failed={failed} />
          ) : b.kind === 'text' ? (
            <Markdown text={b.text} streaming={live && i === flow.length - 1} />
          ) : (
            <Files files={b.parts} />
          )}
        </View>
      ))}
      {answersAt === flow.length ? answers : null}
      {blocks.map((b) => (b.kind === 'action' ? <ActionCard key={b.key} part={b.part} /> : null))}
      {outcome}
      {typing ? (
        <View role="status" label="Writing" className="self-start">
          <Typing />
        </View>
      ) : null}
      <Reactions of={reactions} />
    </View>
  )
  return message ? (
    <Frame id={message.id} parts={parts} mine={false} from={null} at={message.createdAt} foot={showsTime ? <Foot at={message.createdAt} /> : null}>
      {content}
    </Frame>
  ) : (
    content
  )
}

/** the assistant's own doing, not an answer */
const PROACTIVE = new Set(['schedule', 'watch', 'takeover'])

/** What a message says, without its steps and files. */
const textOf = (m: Message, between: string) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(between)

/** Something igor says in the chat: a problem with what puts it right, or a note of one line that opens. */
export function Note({ message, isNow }: { message: Message; isNow: boolean }) {
  const [open, setOpen] = useState(false)
  const text = textOf(message, '\n\n')
  const action = message.parts.find((p) => p.type === 'action')
  const problem = message.parts.find((p) => p.type === 'text' && p.problem)
  if (problem?.type === 'text') return <ProblemCard text={text} action={action} again={problem.retry} isNow={isNow} />
  const isLong = text.length > 90 || text.includes('\n')
  return (
    <View className="gap-2">
      {isLong ? (
        <View>
          <Press onPress={() => setOpen((o) => !o)} expanded={open} className="group max-w-full flex-row items-center gap-1.5 self-start">
            <Text className="min-w-0 shrink truncate text-[13px] text-muted-foreground group-hover:text-foreground">{oneLine(text)}</Text>
            <View className={cn('shrink-0 opacity-50 transition-transform', open && 'rotate-90')}>
              <Icon of={ChevronRight} className="size-3.5 text-muted-foreground" strokeWidth={2} />
            </View>
          </Press>
          <Expand open={open}>
            <View className="mt-2 border-l border-border pl-4">
              <Markdown text={text} />
            </View>
          </Expand>
        </View>
      ) : text ? (
        <Text className="text-[13px] text-muted-foreground">{text}</Text>
      ) : null}
      {action ? <ActionCard part={action} /> : null}
    </View>
  )
}

export function DayMarker({ label }: { label: string }) {
  return (
    <View className="items-center">
      <Text className="text-[12px] font-medium text-subtle-foreground">{label}</Text>
    </View>
  )
}

export function OutcomeMarker({ status, error }: { status: 'error' | 'interrupted'; error: string | null }) {
  if (status === 'interrupted') return <Line icon={<Quiet of={Square} className="size-3 fill-current text-subtle-foreground" />}>Stopped</Line>
  return (
    <View className="flex-row items-start gap-2 rounded-xl bg-destructive-soft px-3 py-2">
      <Icon of={AlertCircle} className="mt-0.5 size-4 shrink-0 text-destructive" strokeWidth={2} />
      <Text className="shrink text-[13.5px] text-destructive">{error || 'Something went wrong in that turn.'}</Text>
    </View>
  )
}

/** As high as its first step, which comes in its place. */
export function WorkingIndicator({ activity }: { activity: string | null }) {
  return (
    <View role="status" className="flex-row items-center gap-2 py-1">
      <View className="size-4 items-center justify-center">
        <Spinner className="size-3.5 text-brand-text" />
      </View>
      <Working className="text-[13.5px] font-medium">{activity ?? 'Working on it'}</Working>
    </View>
  )
}

/** A new assistant is about to introduce itself. */
export const Hello = ({ agent: { name, avatar, folder } }: { agent: Agent }) => (
  <Appear role="status" label={`${name} is writing`} className="flex-row items-center gap-3">
    <Avatar name={name} src={avatar} colorOf={folder} size={40} />
    <Typing />
  </Appear>
)
