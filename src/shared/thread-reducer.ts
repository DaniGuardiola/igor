// Folds a thread's stored messages plus its live AG-UI event log into what the chat renders.
// Pure and synchronous so it can be tested offline. Raw events are never kept: each one is applied
// to the fold and dropped, so memory stays bounded by what is on screen.
import type { MessagesPage, TurnOutcome } from '@shared/api'
import { isToolDenied, isToolError } from '@shared/tool-result'
import { ACTION_KINDS, IgorEvent, type ActionPart, type Approval, type Message, type MessagePart, type Takeover, type ThreadEvent, type ToolWords } from '@shared/types'

export type RunOutcome = 'running' | 'done' | 'error' | 'interrupted'

export interface LiveTurn {
  runId: string | null
  parts: MessagePart[]
  /** a turn the owner didn't start: its text is the assistant's own note, not a reply */
  private?: boolean
  status: RunOutcome
  startedAt: string
  /**
   * Messages that arrived during this run, and how many parts existed when they did: user messages
   * the agent took mid-run, and assistant messages a tool delivered (send_file, send_to_user,
   * computer_request_human), which carry this run's runId but are not its final message.
   */
  interjections: { at: number; message: Message }[]
  /**
   * id of the last same-run assistant message taken as a tool delivery while nothing streamed after
   * it. If the run ends right after it (igor.run, no RUN_FINISHED first), it was the run's final
   * message after all.
   */
  pendingFold: string | null
  /** messageId of the text / reasoning message the last part belongs to */
  openText: string | null
  openThinking: string | null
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
  /** runs whose final (folded) assistant message is stored: their late events are ignored */
  foldedRuns: Record<string, true>
  /** emoji reactions the agent put on messages (igor.reaction), keyed by message id */
  reactions: Record<string, string[]>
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
  | { type: 'upsertApproval'; approval: Approval }
  | { type: 'upsertTakeover'; takeover: Takeover }
  /** these don't wait for an answer any more, whatever it was */
  | { type: 'answered'; ids: string[] }

export const MAX_RESULT_CHARS = 4000
export const LIVE_PREFIX = 'live:'
/** CUSTOM event: the agent reacted to a message, value { messageId, emoji } */
export const REACTION_EVENT = IgorEvent.reaction

export const emptyThread: ThreadState = {
  messages: [],
  live: null,
  running: false,
  activity: null,
  approvals: [],
  takeovers: [],
  outcomes: {},
  foldedRuns: {},
  reactions: {},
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
        reactions: state.reactions,
        messages,
        foldedRuns: foldedFromPage(messages, action.page.running),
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
        foldedRuns: foldedFromPage(messages, page.running),
        running: page.running && !page.hasNewer,
        lastSeq: page.lastSeq,
        hasNewer: page.hasNewer,
      }
    }
    case 'prepend': {
      const known = new Set(state.messages.map((m) => m.id))
      const { page } = action
      const older = page.messages.filter((m) => !known.has(m.id))
      // older pages hold only finished runs
      const foldedRuns = { ...state.foldedRuns }
      for (const m of older) if (m.role === 'assistant' && m.runId) foldedRuns[m.runId] = true
      return { ...state, ...withTurns(state, page), messages: sortMessages([...older, ...state.messages]), foldedRuns, hasMore: page.hasMore }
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

    case 'TEXT_MESSAGE_START':
      return s
    case 'TEXT_MESSAGE_CONTENT':
    case 'TEXT_MESSAGE_CHUNK': {
      const role = str(d.role)
      if (role && role !== 'assistant') return s
      const delta = str(d.delta) ?? ''
      if (!delta) return s
      const id = str(d.messageId) ?? 'text'
      return withLive(s, runId, (live) => appendText(live, id, delta))
    }
    case 'TEXT_MESSAGE_END':
      return s.live ? { ...s, live: { ...s.live, openText: null } } : s

    case 'REASONING_START':
    case 'REASONING_MESSAGE_START':
    case 'REASONING_END':
      return s
    case 'REASONING_MESSAGE_CONTENT':
    case 'REASONING_MESSAGE_CHUNK': {
      const delta = str(d.delta) ?? ''
      if (!delta) return s
      const id = str(d.messageId) ?? 'thinking'
      return withLive(s, runId, (live) => appendThinking(live, id, delta))
    }
    case 'REASONING_MESSAGE_END':
      return s.live ? { ...s, live: { ...s.live, openThinking: null } } : s

    case 'TOOL_CALL_START': {
      const toolCallId = str(d.toolCallId)
      if (!toolCallId) return s
      const name = str(d.toolCallName) ?? str(d.toolName) ?? 'tool'
      return withLive(s, runId, (live) => {
        if (findTool(live.parts, toolCallId) >= 0) return live
        const part: MessagePart = { type: 'tool', toolCallId, name, args: '', status: 'running', ...(d.words ? { words: d.words as ToolWords } : {}) }
        return { ...live, parts: [...live.parts, part], openText: null, openThinking: null }
      })
    }
    case 'TOOL_CALL_ARGS': {
      const toolCallId = str(d.toolCallId)
      const delta = str(d.delta) ?? ''
      if (!toolCallId || !delta) return s
      return updateTool(s, runId, toolCallId, (p) => ({ ...p, args: p.args + delta }))
    }
    case 'TOOL_CALL_END': {
      const toolCallId = str(d.toolCallId)
      if (!toolCallId) return s
      return updateTool(s, runId, toolCallId, (p) => {
        let next = p
        if (!p.args && d.input !== undefined) next = { ...next, args: safeJson(d.input) }
        if (d.result !== undefined && p.result === undefined) next = { ...next, result: clip(asText(d.result)), status: 'done' }
        return next
      })
    }
    case 'TOOL_CALL_RESULT': {
      const toolCallId = str(d.toolCallId)
      if (!toolCallId) return s
      const text = asText(d.content)
      const status = isToolDenied(d, text) ? 'denied' : isToolError(d) ? 'error' : 'done'
      return updateTool(s, runId, toolCallId, (p) => ({
        ...p,
        result: clip(text),
        status: p.status === 'denied' ? 'denied' : status,
      }))
    }

    case 'CUSTOM':
      return applyCustom(s, runId, str(d.name) ?? '', d.value)

    default:
      return s
  }
}

function applyCustom(s: ThreadState, runId: string | null, name: string, value: unknown): ThreadState {
  switch (name) {
    case IgorEvent.userMessage: {
      const m = value as Message
      if (!m?.id) return s
      if (s.messages.some((x) => x.id === m.id)) return s
      // A message that arrives while a turn is live is shown inside that turn, where it was written.
      if (s.live && !s.live.interjections.some((i) => i.message.id === m.id)) {
        return {
          ...s,
          live: { ...s.live, interjections: [...s.live.interjections, { at: s.live.parts.length, message: m }] },
        }
      }
      return upsertMessage(s, m)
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
      const v = (value ?? {}) as { runId?: string; status?: string; error?: string; at?: string; private?: boolean }
      const id = v.runId ?? runId
      if (v.status === 'running') {
        const next = startRun(s, id)
        // private: a turn the owner didn't start; false again once they write into it (then it's theirs)
        return next.live && next.live.runId === id && !!next.live.private !== !!v.private ? { ...next, live: { ...next.live, private: !!v.private } } : next
      }
      if (v.status === 'done' || v.status === 'error' || v.status === 'interrupted') return endRun(s, id, v.status, v.error ?? null, v.at)
      return s
    }
    case IgorEvent.action: {
      // A card the agent posted (show_action). The stored message carries the same part later; the
      // show_action tool step itself is never shown (see isHiddenTool).
      const part = asActionPart((value as { part?: unknown } | null)?.part)
      if (!part) return s
      const id = str((value as { runId?: unknown }).runId) ?? runId
      return withLive(s, id, (live) => (live.parts.some((p) => p.type === 'action' && sameAction(p, part)) ? live : { ...live, parts: [...live.parts, part], openText: null, openThinking: null }))
    }
    case REACTION_EVENT: {
      const v = (value ?? {}) as { messageId?: unknown; emoji?: unknown }
      const emoji = str(v.emoji)?.trim()
      if (!emoji) return s
      const target = str(v.messageId) ?? latestUserMessageId(s)
      if (!target) return s
      const list = s.reactions[target] ?? []
      if (list.includes(emoji)) return s
      return { ...s, reactions: { ...s.reactions, [target]: [...list, emoji] } }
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

function newLive(runId: string | null): LiveTurn {
  return {
    runId,
    parts: [],
    status: 'running',
    startedAt: new Date().toISOString(),
    interjections: [],
    pendingFold: null,
    openText: null,
    openThinking: null,
  }
}

function isFinalized(s: ThreadState, runId: string | null): boolean {
  return !!runId && s.foldedRuns[runId] === true
}

const hasToolPart = (m: Message) => m.parts.some((p) => p.type === 'tool')

/**
 * Which runs in a freshly loaded page already have their final message. While the thread is
 * running, the newest run's tool-less assistant messages may be mid-run tool deliveries, so that run
 * stays open (its final message would carry its tool steps).
 */
function foldedFromPage(messages: Message[], running: boolean): Record<string, true> {
  const folded: Record<string, true> = {}
  let newestRun: string | null = null
  for (const m of messages) if (m.role === 'assistant' && m.runId) newestRun = m.runId
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.runId) continue
    if (running && m.runId === newestRun && !hasToolPart(m)) continue
    folded[m.runId] = true
  }
  return folded
}

/** The live turn's run got its final message: move what arrived mid-run into the list, drop the turn. */
function finalizeLive(s: ThreadState, runId: string): ThreadState {
  const live = s.live
  let messages = s.messages
  if (live) for (const i of live.interjections) messages = insertMessage(messages, i.message)
  const tempId = LIVE_PREFIX + runId
  if (messages.some((x) => x.id === tempId)) messages = messages.filter((x) => x.id !== tempId)
  return { ...s, messages, live: null, foldedRuns: { ...s.foldedRuns, [runId]: true } }
}

function latestUserMessageId(s: ThreadState): string | null {
  const inLive = s.live?.interjections.filter((i) => i.message.role === 'user').pop()
  if (inLive) return inLive.message.id
  for (let i = s.messages.length - 1; i >= 0; i--) if (s.messages[i].role === 'user') return s.messages[i].id
  return null
}

function startRun(s: ThreadState, runId: string | null): ThreadState {
  if (s.live && (s.live.runId === runId || (runId === null && s.live.status === 'running'))) {
    return s.running && s.live.status === 'running' ? s : { ...s, running: true, live: { ...s.live, status: 'running' } }
  }
  if (isFinalized(s, runId)) return s
  const base = s.live ? retireLive(s) : s
  return { ...base, running: true, activity: null, live: newLive(runId) }
}

function endRun(s: ThreadState, runId: string | null, status: Exclude<RunOutcome, 'running'>, error: string | null, at = new Date().toISOString()): ThreadState {
  // The run ended right after a same-run assistant message with nothing streamed in between: take
  // that message as the run's final one (it came before RUN_FINISHED). If it was really a tool
  // delivery, the final message follows at once and is simply added.
  const pending = s.live?.pendingFold ? s.live : null
  if (pending && (runId === null || pending.runId === null || pending.runId === runId)) {
    const key = pending.runId ?? runId
    if (key) s = finalizeLive(s, key)
  }
  let next: ThreadState = { ...s, running: s.live && runId && s.live.runId !== runId ? s.running : false, activity: null }
  if (next.live && (runId === null || next.live.runId === null || next.live.runId === runId)) {
    const parts = next.live.parts.map((p) => (p.type === 'tool' && p.status === 'running' ? { ...p, status: status === 'done' ? ('done' as const) : ('error' as const) } : p))
    next = { ...next, live: { ...next.live, parts, status, openText: null, openThinking: null } }
  }
  const key = runId ?? next.live?.runId
  if (key && (status === 'error' || status === 'interrupted')) {
    next = { ...next, outcomes: { ...next.outcomes, [key]: { status, error, at } } }
  }
  // Nothing was said and nothing was done: drop the empty live turn.
  if (next.live && next.live.status !== 'running' && next.live.parts.length === 0) {
    next = retireLive(next)
  }
  return next
}

/** Move a live turn into the message list as a temporary message (until its stored version arrives). */
function retireLive(s: ThreadState): ThreadState {
  const live = s.live
  if (!live) return s
  let messages = s.messages
  for (const i of live.interjections) messages = insertMessage(messages, i.message)
  if (live.parts.length > 0 && !isFinalized(s, live.runId)) {
    const parts = live.private ? asNotes(live.parts) : live.parts.slice()
    // where the owner wrote, as the stored message has it; from the end, so the places stay right
    for (const { at, message } of live.interjections.toReversed()) if (message.role === 'user') parts.splice(at, 0, { type: 'interjection', messageId: message.id })
    const temp: Message = {
      id: LIVE_PREFIX + (live.runId ?? live.startedAt),
      threadId: '',
      role: 'assistant',
      parts,
      source: 'web',
      runId: live.runId,
      taskId: null,
      fromAgent: null,
      context: null,
      createdAt: live.startedAt,
    }
    messages = insertMessage(messages, temp)
  }
  return { ...s, messages, live: null }
}

function withLive(s: ThreadState, runId: string | null, fn: (live: LiveTurn) => LiveTurn): ThreadState {
  if (isFinalized(s, runId)) return s
  let live = s.live
  let base = s
  if (!live || (runId && live.runId && live.runId !== runId)) {
    base = live ? retireLive(s) : s
    live = newLive(runId)
    base = { ...base, running: true }
  } else if (!live.runId && runId) {
    live = { ...live, runId }
  }
  const next = fn(live)
  return { ...base, live: next.pendingFold ? { ...next, pendingFold: null } : next }
}

// --- parts -----------------------------------------------------------------------------------

function appendText(live: LiveTurn, id: string, delta: string): LiveTurn {
  const last = live.parts[live.parts.length - 1]
  if (last && last.type === 'text' && live.openText === id) {
    const parts = live.parts.slice()
    parts[parts.length - 1] = { type: 'text', text: last.text + delta }
    return { ...live, parts }
  }
  return { ...live, parts: [...live.parts, { type: 'text', text: delta }], openText: id, openThinking: null }
}

function appendThinking(live: LiveTurn, id: string, delta: string): LiveTurn {
  const last = live.parts[live.parts.length - 1]
  if (last && last.type === 'thinking' && live.openThinking === id) {
    const parts = live.parts.slice()
    parts[parts.length - 1] = { type: 'thinking', text: last.text + delta }
    return { ...live, parts }
  }
  return { ...live, parts: [...live.parts, { type: 'thinking', text: delta }], openThinking: id, openText: null }
}

type ToolPart = Extract<MessagePart, { type: 'tool' }>

function findTool(parts: MessagePart[], toolCallId: string): number {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.type === 'tool' && p.toolCallId === toolCallId) return i
  }
  return -1
}

function updateTool(s: ThreadState, runId: string | null, toolCallId: string, fn: (p: ToolPart) => ToolPart): ThreadState {
  if (!s.live) return s
  if (runId && s.live.runId && s.live.runId !== runId) return s
  const i = findTool(s.live.parts, toolCallId)
  if (i < 0) return s
  const parts = s.live.parts.slice()
  parts[i] = fn(parts[i] as ToolPart)
  return { ...s, live: { ...s.live, parts, pendingFold: null } }
}

// --- messages --------------------------------------------------------------------------------

function upsertMessage(s: ThreadState, m: Message): ThreadState {
  let next = s
  if (m.role === 'assistant' && m.runId) {
    const live = next.live
    const sameRun = !!live && (live.runId === m.runId || live.runId === null)
    if (live && sameRun && live.status === 'running' && !hasToolPart(m)) {
      // A tool delivered this mid-run (send_file, send_to_user, computer_request_human): show it where
      // it happened and keep streaming. The run's final message comes after RUN_FINISHED, or carries
      // the run's tool steps (a delivery always comes from a tool call).
      if (live.interjections.some((i) => i.message.id === m.id) || next.messages.some((x) => x.id === m.id)) return next
      return {
        ...next,
        live: { ...live, interjections: [...live.interjections, { at: live.parts.length, message: m }], pendingFold: m.id },
      }
    }
    if (!live && next.running && !hasToolPart(m)) {
      // live turn not rebuilt yet (page reloaded mid-run): may be a delivery, don't close the run
      return { ...next, messages: insertMessage(next.messages, m) }
    }
    // The stored message replaces the live turn and any temporary copy of it.
    if (live && sameRun) next = finalizeLive(next, m.runId)
    else {
      const tempId = LIVE_PREFIX + m.runId
      const messages = next.messages.some((x) => x.id === tempId) ? next.messages.filter((x) => x.id !== tempId) : next.messages
      next = { ...next, messages, foldedRuns: { ...next.foldedRuns, [m.runId]: true } }
    }
  } else if (m.role === 'assistant' && !m.runId && next.live && next.live.status !== 'running') {
    next = { ...next, live: null }
  }
  return { ...next, messages: insertMessage(next.messages, m) }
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

function asText(v: unknown): string {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) {
    return v
      .map((c) => (typeof c === 'string' ? c : c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (v === undefined || v === null) return ''
  return safeJson(v)
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

function clip(s: string): string {
  return s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}…` : s
}

// --- derived ---------------------------------------------------------------------------------

export type AgentActivity = 'idle' | 'working' | 'approval' | 'hands'

export function threadActivity(s: ThreadState): AgentActivity {
  if (s.approvals.some((a) => a.status === 'pending')) return 'approval'
  if (s.takeovers.some(isOpen)) return 'hands'
  if (s.running) return 'working'
  return 'idle'
}
