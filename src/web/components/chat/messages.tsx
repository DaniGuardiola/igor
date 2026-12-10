import { Tooltip } from '@web/components/ui/tooltip'
import { AlertCircle, CalendarClock, Eye, Hand, MessageSquare, RotateCcw, Square, Users, X } from 'lucide-react'
import { motion } from 'motion/react'
import { memo, useState, type ReactNode } from 'react'
import type { ActionPart, Message, MessagePart, MessageSource } from '@shared/types'
import { isHiddenTool } from '@shared/thread-reducer'
import type { PendingMessage } from '@web/lib/use-thread'
import { cn, formatClock } from '@web/lib/utils'
import { Spinner } from '../ui/spinner'
import { ActionCard } from './action-card'
import { FilePart } from './file-part'
import { Markdown } from './markdown'

import { StepsBlock, type StepPart } from './steps'
type Block =
  | { kind: 'steps'; parts: StepPart[]; key: string }
  | { kind: 'text'; text: string; key: string }
  | { kind: 'files'; parts: Extract<MessagePart, { type: 'file' }>[]; key: string }
  | { kind: 'action'; part: ActionPart; key: string }

/**
 * Contiguous tools/thinking fold into one steps block; text and files stay in order. Action cards go
 * last, under the reply that mentions them (as on Matrix), wherever in the run the tool was called.
 */
export function toBlocks(parts: MessagePart[]): Block[] {
  const blocks: Block[] = []
  const cards: Block[] = []
  parts.forEach((p, i) => {
    const last = blocks[blocks.length - 1]
    // show_action shows as its card, not as a step
    if (p.type === 'tool' && isHiddenTool(p.name)) return
    if (p.type === 'action') cards.push({ kind: 'action', part: p, key: `a${i}` })
    else if (p.type === 'tool' || p.type === 'thinking' || (p.type === 'text' && p.private)) {
      if (p.type === 'text' && !p.text.trim()) return
      const step: StepPart = p.type === 'text' ? { type: 'text', text: p.text, private: true } : p
      if (last?.kind === 'steps') last.parts.push(step)
      else blocks.push({ kind: 'steps', parts: [step], key: `s${i}` })
    } else if (p.type === 'text') {
      if (!p.text.trim()) return
      if (last?.kind === 'text') last.text += `\n\n${p.text}`
      else blocks.push({ kind: 'text', text: p.text, key: `t${i}` })
    } else if (p.type === 'file') {
      if (last?.kind === 'files') last.parts.push(p)
      else blocks.push({ kind: 'files', parts: [p], key: `f${i}` })
    }
  })
  return [...blocks, ...cards]
}

const SOURCE_LABEL: Partial<Record<MessageSource, { label: string; icon: ReactNode }>> = {
  matrix: { label: 'via Matrix', icon: <MessageSquare className="size-3" /> },
  schedule: { label: 'scheduled', icon: <CalendarClock className="size-3" /> },
  watch: { label: 'from a watch', icon: <Eye className="size-3" /> },
  agent: { label: 'from another assistant', icon: <Users className="size-3" /> },
  takeover: { label: 'after the takeover', icon: <Hand className="size-3" /> },
}

function SourceBadge({ source, align = 'left' }: { source: MessageSource; align?: 'left' | 'right' }) {
  const s = SOURCE_LABEL[source]
  if (!s) return null
  return (
    <span className={cn('flex items-center gap-1 text-[11.5px] text-subtle-foreground', align === 'right' && 'justify-end')}>
      {s.icon}
      {s.label}
    </span>
  )
}

export const UserMessage = memo(function UserMessage({ message, reactions: live }: { message: Message; reactions?: string[] }) {
  // stored reactions (parts) survive a reload; live ones arrive as igor.reaction events
  const reactions = [...new Set([...message.parts.flatMap((p) => (p.type === 'reaction' ? [p.emoji] : [])), ...(live ?? [])])]
  const text = message.parts
    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n\n')
  const files = message.parts.filter((p): p is Extract<MessagePart, { type: 'file' }> => p.type === 'file')
  return (
    <div className="group flex flex-col items-end gap-1.5 pl-10 sm:pl-16">
      {files.length > 0 ? (
        <div className="flex flex-wrap justify-end gap-2">
          {files.map((f) => (
            <FilePart key={f.fileId} {...f} />
          ))}
        </div>
      ) : null}
      {text ? <div className="max-w-full rounded-[20px] rounded-br-md bg-bubble px-4 py-2.5 text-[15.5px] leading-relaxed break-words whitespace-pre-wrap max-sm:text-[16px]">{text}</div> : null}
      {reactions && reactions.length > 0 ? (
        <div className="-mt-3 mr-2 flex gap-1" aria-label={`Reacted with ${reactions.join(' ')}`}>
          {reactions.map((emoji) => (
            <span key={emoji} className="flex h-6 min-w-6 items-center justify-center rounded-full border border-border bg-card px-1.5 text-[13px] leading-none shadow-soft">
              {emoji}
            </span>
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-2 pr-1">
        <time className="text-[11.5px] text-subtle-foreground opacity-0 transition-opacity group-hover:opacity-100" dateTime={message.createdAt}>
          {formatClock(message.createdAt)}
        </time>
        <SourceBadge source={message.source} align="right" />
      </div>
    </div>
  )
})

export function PendingBubble({ p, onRetry, onDiscard }: { p: PendingMessage; onRetry: () => void; onDiscard: () => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex flex-col items-end gap-1.5 pl-10 sm:pl-16">
      {p.files.length > 0 ? (
        <div className="flex flex-wrap justify-end gap-2">
          {p.files.map((f) => (
            <FilePart key={f.id} fileId={f.id} name={f.name} mime={f.mime} size={f.size} />
          ))}
        </div>
      ) : null}
      {p.text ? (
        <div
          className={cn(
            'max-w-full rounded-[20px] rounded-br-md bg-bubble px-4 py-2.5 text-[15.5px] leading-relaxed break-words whitespace-pre-wrap max-sm:text-[16px]',
            p.status === 'sending' && 'opacity-70',
            p.status === 'failed' && 'ring-1 ring-destructive/40',
          )}
        >
          {p.text}
        </div>
      ) : null}
      {p.status === 'failed' ? (
        <div className="flex items-center gap-2 text-[12.5px] text-destructive">
          <AlertCircle className="size-3.5" />
          <span>{p.error ?? 'Not sent'}</span>
          <button type="button" onClick={onRetry} className="flex items-center gap-1 font-medium underline-offset-2 hover:underline">
            <RotateCcw className="size-3" /> Retry
          </button>
          <Tooltip label="Discard">
            <button type="button" onClick={onDiscard} aria-label="Discard" className="text-subtle-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          </Tooltip>
        </div>
      ) : (
        <span className="pr-1 text-[11.5px] text-subtle-foreground">{p.status === 'sending' ? 'Sending…' : 'Sent'}</span>
      )}
    </motion.div>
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
    <div className="min-w-0">
      {source && source !== 'matrix' && SOURCE_LABEL[source] ? (
        <div className="mb-1.5">
          <SourceBadge source={source} />
        </div>
      ) : null}
      <div className="space-y-2">
        {blocks.map((b, i) => {
          if (b.kind === 'steps') return <StepsBlock key={b.key} parts={b.parts} live={live && i === flowEnd} />
          if (b.kind === 'text') return <Markdown key={b.key} text={b.text} streaming={streaming && b === lastText && i === flowEnd} />
          if (b.kind === 'action') return <ActionCard key={b.key} part={b.part} />
          return (
            <div key={b.key} className="flex flex-wrap gap-2">
              {b.parts.map((f) => (
                <FilePart key={f.fileId} {...f} />
              ))}
            </div>
          )
        })}
      </div>
      {after}
    </div>
  )
})

/** A note in the chat (a helper's result, a notice): one line, the rest on a click. */
export function SystemMarker({ message }: { message: Message }) {
  const [open, setOpen] = useState(false)
  const text = message.parts
    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join(' ')
  const long = text.length > 120
  return (
    <div className="flex items-center gap-3 py-1 text-[12.5px] text-subtle-foreground">
      <span className="h-px flex-1 bg-border" />
      {long ? (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={cn('max-w-[80%] text-center hover:text-muted-foreground', !open && 'line-clamp-1')}>
          {text}
        </button>
      ) : (
        <span className="max-w-[80%] text-center">{text}</span>
      )}
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

export function DayMarker({ label }: { label: string }) {
  return (
    <div className="flex justify-center py-2">
      <span className="text-[12px] font-medium text-subtle-foreground">{label}</span>
    </div>
  )
}

export function OutcomeMarker({ status, error }: { status: 'error' | 'interrupted'; error: string | null }) {
  if (status === 'interrupted') {
    return (
      <div className="mt-2 flex items-center gap-1.5 text-[12.5px] text-subtle-foreground">
        <Square className="size-3 fill-current" /> Stopped
      </div>
    )
  }
  return (
    <div className="mt-2 flex items-start gap-2 rounded-xl bg-destructive-soft px-3 py-2 text-[13.5px] text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" />
      <span>{error || 'Something went wrong in that turn.'}</span>
    </div>
  )
}

export function WorkingIndicator({ activity }: { activity: string | null }) {
  return (
    <div className="flex items-center gap-2 py-1 text-[13.5px]" role="status" aria-live="polite">
      <Spinner className="size-3.5 text-brand" />
      <span className="shimmer-text">{activity ?? 'Working on it'}</span>
    </div>
  )
}
