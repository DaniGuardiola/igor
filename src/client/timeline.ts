// What a chat shows, in order: days, messages, the turn that's going, and cards. Last comes what waits for the person.
import type { TurnOutcome } from '@shared/api'
import type { LiveTurn, ThreadState } from '@shared/thread-reducer'
import { asNotes } from '@shared/thread-reducer'
import { normalizeToolName } from '@shared/tool-labels'
import type { Approval, Message, MessagePart, Takeover, Thread } from '@shared/types'
import type { PendingMessage } from './chat'

interface Said {
  key: string
  at: string
  /** it's all said, and the last one of its group: it says when */
  showsTime: boolean
  /** close to the one before: the same side, minutes later */
  isClose: boolean
}

export type TimelineItem =
  | { kind: 'day'; key: string; label: string }
  /** seen: they wrote it into a turn that's going, and the assistant has it */
  | (Said & { kind: 'user'; message: Message; reactions: string[]; seen: boolean })
  /** `message`: the stored one, of which this can be a part; null: it's being written */
  | (Said & { kind: 'assistant'; message: Message | null; parts: MessagePart[]; isFirst: boolean; live: boolean; approvals: Approval[]; outcome: TurnOutcome | null })
  /** isNow: nothing came after it */
  | { kind: 'note'; key: string; message: Message; isNow: boolean }
  | { kind: 'approval'; key: string; approval: Approval }
  | { kind: 'takeover'; key: string; takeover: Takeover }
  | { kind: 'helper'; key: string; task: Thread }
  | { kind: 'outcome'; key: string; outcome: TurnOutcome }
  | { kind: 'working'; key: string; activity: string | null }
  /** a new assistant is about to say its first words */
  | { kind: 'hello'; key: string }
  | { kind: 'pending'; key: string; pending: PendingMessage }

export type SaidItem = Extract<TimelineItem, Said>

export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const today = now.toDateString()
  if (d.toDateString() === today) return 'Today'
  const y = new Date(now.getTime() - 86_400_000)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: sameYear ? undefined : 'numeric' })
}

const GROUP = 5 * 60_000
const NONE: never[] = []

const isOpen = (t: Takeover) => t.status === 'requested' || t.status === 'active'
/** what the owner wrote; another assistant's is on the other side */
export const isMine = (m: Message) => m.role === 'user' && !m.fromAgent

/** Nothing was ever said here, and the first turn goes: a new assistant introduces itself. */
export const isHello = (s: ThreadState) => s.loaded && s.running && !s.messages.some((m) => m.parts.length) && !s.live?.interjections.length

const isRunning = (p: MessagePart) => p.type === 'tool' && p.status === 'running'

/** these send the owner a message of its own while the turn goes on */
const DELIVERS = new Set(['send_to_user', 'send_file', 'computer_request_human'])

interface Piece {
  parts: MessagePart[]
  /** what came right after it */
  next: Message | null
}

/** A turn and what came into it meanwhile, cut where it came. The same for one that goes on and one that's stored, so nothing moves when it ends. */
function cut(parts: MessagePart[], came: { at: number; message: Message }[]): Piece[] {
  const pieces: Piece[] = []
  let from = 0
  for (const { at, message } of came) {
    pieces.push({ parts: parts.slice(from, at), next: message })
    from = at
  }
  pieces.push({ parts: from ? parts.slice(from) : parts, next: null })
  return pieces
}

/** Where others came into a stored turn: the owner's messages say so themselves, a delivery follows the call that made it. */
function cameInto(m: Message, byId: Map<string, Message>, deliveries: Message[]) {
  const came: { at: number; message: Message }[] = []
  const left = [...deliveries]
  m.parts.forEach((p, i) => {
    const message = p.type === 'interjection' ? byId.get(p.messageId) : p.type === 'tool' && p.status === 'done' && DELIVERS.has(normalizeToolName(p.name)) ? left.shift() : undefined
    if (message) came.push({ at: i + 1, message })
  })
  return came
}

interface Around {
  /** not at igor yet */
  pending?: PendingMessage[]
  /** the assistant's background tasks: the helpers this chat started show here */
  tasks?: Thread[]
  threadId?: string
  now?: Date
}

export function buildTimeline(s: ThreadState, { pending = NONE, tasks = NONE, threadId, now = new Date() }: Around = {}): TimelineItem[] {
  const items: TimelineItem[] = []
  const byId = new Map(s.messages.map((m) => [m.id, m]))
  const open = s.takeovers.filter(isOpen)
  const waits = s.approvals.filter((a) => a.status === 'pending')
  const liveRun = s.live?.runId ?? null

  // A run can store several assistant messages (tool deliveries mid-run, then its final message):
  // its approvals and outcome go with the last one, or with the live turn while it runs.
  const ofRun = new Map<string, Message[]>()
  for (const m of s.messages) if (m.role === 'assistant' && m.runId) ofRun.set(m.runId, [...(ofRun.get(m.runId) ?? []), m])
  const isLast = (m: Message) => !!m.runId && m.runId !== liveRun && ofRun.get(m.runId)?.at(-1) === m

  // what is shown inside a turn isn't shown on its own
  const inside = new Set<string>()
  const pieces = new Map<Message, Piece[]>()
  for (const m of s.messages) {
    if (m.role !== 'assistant' || !(isLast(m) || m.parts.some((p) => p.type === 'interjection'))) continue
    const came = cameInto(m, byId, isLast(m) ? ofRun.get(m.runId!)!.slice(0, -1) : NONE)
    for (const c of came) inside.add(c.message.id)
    pieces.set(m, cut(m.parts, came))
  }

  // A failed turn's error is stored as a message of its own: show it once, not again as the outcome.
  const told = new Set(s.messages.flatMap((m) => (m.role === 'system' && m.runId ? [m.runId] : [])))
  const outcomeOf = (runId: string | null | undefined) => (runId && !told.has(runId) && s.outcomes[runId]) || null

  // Answered OKs stand in their turn. The rest, and helpers, have their place by time.
  const answered = (runId: string | null) => {
    const list = s.approvals.filter((a) => a.status !== 'pending' && (a.runId && (ofRun.has(a.runId) || a.runId === liveRun) ? a.runId : null) === runId)
    return list.length ? list : NONE
  }
  const [first, last] = [s.messages[0]?.createdAt ?? '', s.messages.at(-1)?.createdAt ?? '']
  /** pushes the ones up to a time that weren't yet */
  const byTime = (all: { at: string; item: TimelineItem }[]) => {
    const list = all.filter(({ at }) => (!s.hasMore || at >= first) && (!s.hasNewer || at <= last)).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    return (until = '9999') => {
      while (list.length && list[0].at <= until) items.push(list.shift()!.item)
    }
  }
  const flush = byTime([
    ...answered(null).map((a) => ({ at: a.createdAt, item: { kind: 'approval' as const, key: `ap-${a.id}`, approval: a } })),
    ...tasks.filter((t) => t.from?.kind === 'helper' && t.parentThreadId === threadId).map((task) => ({ at: task.createdAt, item: { kind: 'helper' as const, key: `he-${task.id}`, task } })),
  ])
  // the turns that failed or were stopped before they said anything
  const flushOutcomes = byTime(
    Object.keys(s.outcomes).flatMap((runId) => {
      const outcome = ofRun.has(runId) || runId === liveRun ? null : outcomeOf(runId)
      return outcome ? [{ at: outcome.at, item: { kind: 'outcome' as const, key: `oc-${runId}`, outcome } }] : []
    }),
  )

  let lastDay = ''
  const pushDay = (iso: string) => {
    const day = new Date(iso).toDateString()
    if (day !== lastDay) {
      lastDay = day
      items.push({ kind: 'day', key: `day-${day}`, label: dayLabel(iso, now) })
    }
  }

  const pushUser = (m: Message, seen = false) => items.push({ kind: 'user', showsTime: true, isClose: false, key: m.id, at: m.createdAt, message: m, reactions: s.reactions[m.id] ?? NONE, seen })
  type Assistant = Omit<Extract<TimelineItem, { kind: 'assistant' }>, 'kind' | 'isClose'>
  /** nothing of it can be seen (a takeover that's open has its card at the end): not an item */
  const pushAssistant = (item: Assistant) => {
    const isWaiting = (p: MessagePart) => p.type === 'action' && p.action === 'take_over' && open.some((t) => t.url.endsWith(`/${p.target}`))
    const parts = open.length && item.parts.some(isWaiting) ? item.parts.filter((p) => !isWaiting(p)) : item.parts
    if (parts.some((p) => p.type !== 'interjection') || item.approvals.length || item.outcome) items.push({ ...item, parts, kind: 'assistant', isClose: false })
  }
  /** a turn's pieces, and between them what came into it */
  const pushTurn = (list: Piece[], of: (parts: MessagePart[], n: number, isEnd: boolean) => Assistant, live = false) => {
    const lastMine = list.findLastIndex((p) => p.next && isMine(p.next))
    list.forEach((piece, n) => {
      pushAssistant(of(piece.parts, n, n === list.length - 1))
      const m = piece.next
      if (m?.role === 'user') pushUser(m, live && n === lastMine)
      else if (m) pushAssistant({ key: m.id, at: m.createdAt, showsTime: true, message: m, parts: m.parts, isFirst: true, live: false, approvals: NONE, outcome: null })
    })
  }

  const newest = s.messages.findLast((m) => m.parts.length)
  for (const m of s.messages) {
    // only for the assistant to read (its `context`)
    if ((m.role === 'system' && !m.parts.length) || inside.has(m.id)) continue
    // What happened in a turn is older than its message, which is stored at its end: it comes after that, and before anything else.
    if (m.role !== 'assistant') flush(m.createdAt)
    flushOutcomes(m.createdAt)
    pushDay(m.createdAt)
    if (m.role === 'user') pushUser(m)
    else if (m.role === 'system') items.push({ kind: 'note', key: m.id, message: m, isNow: m === newest && !s.running && !s.hasNewer && !pending.length })
    else {
      const ends = isLast(m)
      const list = pieces.get(m) ?? [{ parts: m.parts, next: null }]
      // nothing may have come after what was written last
      const saysWhen = list.findLastIndex((p) => p.parts.some((x) => x.type !== 'interjection'))
      pushTurn(list, (parts, n, isEnd) => ({
        // the same as while it was live
        key: ends ? `run-${m.runId}-${n}` : `${m.id}-${n}`,
        at: m.createdAt,
        showsTime: n === saysWhen,
        message: m,
        parts,
        isFirst: n === 0,
        live: false,
        approvals: isEnd && ends ? answered(m.runId) : NONE,
        outcome: isEnd && ends ? outcomeOf(m.runId) : null,
      }))
      flush(m.createdAt)
    }
  }
  if (s.hasNewer) return grouped(items)

  flushOutcomes()
  if (isHello(s) && !s.live?.parts.length) items.push({ kind: 'hello', key: 'hello' })
  else if (s.live) pushLive(s.live)
  else if (s.running) items.push({ kind: 'working', key: 'working', activity: s.activity })
  flush()

  function pushLive(live: LiveTurn) {
    pushDay(live.startedAt)
    // a turn the owner didn't start: what it writes is its own note (only send_to_user reaches them)
    const parts = live.private ? asNotes(live.parts) : live.parts
    const runs = live.status === 'running'
    const list = cut(parts, live.interjections)
    pushTurn(
      list,
      (parts, n, isEnd) => ({
        key: `run-${live.runId}-${n}`,
        at: live.startedAt,
        showsTime: false,
        message: null,
        parts,
        isFirst: n === 0,
        // a call goes on while what was written meanwhile stands below it
        live: runs && (isEnd || parts.some(isRunning)),
        approvals: isEnd ? answered(live.runId) : NONE,
        outcome: isEnd && !runs ? outcomeOf(live.runId) : null,
      }),
      runs,
    )
    const tail = list.at(-1)!.parts.at(-1)
    if (runs && !waits.length && (!tail || (tail.type === 'text' && s.activity))) items.push({ kind: 'working', key: 'working', activity: s.activity })
  }

  for (const p of pending) items.push({ kind: 'pending', key: p.id, pending: p })
  for (const t of open) items.push({ kind: 'takeover', key: `to-${t.id}`, takeover: t })
  for (const a of waits) items.push({ kind: 'approval', key: `ap-${a.id}`, approval: a })
  return grouped(items)
}

const sideOf = (i: SaidItem) => (i.kind === 'user' && isMine(i.message) ? 'mine' : 'theirs')

/** Messages of one side within minutes are a group: they stand close, and only the last one says when. */
function grouped(items: TimelineItem[]): TimelineItem[] {
  let before: SaidItem | null = null
  items.forEach((item, i) => {
    if (item.kind === 'day') before = null
    if (item.kind !== 'user' && item.kind !== 'assistant') return
    if (before && sideOf(before) === sideOf(item) && Date.parse(item.at) - Date.parse(before.at) < GROUP) {
      item.isClose = items[i - 1] === before
      if (item.showsTime) before.showsTime = false
    }
    before = item
  })
  return items
}

/** The same objects for what hasn't changed, so only what has is drawn again: a long chat has hundreds, and an answer comes word by word. */
export function kept(before: TimelineItem[], now: TimelineItem[]): TimelineItem[] {
  const old = new Map(before.map((i) => [i.key, i]))
  return now.map((item) => {
    const was = old.get(item.key)
    return was && Object.entries(item).every(([k, v]) => was[k as keyof TimelineItem] === v) ? was : item
  })
}
