// What a chat shows, in order: days, messages, the turn that's going, and cards. Last comes what waits for the person.
import type { ReplyTo, TurnOutcome } from '@shared/api'
import { pieces, whole } from '@shared/pieces'
import { reactionsOf } from '@shared/reactions'
import { asNotes, isQuiet, type LiveTurn, type ThreadState } from '@shared/thread-reducer'
import type { Approval, CallPart, Message, MessagePart, Takeover, Thread } from '@shared/types'
import type { PendingMessage } from './chat'
import { isShown } from './steps'

/** Messages of one side, minutes apart. */
interface InGroup {
  key: string
  at: string
  /** the last one of its group: it says when, or has the room for it while it's being written */
  showsTime: boolean
  /** right under the one before */
  isClose: boolean
  /** nothing is right under it */
  isLast: boolean
}

interface Said extends InGroup {
  /** it says where it comes from, when that isn't this chat */
  showsSource: boolean
  /** the other side's emoji */
  reactions: string[]
}

export type TimelineItem =
  | { kind: 'day'; key: string; label: string }
  /** seen: they wrote it into a turn that's going, and the assistant has it */
  | (Said & { kind: 'user'; message: Message; seen: boolean })
  /**
   * `message`: the stored one, of which this can be a piece; null: it's being written. `part`: the text in it, by its place
   * in the message. `typing`: what it says next comes here
   */
  | (Said & { kind: 'assistant'; message: Message | null; parts: MessagePart[]; part?: number; live: boolean; typing: boolean; approvals: Approval[]; outcome: TurnOutcome | null })
  /** isNow: nothing came after it */
  | { kind: 'note'; key: string; message: Message; isNow: boolean }
  /** there was a voice call */
  | { kind: 'call'; key: string; message: Message; part: CallPart }
  | { kind: 'approval'; key: string; approval: Approval }
  | { kind: 'takeover'; key: string; takeover: Takeover }
  | { kind: 'helper'; key: string; task: Thread }
  | { kind: 'outcome'; key: string; outcome: TurnOutcome }
  | { kind: 'working'; key: string; activity: string | null }
  /** a new assistant is about to say its first words */
  | { kind: 'hello'; key: string }
  | (InGroup & { kind: 'pending'; pending: PendingMessage })

type Grouped = Extract<TimelineItem, InGroup>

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
/** until it's grouped */
const ALONE = { isClose: false, isLast: true }

const isOpen = (t: Takeover) => t.status === 'requested' || t.status === 'active'
/** what the owner wrote; another assistant's is on the other side */
export const isMine = (m: Message) => m.role === 'user' && !m.fromAgent

/** Nothing was ever said here, and the first turn goes: a new assistant introduces itself. */
export const isHello = (s: ThreadState) => s.loaded && s.running && !s.messages.some((m) => m.parts.length)

/** A turn goes that they know of: it can be stopped, and what they write goes into it. */
export const isAtWork = (s: ThreadState, showsWork: boolean) => s.running && !isHello(s) && !isQuiet(s, showsWork)

/** What it's doing, in words for under its name. */
export const doing = (s: Pick<ThreadState, 'activity'>, showsWork: boolean) => (!showsWork ? 'Typing…' : s.activity ? `${s.activity}…`.replace(/……$/, '…') : 'Working…')

const callIn = (m: Message) => m.parts.find((p) => p.type === 'call')
const isRunning = (p: MessagePart) => p.type === 'tool' && p.status === 'running'
/** what there is of a message when it looks like texting: not how it got there */
const isSaid = (p: MessagePart) => p.type !== 'tool' && p.type !== 'thinking' && !(p.type === 'text' && p.private)
const isWords = (p: MessagePart) => p.type === 'text' && !p.private

/** What of a live turn can be seen: its texts as the messages they'll be stored as, but not the one still being written. */
function written(live: LiveTurn): MessagePart[] {
  const at = live.open?.startsWith('text ') ? live.parts.findLastIndex((p) => p.type === 'text') : -1
  const shown = (text: string, i: number) => (i === at ? whole(text) : pieces(text))
  return live.parts.flatMap((p, i): MessagePart[] => (p.type !== 'text' ? [p] : shown(p.text, i).map((text) => ({ ...p, text }))))
}

interface Piece {
  parts: MessagePart[]
  /** what came right after it */
  next: Message | null
}

/**
 * A turn cut where messages came into it, which its parts say, and before each of its texts: every one is a message to the
 * owner. The same for one that goes on and one that's stored, so nothing moves when it ends.
 */
function cut(parts: MessagePart[], byId: Map<string, Message>): Piece[] {
  const pieces: Piece[] = [{ parts: [], next: null }]
  for (const p of parts) {
    const piece = pieces.at(-1)!
    const next = p.type === 'interjection' && byId.get(p.messageId)
    if (next) {
      piece.next = next
      pieces.push({ parts: [], next: null })
    } else if (isWords(p) && piece.parts.some(isWords)) pieces.push({ parts: [p], next: null })
    else piece.parts.push(p)
  }
  return pieces
}

interface Around {
  /** not at igor yet */
  pending?: PendingMessage[]
  /** the assistant's background tasks: the helpers this chat started show here */
  tasks?: Thread[]
  threadId?: string
  /** false: it looks like texting. Only what's said, and what they have to know or answer */
  showsWork?: boolean
  now?: Date
}

export function buildTimeline(s: ThreadState, { pending = NONE, tasks = NONE, threadId, showsWork = true, now = new Date() }: Around = {}): TimelineItem[] {
  const items: TimelineItem[] = []
  const messages = showsWork ? s.messages : s.messages.filter((m) => !m.fromAgent)
  const shownOf = (parts: MessagePart[]) => (showsWork || parts.every(isSaid) ? parts : parts.filter(isSaid))
  const byId = new Map(messages.map((m) => [m.id, m]))
  const open = s.takeovers.filter(isOpen)
  const waits = s.approvals.filter((a) => a.status === 'pending')
  const liveRun = s.live?.runId ?? null

  // A run can store several assistant messages (what it sent meanwhile, then what it came to):
  // its approvals and outcome go with the last one, or with the live turn while it runs.
  const ofRun = new Map<string, Message[]>()
  for (const m of s.messages) if (m.role === 'assistant' && m.runId) ofRun.set(m.runId, [...(ofRun.get(m.runId) ?? []), m])
  const isLast = (m: Message) => !!m.runId && m.runId !== liveRun && ofRun.get(m.runId)?.at(-1) === m

  // what is shown inside a turn isn't shown on its own
  const inside = new Set([...s.messages.flatMap((m) => m.parts), ...(s.live?.parts ?? [])].flatMap((p) => (p.type === 'interjection' ? [p.messageId] : [])))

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
    ...tasks
      .filter((t) => showsWork && t.from?.kind === 'helper' && t.parentThreadId === threadId)
      .map((task) => ({ at: task.createdAt, item: { kind: 'helper' as const, key: `he-${task.id}`, task } })),
  ])
  // the turns that failed or were stopped before they said anything
  const flushOutcomes = byTime(
    Object.keys(s.outcomes).flatMap((runId) => {
      const outcome = ofRun.has(runId) || runId === liveRun ? null : outcomeOf(runId)
      return outcome ? [{ at: outcome.at, item: { kind: 'outcome' as const, key: `oc-${runId}`, outcome } }] : []
    }),
  )

  /** when what's pushed now was */
  let time = ''
  let lastDay = ''
  const push = (item: TimelineItem) => {
    const day = new Date(time).toDateString()
    if (day !== lastDay) items.push({ kind: 'day', key: `day-${day}`, label: dayLabel(time, now) })
    lastDay = day
    items.push(item)
  }

  const pushUser = (m: Message, seen = false) =>
    push({ kind: 'user', showsTime: true, ...ALONE, showsSource: showsWork, key: m.id, at: m.createdAt, message: m, reactions: reactionsOf(m.parts).map((r) => r.emoji), seen })
  type Assistant = Omit<Extract<TimelineItem, { kind: 'assistant' }>, 'kind' | keyof typeof ALONE>
  /** nothing of it can be seen (a takeover that's open has its card at the end): not an item */
  const pushAssistant = (item: Assistant) => {
    const isWaiting = (p: MessagePart) => p.type === 'action' && p.action === 'take_over' && open.some((t) => t.url.endsWith(`/${p.target}`))
    const parts = open.length && item.parts.some(isWaiting) ? item.parts.filter((p) => !isWaiting(p)) : item.parts
    // a thought that came to nothing is only worth showing while it's thought
    const isSeen = (p: MessagePart) => isShown(p) && (p.type !== 'thinking' || !item.message)
    if (parts.some(isSeen) || item.typing || item.approvals.length || item.outcome) push({ ...item, parts, kind: 'assistant', ...ALONE })
  }
  /** a turn's pieces, and between them what came into it */
  const pushTurn = (runId: string | null, list: Piece[], oks: Approval[], of: (parts: MessagePart[], n: number, isEnd: boolean, approvals: Approval[]) => Assistant, live = false) => {
    // an OK stands where it was given: before what it led to
    const pieceOf = (a: Approval) => {
      const at = list.findIndex((p) => p.next && p.next.createdAt >= (a.resolvedAt ?? a.createdAt))
      return at < 0 ? list.length - 1 : at
    }
    const lastMine = list.findLastIndex((p) => p.next && isMine(p.next))
    list.forEach((piece, n) => {
      const here = oks.filter((a) => pieceOf(a) === n)
      pushAssistant(of(piece.parts, n, n === list.length - 1, here.length ? here : NONE))
      const m = piece.next
      if (m?.role === 'user') pushUser(m, live && n === lastMine)
      else if (m)
        // what was sent meanwhile: its texts are messages of their own, too
        cut(shownOf(m.parts), byId).forEach((said, k, all) =>
          pushAssistant({
            key: k ? `${m.id}-${k}` : m.id,
            at: m.createdAt,
            showsTime: true,
            showsSource: showsWork && !k,
            message: m,
            parts: said.parts,
            ...ofPart(m, said.parts),
            live: false,
            typing: false,
            // of other work, that has no other place here
            approvals: m.runId !== runId && isLast(m) && k === all.length - 1 ? answered(m.runId) : NONE,
            outcome: null,
          }),
        )
    })
  }
  /** which text of the message a piece has, and the emoji on that */
  const ofPart = (m: Message, piece: MessagePart[]) => {
    const at = m.parts.indexOf(piece.find(isWords)!)
    const part = at < 0 ? undefined : at
    return { part, reactions: reactionsOf(m.parts).flatMap((r) => (r.part === part ? [r.emoji] : [])) }
  }

  const newest = s.messages.findLast((m) => m.parts.length)
  for (const m of messages) {
    // only for the assistant to read (its `context`)
    if ((m.role === 'system' && !m.parts.length) || inside.has(m.id)) continue
    // What happened in a turn is older than its message, which is stored at its end: it comes after that, and before anything else.
    if (m.role !== 'assistant') flush(m.createdAt)
    flushOutcomes(m.createdAt)
    time = m.createdAt
    if (m.role === 'user') pushUser(m)
    else if (m.role === 'system' && callIn(m)) push({ kind: 'call', key: m.id, message: m, part: callIn(m)! })
    else if (m.role === 'system') push({ kind: 'note', key: m.id, message: m, isNow: m === newest && !s.running && !s.hasNewer && !pending.length })
    else {
      const ends = isLast(m)
      const list = cut(shownOf(m.parts), byId)
      // nothing may have come after what was written last
      const saysWhen = list.findLastIndex((p) => p.parts.some(isShown))
      pushTurn(m.runId, list, ends ? answered(m.runId) : NONE, (parts, n, isEnd, approvals) => ({
        // the same as while it was live
        key: ends ? `run-${m.runId}-${n}` : `${m.id}-${n}`,
        at: m.createdAt,
        showsTime: n === saysWhen,
        showsSource: showsWork && !n,
        message: m,
        parts,
        ...ofPart(m, parts),
        live: false,
        typing: false,
        approvals,
        outcome: isEnd && ends ? outcomeOf(m.runId) : null,
      }))
      flush(m.createdAt)
    }
  }
  if (s.hasNewer) return grouped(items)

  flushOutcomes()
  if (isHello(s) && !shownOf(s.live ? written(s.live) : NONE).length) {
    time = s.live?.startedAt ?? now.toISOString()
    push({ kind: 'hello', key: 'hello' })
  } else if (s.live) pushLive(s.live)
  else if (s.running && showsWork) items.push({ kind: 'working', key: 'working', activity: s.activity })
  flush()

  function pushLive(live: LiveTurn) {
    time = live.startedAt
    // a turn the owner didn't start: what it writes is its own note (in a log from before notes were marked)
    const seen = written(live)
    const parts = shownOf(live.private ? asNotes(seen) : seen)
    /** it writes what isn't shown yet */
    const writes = live.open?.startsWith('text ') ?? false
    const quiet = isQuiet(s, showsWork)
    const runs = live.status === 'running' && !quiet
    const list = cut(quiet ? parts.filter((p) => p.type !== 'thinking') : parts, byId)
    const tail = list.at(-1)!.parts.at(-1)
    /** it sent that itself; other work's messages come into the turn, too */
    const isMineNow = (m?: Message) => m?.role === 'assistant' && m.runId === live.runId
    /** a line about what it does stands under it */
    const last = live.parts.findLast((p) => !(p.type === 'text' && p.private))
    const hasSaid = !(writes && last === live.parts.at(-1)) && !!last && (isWords(last) || (last.type === 'interjection' && isMineNow(byId.get(last.messageId))))
    const isWorking = runs && showsWork && !waits.length && (tail ? tail.type === 'text' && (writes || !!s.activity) : !hasSaid)
    // of texting: dots, where the next words will be, but not right after it said something
    const waitsForThem = open.length > 0 || waits.some((a) => !a.runId || a.runId === live.runId)
    const typing = runs && !showsWork && !waitsForThem && !hasSaid
    if (typing && list.at(-1)!.parts.some(isWords)) list.push({ parts: [], next: null })
    pushTurn(
      live.runId,
      list,
      answered(live.runId),
      (parts, n, isEnd, approvals) => ({
        key: `run-${live.runId}-${n}`,
        at: live.startedAt,
        showsTime: isEnd && !isWorking,
        showsSource: showsWork && !n,
        message: null,
        parts,
        reactions: NONE,
        // a call goes on while what was written meanwhile stands below it
        live: runs && showsWork && (isEnd || parts.some(isRunning)),
        typing: typing && isEnd,
        approvals,
        outcome: isEnd && !runs ? outcomeOf(live.runId) : null,
      }),
      runs,
    )
    if (isWorking) items.push({ kind: 'working', key: 'working', activity: s.activity })
  }

  for (const p of pending) items.push({ kind: 'pending', key: p.id, at: p.createdAt, showsTime: true, ...ALONE, pending: p })
  for (const t of open) items.push({ kind: 'takeover', key: `to-${t.id}`, takeover: t })
  for (const a of waits) items.push({ kind: 'approval', key: `ap-${a.id}`, approval: a })
  return grouped(items)
}

const sideOf = (i: Grouped) => (i.kind === 'pending' || (i.kind === 'user' && isMine(i.message)) ? 'mine' : 'theirs')

/** Messages of one side within minutes are a group: they stand close, and only the last one says when. */
function grouped(items: TimelineItem[]): TimelineItem[] {
  let before: Grouped | null = null
  items.forEach((item, i) => {
    if (item.kind === 'day') before = null
    if (item.kind !== 'user' && item.kind !== 'assistant' && item.kind !== 'pending') return
    if (before && sideOf(before) === sideOf(item) && Date.parse(item.at) - Date.parse(before.at) < GROUP) {
      item.isClose = items[i - 1] === before
      before.isLast = !item.isClose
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
    return was && Object.entries(item).every(([k, v]) => isSame(was[k as keyof TimelineItem], v)) ? was : item
  })
}
const isSame = (a: unknown, b: unknown) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]))

/** Changes when there's something new at the end. Dots and "working" are nothing yet. */
export function newest(items: TimelineItem[]): string {
  const last = items.findLast((i) => (i.kind === 'assistant' ? i.parts.some(isShown) : i.kind !== 'working'))
  return `${last?.key} ${last?.kind === 'assistant' ? last.parts.filter(isShown).length : ''}`
}

/** What to go to for a message that's looked for, or one of its texts. `isIt`: false when it isn't shown, and this is next to it */
export function nearest(items: TimelineItem[], messages: Message[], { id, part }: ReplyTo): { key: string; isIt: boolean } | null {
  const of = (id?: string) => items.filter((i) => 'message' in i && i.message?.id === id)
  const [first, ...rest] = of(id)
  if (first) return { key: (rest.find((i) => i.kind === 'assistant' && i.part === part) ?? first).key, isIt: true }
  const at = messages.findIndex((m) => m.id === id)
  const around = at < 0 ? [] : [...messages.slice(at), ...messages.slice(0, at).reverse()]
  const next = around.flatMap((m) => of(m.id))[0]
  return next ? { key: next.key, isIt: false } : null
}
