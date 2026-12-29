import { Fragment, memo, useState, type ComponentType, type ReactNode } from 'react'
import type { Message, MessagePart, ReplyPart } from '@shared/types'
import { toBlocks } from '@client/blocks'
import type { PendingMessage } from '@client/chat'
import { useConnection } from '@client/connection'
import { cn, formatClock } from '@client/format'
import { asTyped } from '@client/markdown'
import { oneLine, replyTo } from '@client/reply'
import { isMine } from '@client/timeline'
import { useAgents } from '@client/queries'
import { Appear, Expand, Fold, Icon, Markdown, Pop, Press, Spinner, Text, Typing, View, Working } from '@ui'
import { AlertCircle, ChevronRight, RotateCcw, Square, X } from '@ui/icons'
import { ActionCard, ProblemCard } from './action-card'
import { FilePart, isPicture } from './file-part'
import { Line, Quiet } from './line'
import { StepsBlock } from './steps'
import { Label, TaskLabel, useChatAgent } from './task-link'

interface FrameProps {
  parts: MessagePart[]
  mine: boolean
  /** null while it's being written: nothing can be done with it yet, and it stays as it is when it's all there */
  at: string | null
  /** what an answer to it begins with; null: it can't be answered */
  to: ReplyPart | null
  /** the line under it: when it was sent */
  foot: ReactNode
  /** what it has, the other side's */
  reactions: string[]
  /** puts an emoji on it, or takes it off; without: it can't have one */
  onReact?: (emoji: string) => void
  children: ReactNode
}

/** What an app puts around a message: copying it, answering it and reacting to it work differently with a mouse and on a phone. */
export type MessageFrame = ComponentType<FrameProps>

const Plain: MessageFrame = ({ mine, foot, children }) => (
  <View className={cn('min-w-0', mine && 'items-end')}>
    {children}
    {foot}
  </View>
)

const SentAt = ({ at }: { at: string }) => <Text className="text-[11.5px] text-subtle-foreground tabular-nums">{formatClock(at)}</Text>

const FOOT = 'mt-1 min-h-5 flex-row items-center gap-2'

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

interface Answer {
  reply?: ReplyPart | null
  /** to the message it answers */
  goTo?: (messageId: string, part?: number) => void
}

/** What somebody says. `last`: nothing of theirs stands right under it, so it points to them. */
const Bubble = ({ mine, last, reply, goTo, className, children }: Answer & { mine?: boolean; last: boolean; className?: string; children?: ReactNode }) => (
  <View className={cn('max-w-full min-w-0 rounded-[20px] px-4 py-2', mine ? 'self-end bg-bubble' : 'self-start bg-bubble-theirs', last && (mine ? 'rounded-br-md' : 'rounded-bl-md'), className)}>
    {reply ? <Answered to={reply} goTo={goTo} /> : null}
    {children}
  </View>
)

/** What a message answers. As wide as a few words: it doesn't make a short answer a wide one. */
function Answered({ to, goTo }: { to: ReplyPart; goTo?: Answer['goTo'] }) {
  const { name } = useChatAgent()
  return (
    <Press onPress={() => goTo?.(to.messageId, to.part)} disabled={!goTo} className="mt-0.5 mb-1.5 max-w-full min-w-0 self-start rounded-xs border-l-2 border-brand/60 pl-2.5">
      <Text className="max-w-80 text-[13px] leading-snug font-medium">{to.mine ? 'You' : name}</Text>
      <Text className="line-clamp-2 max-w-80 text-[13.5px] leading-snug wrap-anywhere text-muted-foreground">{oneLine(to.text)}</Text>
    </Press>
  )
}
const replyIn = (parts: MessagePart[]) => parts.find((p) => p.type === 'reply')

/** The other side's, on the lower edge of what they're for. `onReact`: they're the owner's own. New ones come in with a hop. */
function Reactions({ of, onReact, className }: { of: string[]; onReact?: (emoji: string) => void; className?: string }) {
  const [old] = useState(of)
  if (!of.length) return null
  const look = cn('min-h-7 min-w-8 items-center justify-center rounded-full border-2 border-background px-1.5 py-0.5', onReact ? 'bg-bubble' : 'bg-bubble-theirs')
  const pill = (emoji: string) => {
    const face = <Text className="text-[14px] leading-tight">{emoji}</Text>
    return onReact ? (
      <Press label={`Take back ${emoji}`} onPress={() => onReact(emoji)} className={look}>
        {face}
      </Press>
    ) : (
      <View role="img" label={`Reacted with ${emoji}`} className={look}>
        {face}
      </View>
    )
  }
  return (
    <View role="group" className={cn('-mt-3 max-w-full flex-row flex-wrap', className)} label={onReact && `Reacted with ${of.join(' ')}`}>
      {of.map((emoji) => (old.includes(emoji) ? <View key={emoji}>{pill(emoji)}</View> : <Pop key={emoji}>{pill(emoji)}</Pop>))}
    </View>
  )
}

/** beside it there is room for what can be done with it */
const MINE = 'max-w-full min-w-0 items-end gap-1 pl-10 sm:pl-32'
const THEIRS = 'max-w-full min-w-0 items-start gap-1 sm:pr-32'
/** on a phone only for words: the rest needs the width */
const WORDS = 'max-w-full min-w-0 pr-10 sm:pr-0'

export const UserMessage = memo(function UserMessage({
  message,
  reactions,
  showsTime,
  showsSource,
  isLast,
  seen,
  goTo,
  Frame = Plain,
}: {
  message: Message
  reactions: string[]
  showsTime: boolean
  showsSource: boolean
  isLast: boolean
  seen: boolean
  goTo?: Answer['goTo']
  Frame?: MessageFrame
}) {
  const files = message.parts.filter((p) => p.type === 'file')
  const text = textOf(message, '\n\n')
  const agents = useAgents().data
  const frame = { parts: message.parts, at: message.createdAt, reactions }
  if (!isMine(message)) {
    const from = agents?.find((a) => a.id === message.fromAgent)
    return (
      <Frame {...frame} mine={false} to={null} foot={showsTime ? <Foot at={message.createdAt} /> : null}>
        <View className={THEIRS}>
          <Label source="agent" text={from && `from ${from.name}`} href={from && `/a/${encodeURIComponent(from.slug)}`} />
          <Files files={files} />
          {text ? (
            <View className={WORDS}>
              <Bubble last={isLast}>
                <Markdown text={text} />
              </Bubble>
            </View>
          ) : null}
        </View>
      </Frame>
    )
  }
  const foot =
    showsTime || seen ? (
      <View className={cn(FOOT, 'pr-1')}>
        {!showsSource || message.source === 'web' ? null : <Label source={message.source} />}
        {seen ? <Text className="text-[11.5px] text-subtle-foreground">Seen</Text> : <SentAt at={message.createdAt} />}
      </View>
    ) : null
  return (
    <Frame {...frame} mine to={replyTo(message.id, true, message.parts)} foot={foot}>
      <View className={MINE}>
        <Mine text={text} files={files} reply={replyIn(message.parts)} goTo={goTo} last={isLast} />
        <Reactions of={reactions} className="mr-2" />
      </View>
    </Frame>
  )
})

/** What the owner wrote: the files, and the words under them. */
const Mine = ({ text, files, last, reply, goTo, className }: Answer & { text: string; files: Parameters<typeof FilePart>[0][]; last: boolean; className?: string }) => (
  <>
    {reply && !text ? <Bubble mine last={false} reply={reply} goTo={goTo} /> : null}
    <Files files={files} className="justify-end" />
    {text ? (
      <Bubble mine last={last} reply={reply} goTo={goTo} className={className}>
        <Fold height={FOLDED}>
          <Markdown text={asTyped(text)} />
        </Fold>
      </Bubble>
    ) : null}
  </>
)

/** `at`: null while it's being written: the time has its room already, so nothing moves when it comes */
export const Foot = ({ at }: { at: string | null }) => <View className={cn(FOOT, 'pl-1')}>{at ? <SentAt at={at} /> : null}</View>

/** `onEdit`: for one that was refused */
export function PendingBubble({
  p,
  showsTime,
  isLast,
  goTo,
  onRetry,
  onEdit,
  onDiscard,
}: {
  p: PendingMessage
  showsTime: boolean
  isLast: boolean
  goTo?: Answer['goTo']
  onRetry: () => void
  onEdit?: () => void
  onDiscard: () => void
}) {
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
        <Mine
          text={p.text}
          files={p.files.map(({ id, name, mime, size, uri, isVoice }) => ({ fileId: id, name: isVoice ? 'Voice note' : name, mime, size, uri }))}
          reply={p.reply}
          goTo={goTo}
          last={isLast}
          className={cn(p.status === 'failed' && 'ring-1 ring-destructive/40')}
        />
      </View>
      {p.status === 'failed' ? (
        <View className={cn(FOOT, 'pr-1')}>
          <Icon of={AlertCircle} className="size-3.5 shrink-0 text-destructive" strokeWidth={2} />
          <Text className="min-w-0 shrink truncate text-[12.5px] text-destructive">{p.error ?? 'Not sent'}</Text>
          <Press onPress={isRetry ? onRetry : onEdit} className="flex-row items-center gap-1">
            {isRetry ? <Icon of={RotateCcw} className="size-3 text-destructive" strokeWidth={2} /> : null}
            <Text className="text-[12.5px] font-medium text-destructive underline-offset-2 hover:underline">{isRetry ? 'Retry' : 'Edit'}</Text>
          </Press>
          {discard}
        </View>
      ) : isOnItsWay && (p.status === 'waiting' || p.files.some((f) => f.uri)) ? (
        <View className={cn(FOOT, 'pr-1')}>
          <Text className="text-[11.5px] text-subtle-foreground">{isAway ? 'Not sent yet' : 'Sending…'}</Text>
          {discard}
        </View>
      ) : showsTime ? (
        <View className={cn(FOOT, 'pr-1')}>
          <SentAt at={p.createdAt} />
        </View>
      ) : null}
    </Appear>
  )
}

interface AssistantMessageProps {
  /** null: it's being written */
  message: Message | null
  parts: MessagePart[]
  /** the text in it, by its place in the message */
  part?: number
  reactions?: string[]
  live: boolean
  /** what it says next comes here */
  typing?: boolean
  failed: boolean
  showsTime: boolean
  showsSource: boolean
  isLast?: boolean
  /** answers the person gave in this turn: they stand before what came of them */
  answers?: ReactNode
  outcome?: ReactNode
  goTo?: Answer['goTo']
  onReact?: (messageId: string, emoji: string, part?: number) => void
  Frame?: MessageFrame
}

/** What an assistant says, and what it did for it. While it's live, what it says next is dots. */
export function AssistantMessage({
  message,
  parts,
  part,
  reactions = [],
  live,
  typing,
  failed,
  showsTime,
  showsSource,
  isLast = true,
  answers,
  outcome,
  goTo,
  onReact,
  Frame = Plain,
}: AssistantMessageProps) {
  const blocks = toBlocks(parts)
  // the run's flow; cards sit after it
  const flow = blocks.filter((b) => b.kind !== 'action')
  const answersAt = flow.at(-1)?.kind === 'text' ? flow.length - 1 : flow.length
  const reply = replyIn(parts)
  const react = message && onReact ? (emoji: string) => onReact(message.id, emoji, part) : undefined
  return (
    <Frame
      parts={parts}
      mine={false}
      at={message && message.createdAt}
      to={message && replyTo(message.id, false, parts, part)}
      foot={showsTime ? <Foot at={message && message.createdAt} /> : null}
      reactions={reactions}
      onReact={react}
    >
      <View className={THEIRS}>
        {showsSource && message ? message.taskId ? <TaskLabel id={message.taskId} source={message.source} /> : PROACTIVE.has(message.source) ? <Label source={message.source} /> : null : null}
        {reply && !flow.some((b) => b.kind === 'text') ? <Bubble last={false} reply={reply} goTo={goTo} /> : null}
        {flow.map((b, i) => (
          <Fragment key={b.key}>
            {i === answersAt ? answers : null}
            {b.kind === 'steps' ? (
              <StepsBlock parts={b.parts} live={live && i === flow.length - 1} failed={failed} />
            ) : b.kind === 'text' ? (
              <View className={WORDS}>
                <Bubble last={isLast} reply={reply} goTo={goTo}>
                  {b.heard === undefined ? <Markdown text={b.text} /> : <Heard text={b.text} upTo={b.heard} />}
                </Bubble>
              </View>
            ) : (
              <Files files={b.parts} />
            )}
          </Fragment>
        ))}
        {answersAt === flow.length ? answers : null}
        {blocks.map((b) => (b.kind === 'action' ? <ActionCard key={b.key} part={b.part} /> : null))}
        {outcome}
        {typing ? <Dots last={isLast} /> : null}
        <Reactions of={reactions} onReact={react} className="ml-2" />
      </View>
    </Frame>
  )
}

/** Read aloud in a call, and they talked over it or hung up: what they missed is there to read, and looks like it. */
function Heard({ text, upTo }: { text: string; upTo: number }) {
  return (
    <>
      {upTo ? <Markdown text={text.slice(0, upTo).trimEnd()} /> : null}
      <View className="opacity-50">
        <Markdown text={text.slice(upTo).trimStart()} />
      </View>
      <Text className="mt-1 text-[12px] text-muted-foreground">{upTo ? 'You didn’t hear the end of this' : 'You didn’t hear this'}</Text>
    </>
  )
}

/** As high as a line of words, which come in its place. */
const Dots = ({ last }: { last: boolean }) => (
  <Appear role="status" label="Writing">
    <Bubble last={last}>
      <Typing />
    </Bubble>
  </Appear>
)

/** the assistant's own doing, not an answer */
const PROACTIVE = new Set(['schedule', 'watch', 'takeover', 'call'])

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
export const Hello = () => (
  <View className={THEIRS}>
    <Dots last />
  </View>
)
