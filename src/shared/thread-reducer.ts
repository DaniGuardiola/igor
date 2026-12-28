// Folds a thread's stored messages plus its live AG-UI event log into what the chat renders.
// Pure and synchronous so it can be tested offline. Raw events are never kept: each one is applied
// to the fold and dropped, so memory stays bounded by what is on screen.
import type { MessagesPage, TurnOutcome } from '@shared/api'
import { add, closed, emptyTurn, fold, interject, type Turn } from '@shared/fold'
import { asPieces } from '@shared/pieces'
import { withReactions } from '@shared/reactions'
import { ACTION_KINDS, IgorEvent, type ActionPart, type Approval, type Message, type MessagePart, type ReactionPart, type Takeover, type ThreadEvent } from '@shared/types'

export type RunOutcome = 'running' | 'done' | 'error' | 'interrupted'

/** What came into it meanwhile is among the messages, and its parts say where. */
export interface LiveTurn extends Turn {
  runId: string | null
  /** a turn the owner didn't start: its text is the assistant's own note, not a reply */
  private?: boolean
  /** a reaction of the owner's started it, and it hasn't said or done anything */
  quiet?: boolean
  status: RunOutcome
  startedAt: string
}

export interface ThreadState {
  /** stored messages, oldest → newest */
  messages: Message[]
  /** the in-progress assistant turn (replaced by the stored message when igor.message arrives) */
  live: LiveTurn | null
  running: boolean
  activity: string | null
  approvals: Approval[]
  takeovers: Takeover[]
  /** runs that ended badly, keyed by runId, shown as a quiet marker after the turn */
  outcomes: Record<string, TurnOutcome>
  lastSeq: number
  hasMore: boolean
  /** an earlier part of the chat: what came after it isn't here, nor what happens now */
  hasNewer: boolean
  loaded: boolean
}

export type ThreadAction =
  | { type: 'reset'; page: MessagesPage }
  | { type: 'prepend'; page: MessagesPage }
  | { type: 'append'; page: MessagesPage }
  | { type: 'events'; events: ThreadEvent[] }
  | { type: 'upsertMessage'; message: Message }
  /** all that a message has now */
  | { type: 'react'; messageId: string; reactions: ReactionPart[] }
  | { type: 'upsertApproval'; approval: Approval }
  | { type: 'upsertTakeover'; takeover: Takeover }
  /** these don't wait for an answer any more, whatever it was */
  | { type: 'answered'; ids: string[] }

export const LIVE_PREFIX = 'live:'

export const emptyThread: ThreadState = {
  messages: [],
  live: null,
  running: false,
  activity: null,
  approvals: [],
  takeovers: [],
  outcomes: {},
  lastSeq: 0,
  hasMore: false,
  hasNewer: false,
  loaded: false,
}

export function threadReducer(state: ThreadState, action: ThreadAction): ThreadState {
  switch (action.type) {
    case 'reset': {
      // read again: what is shown stays when the page goes on from it, so nothing jumps
      const first = action.page.messages[0]
      const older = state.messages.some((m) => m.id === first?.id) ? state.messages.filter((m) => m.id !== first.id && m.createdAt <= first.createdAt && !m.id.startsWith(LIVE_PREFIX)) : []
      const messages = sortMessages(dedupe([...older, ...action.page.messages]))
      return {
        ...emptyThread,
        // keep what isn't in the page but known already (what waits for the person is loaded separately)
        ...withTurns(state, action.page),
        takeovers: state.takeovers,
        messages,
        running: action.page.running && !action.page.hasNewer,
        lastSeq: action.page.lastSeq,
        hasMore: older.length ? state.hasMore : action.page.hasMore,
        hasNewer: action.page.hasNewer,
        loaded: true,
      }
    }
    case 'append': {
      const { page } = action
      const messages = sortMessages(dedupe([...state.messages, ...page.messages]))
      return {
        ...state,
        ...withTurns(state, page),
        messages,
        running: page.running && !page.hasNewer,
        lastSeq: page.lastSeq,
        hasNewer: page.hasNewer,
      }
    }
    case 'prepend': {
      const known = new Set(state.messages.map((m) => m.id))
      const { page } = action
      const older = page.messages.filter((m) => !known.has(m.id))
      return { ...state, ...withTurns(state, page), messages: sortMessages([...older, ...state.messages]), hasMore: page.hasMore }
    }
    case 'events': {
      let s = state
      for (const ev of action.events) {
        if (ev.seq <= s.lastSeq) continue
        s = applyEvent(s, ev)
        s = s.lastSeq === ev.seq ? s : { ...s, lastSeq: ev.seq }
      }
      return s
    }
    case 'upsertMessage':
      return upsertMessage(state, action.message)
    case 'react':
      return { ...state, messages: state.messages.map((m) => (m.id === action.messageId ? withReactions(m, action.reactions) : m)) }
    case 'upsertApproval':
      return { ...state, approvals: upsertApproval(state.approvals, action.approval) }
    case 'upsertTakeover':
      return { ...state, takeovers: upsertById(state.takeovers, action.takeover) }
    case 'answered':
      return {
        ...state,
        approvals: state.approvals.filter((a) => a.status !== 'pending' || !action.ids.includes(a.id)),
        takeovers: state.takeovers.filter((t) => !isOpen(t) || !action.ids.includes(t.id)),
      }
  }
}

/** what a page says about its turns */
const withTurns = (s: ThreadState, page: MessagesPage) => ({
  approvals: page.approvals.reduce(upsertApproval, s.approvals),
  outcomes: { ...s.outcomes, ...page.outcomes },
})

const isOpen = (t: Takeover) => t.status === 'requested' || t.status === 'active'

// ---------------------------------------------------------------------------------------------

function applyEvent(s: ThreadState, ev: ThreadEvent): ThreadState {
  const d = ev.data ?? {}
  const runId = ev.runId ?? str(d.runId)
  switch (ev.type) {
    case 'RUN_STARTED':
      return startRun(s, runId)
    case 'RUN_FINISHED': {
      const outcome = d.outcome as { type?: string } | undefined
      return endRun(s, runId, outcome?.type === 'cancelled' ? 'interrupted' : 'done', null)
    }
    case 'RUN_ERROR':
      return endRun(s, runId, 'error', str(d.message) ?? str((d.error as { message?: unknown })?.message) ?? null)

    case 'CUSTOM':
      return applyCustom(s, runId, str(d.name) ?? '', d.value)

    default: {
      const live = liveOf(s, runId)
      const turn = fold(live, { ...d, type: ev.type })
      return turn === live ? s : withLive(s, { ...live, ...turn })
    }
  }
}

function applyCustom(s: ThreadState, runId: string | null, name: string, value: unknown): ThreadState {
  switch (name) {
    case IgorEvent.userMessage:
    case IgorEvent.sent: {
      const m = value as Message
      if (!m?.id) return s
      // one that arrives while a turn is live is shown inside that turn, where it came
      const next = s.messages.some((x) => x.id === m.id) ? s : { ...s, messages: insertMessage(s.messages, m) }
      return s.live && (name === IgorEvent.userMessage || s.live.runId === runId) ? { ...next, live: { ...s.live, ...interject(s.live, m.id) } } : next
    }
    case IgorEvent.message: {
      const m = value as Message
      if (!m?.id) return s
      return upsertMessage(s, m)
    }
    case IgorEvent.approval: {
      const a = value as Approval
      if (!a?.id) return s
      return { ...s, approvals: upsertApproval(s.approvals, a) }
    }
    case IgorEvent.takeover: {
      const t = value as Takeover
      if (!t?.id) return s
      return { ...s, takeovers: upsertById(s.takeovers, t) }
    }
    case IgorEvent.activity: {
      const text = typeof value === 'string' ? value : (str((value as Record<string, unknown>)?.text) ?? str((value as Record<string, unknown>)?.activity))
      return { ...s, activity: text && text.trim() ? text.trim() : null }
    }
    case IgorEvent.run: {
      const v = (value ?? {}) as { runId?: string; status?: string; error?: string; at?: string; private?: boolean; quiet?: boolean; told?: number }
      const id = v.runId ?? runId
      if (v.status === 'running') {
        const next = startRun(s, id)
        const live = next.live && withTold(next.live, v.told ?? 0)
        // private: a turn the owner didn't start; false again once they write into it (then it's theirs), and so is quiet
        if (live?.runId !== id || (live === next.live && !!live.private === !!v.private && !!live.quiet === !!v.quiet)) return next
        return { ...next, live: { ...live, private: !!v.private, quiet: !!v.quiet } }
      }
      if (v.status === 'done' || v.status === 'error' || v.status === 'interrupted') return endRun(s, id, v.status, v.error ?? null, v.at)
      return s
    }
    case IgorEvent.action: {
      // A card the agent posted (show_action). The stored message carries the same part later; the
      // show_action tool step itself is never shown (see isHiddenTool).
      const part = asActionPart((value as { part?: unknown } | null)?.part)
      if (!part) return s
      const live = liveOf(s, str((value as { runId?: unknown }).runId) ?? runId)
      return live.parts.some((p) => p.type === 'action' && sameAction(p, part)) ? s : withLive(s, { ...live, ...add(live, part) })
    }
    case IgorEvent.reaction: {
      const { messageId, reactions } = value as { messageId: string; reactions?: ReactionPart[] }
      // an igor from before told of one at a time
      return reactions ? threadReducer(s, { type: 'react', messageId, reactions }) : s
    }
    default:
      return s
  }
}

function asActionPart(v: unknown): ActionPart | null {
  if (!v || typeof v !== 'object') return null
  const p = v as Record<string, unknown>
  if (typeof p.action !== 'string' || !(ACTION_KINDS as readonly string[]).includes(p.action)) return null
  const title = str(p.title)?.trim()
  if (!title) return null
  return {
    type: 'action',
    action: p.action as ActionPart['action'],
    title,
    ...(str(p.target) ? { target: str(p.target)! } : {}),
    ...(str(p.note)?.trim() ? { note: str(p.note)!.trim() } : {}),
  }
}

const sameAction = (a: ActionPart, b: ActionPart) => a.action === b.action && a.target === b.target && a.title === b.title

/** Tool steps the chat never shows: show_action is shown as its card instead, and looking up a tool isn't work for anybody. */
export function isHiddenTool(name: string): boolean {
  return /(^|__)(show_action|ToolSearch)$/.test(name)
}

// --- runs ------------------------------------------------------------------------------------

/** a private turn's text: the assistant's own note, not a reply */
export function asNotes(parts: MessagePart[]): MessagePart[] {
  return parts.map((p) => (p.type === 'text' ? { ...p, private: true as const } : p))
}

/** They had heard the first few of its texts in a call, before they wrote into it: those are no part of the answer. */
function withTold(live: LiveTurn, told: number): LiveTurn {
  if (!told) return live
  let n = 0
  return { ...live, parts: live.parts.map((p) => (p.type === 'text' && n++ < told ? { ...p, private: true as const } : p)) }
}

const newLive = (runId: string | null): LiveTurn => ({ ...emptyTurn, runId, status: 'running', startedAt: new Date().toISOString() })

const isOf = (live: LiveTurn, runId: string | null) => !runId || !live.runId || live.runId === runId

/** the turn this belongs to: the one that goes on, or a new one */
const liveOf = (s: ThreadState, runId: string | null): LiveTurn => (s.live && isOf(s.live, runId) ? { ...s.live, runId: s.live.runId ?? runId } : newLive(runId))

const withLive = (s: ThreadState, live: LiveTurn): ThreadState => (s.live && isOf(s.live, live.runId) ? { ...s, live } : { ...retireLive(s), running: true, live })

function startRun(s: ThreadState, runId: string | null): ThreadState {
  if (s.live && (s.live.runId === runId || (runId === null && s.live.status === 'running'))) {
    return s.running && s.live.status === 'running' ? s : { ...s, running: true, live: { ...s.live, status: 'running' } }
  }
  return { ...retireLive(s), running: true, activity: null, live: newLive(runId) }
}

function endRun(s: ThreadState, runId: string | null, status: Exclude<RunOutcome, 'running'>, error: string | null, at = new Date().toISOString()): ThreadState {
  const live = s.live && isOf(s.live, runId) ? s.live : null
  let next: ThreadState = { ...s, running: s.live && !live ? s.running : false, activity: null }
  if (live) next.live = { ...live, parts: closed(live.parts, status === 'done'), status, open: null }
  const key = runId ?? live?.runId
  if (key && status !== 'done') next.outcomes = { ...s.outcomes, [key]: { status, error, at } }
  // it said and did nothing
  if (live && !hasDone(live.parts)) next = { ...next, live: null }
  return next
}

const hasDone = (parts: MessagePart[]) => parts.some((p) => p.type !== 'interjection')

/** There may be nothing to see of the turn that goes: a reaction started it, or (while the work is hidden) not the owner. */
export const isQuiet = ({ live }: ThreadState, showsWork: boolean) => !!live && (!!live.quiet || (!!live.private && !showsWork))

/** Move a live turn into the message list as a temporary message (until its stored version arrives). */
function retireLive(s: ThreadState): ThreadState {
  const { live } = s
  if (!live || !hasDone(live.parts)) return { ...s, live: null }
  const temp: Message = {
    id: LIVE_PREFIX + (live.runId ?? live.startedAt),
    threadId: '',
    role: 'assistant',
    parts: asPieces(live.private ? asNotes(live.parts) : live.parts),
    source: 'web',
    runId: live.runId,
    taskId: null,
    fromAgent: null,
    context: null,
    createdAt: live.startedAt,
  }
  return { ...s, messages: insertMessage(s.messages, temp), live: null }
}

// --- messages --------------------------------------------------------------------------------

function upsertMessage(s: ThreadState, m: Message): ThreadState {
  if (m.role !== 'assistant') return { ...s, messages: insertMessage(s.messages, m) }
  // what a turn came to takes its place, and that of a copy of it
  const live = s.live && (m.runId ? isOf(s.live, m.runId) : s.live.status !== 'running') ? null : s.live
  const messages = m.runId ? s.messages.filter((x) => x.id !== LIVE_PREFIX + m.runId) : s.messages
  return { ...s, live, messages: insertMessage(messages, m) }
}

function insertMessage(messages: Message[], m: Message): Message[] {
  const i = messages.findIndex((x) => x.id === m.id)
  if (i >= 0) {
    const copy = messages.slice()
    copy[i] = m
    return copy
  }
  const last = messages[messages.length - 1]
  if (!last || compareMessages(last, m) <= 0) return [...messages, m]
  return sortMessages([...messages, m])
}

function compareMessages(a: Message, b: Message): number {
  if (a.createdAt < b.createdAt) return -1
  if (a.createdAt > b.createdAt) return 1
  return 0
}

function sortMessages(messages: Message[]): Message[] {
  return messages.slice().sort(compareMessages)
}

function dedupe(messages: Message[]): Message[] {
  const seen = new Set<string>()
  return messages.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id)
  if (i < 0) return [...list, item]
  const copy = list.slice()
  copy[i] = item
  return copy
}

/** what was answered stays answered, also when its asking is told once more */
function upsertApproval(list: Approval[], a: Approval): Approval[] {
  return a.status === 'pending' && list.some((x) => x.id === a.id && x.status !== 'pending') ? list : upsertById(list, a)
}

// --- helpers ---------------------------------------------------------------------------------

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

// --- derived ---------------------------------------------------------------------------------

export type AgentActivity = 'idle' | 'working' | 'approval' | 'hands'

export function threadActivity(s: ThreadState, showsWork: boolean): AgentActivity {
  if (s.approvals.some((a) => a.status === 'pending')) return 'approval'
  if (s.takeovers.some(isOpen)) return 'hands'
  if (s.running && !isQuiet(s, showsWork)) return 'working'
  return 'idle'
}
