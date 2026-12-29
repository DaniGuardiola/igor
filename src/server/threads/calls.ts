// A call and the main chat it belongs to are two conversations of one assistant: each is told what was said in the other since its
// last turn. docs/architecture.md, "Calls".
import type { Message, MessagePart } from '@shared/types'
import { getDb, kvDelete, kvGet, kvSet } from '../db'
import { recentMessages } from '../brains/history'
import { ownerTimezone } from '../owner'
import type { Services } from '../services'
import { schedulerStore } from '../scheduler/scheduler'
import { shortDay, localParts } from '../scheduler/time'
import { USER_SOURCES } from '../tools/types'
import { isStop } from '../voice/hearing'
import { oneSaid } from './quoted'
import { clip, visibleText } from './visible'

type Threads = Pick<Services, 'threads'>

/** What one turn is told of the other conversation. */
export interface Told {
  text: string
  /** the turn didn't come to reading it: the next one is told */
  undo(): void
}
const NOTHING: Told = { text: '', undo() {} }

/** … at most: `recall` finds the rest */
const MOST = 8_000
/** of the chat, for a call that begins */
const BEFORE = 20_000
const STOPS = ' [igor: maybe the answer to what you had just asked, maybe only about the talking or the call. It doesn’t say by itself that any work was stopped]'
/** of what a turn wrote that still goes on */
const UNDER_WAY = 4_000
/** of what was handed over in calls: so many, from so long ago, and so much of each */
const HANDED = { count: 24, ms: 3 * 24 * 60 * 60_000, chars: 300, all: 8_000 }

const key = (threadId: string) => `call.told.${threadId}`
export const forgetTold = (threadId: string) => kvDelete(key(threadId))

/** The end of it, whole lines. */
function lastOf(lines: string[], most: number): string[] {
  let left = most
  const from = lines.findLastIndex((l) => (left -= l.length + 1) < 0) + 1
  return from ? ['(what came before is left out: recall finds it)', ...lines.slice(from)] : lines
}

const clock = (at: string) => localParts(new Date(at), ownerTimezone()).time
const when = (at: string) => `${shortDay(new Date(at), ownerTimezone())} ${clock(at)}`

const files = (parts: MessagePart[]) => parts.flatMap((p) => (p.type === 'file' ? [`[file: ${p.name}]`] : []))
const said = (m: Message) => [m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' '), ...files(m.parts)].filter(Boolean).join(' ').trim()

/** Said in calls of this main chat after a time. What the chat's own work had said there it knows. */
function linesOfCalls(s: Threads, mainThreadId: string, after: string): { lines: string[]; at: string } {
  const rows = getDb()
    .prepare(
      `SELECT m.id FROM thread t JOIN message m ON m.thread_id = t.id
        WHERE t.parent_thread_id = ? AND t.kind = 'call' AND m.created_at > ? AND (m.role = 'user' OR (m.role = 'assistant' AND m.source <> 'call'))
        ORDER BY m.created_at, m.rowid`,
    )
    .all(mainThreadId, after) as { id: string }[]
  const all = rows.map((r) => s.threads.findMessage(r.id)!)
  return {
    lines: all.flatMap((m) => (said(m) ? [`(${when(m.createdAt)}) ${m.role === 'user' ? 'Them' : 'You'}: ${oneSaid(said(m))}${m.role === 'user' && isStop(said(m)) ? STOPS : ''}`] : [])),
    at: all.at(-1)?.createdAt ?? after,
  }
}

/** For a turn in the main chat: what was said in its calls since the one before. `isOn`: there is one now */
export function saidInCall(s: Threads, mainThreadId: string, isOn: boolean): Told {
  const before = kvGet<string>(key(mainThreadId)) ?? ''
  const { lines, at } = linesOfCalls(s, mainThreadId, before)
  if (!lines.length) return NOTHING
  kvSet(key(mainThreadId), at)
  const text = [
    `[igor · said in your voice call with them since your last turn here. What you handed over from it comes, or came, as a message of its own]`,
    ...lastOf(lines, MOST),
    `[igor · ${isOn ? 'the call goes on' : 'that call is over'}]`,
  ].join('\n')
  return { text, undo: () => kvSet(key(mainThreadId), before) }
}

/** The end of the main chat, for the prompt of a call. What comes in it later is told by `inChat`. */
export function chatBefore(s: Threads, mainThreadId: string, callThreadId: string): string {
  const all = recentMessages(s.threads, mainThreadId, { forCall: true })
  if (!kvGet(key(callThreadId))) kvSet(key(callThreadId), s.threads.messages(mainThreadId, { limit: 1 }).messages.at(-1)?.createdAt ?? new Date(0).toISOString())
  const chat = lastOf(
    all.map((m) => `(${when(m.at)}) ${m.isCall ? '' : m.role === 'user' ? 'Them: ' : 'You: '}${m.isCall ? m.text : oneSaid(m.text)}`),
    BEFORE,
  ).join('\n\n')
  return [chat, settled(mainThreadId), underWay(mainThreadId), waitedFor(s.threads.get(mainThreadId)?.agentId)].filter(Boolean).join('\n\n')
}

/** What the turn that goes on in the chat has written so far: it's a message there only once that is over, and that can take an hour. Not one that igor began: that is private. */
function underWay(mainThreadId: string): string {
  const rows = getDb()
    .prepare(
      `SELECT MIN(e.created_at) AS at, group_concat(json_extract(e.data, '$.delta'), '') AS text
        FROM (SELECT * FROM event WHERE thread_id = ? AND type = 'TEXT_MESSAGE_CONTENT' ORDER BY seq) e JOIN run r ON r.id = e.run_id
        WHERE r.status = 'running' AND r.trigger IN (${[...USER_SOURCES].map((x) => `'${x}'`).join(', ')}) AND json_extract(e.data, '$.subagentRunId') IS NULL
        GROUP BY json_extract(e.data, '$.messageId') ORDER BY MIN(e.seq)`,
    )
    .all(mainThreadId) as { at: string; text: string }[]
  const lines = rows.flatMap((r) => (r.text.trim() ? [`(${when(r.at)}) ${oneSaid(clip(r.text.trim(), 1_000))}`] : []))
  return lines.length
    ? [
        '[igor · what you wrote so far in the turn that goes on in your chat; they may not have read or heard it. When that is news to them it comes by itself, so say it only when they ask, or before you ask them about it]',
        ...lastOf(lines, UNDER_WAY),
      ].join('\n')
    : ''
}

/** begun: a turn has it. Nothing: it waits, or that turn is over and went well */
export type HowEnded = 'begun' | 'stopped' | 'failed'
const endKey = (messageId: string) => `call.handed.${messageId}`
export const noteHanded = (messageId: string, how: HowEnded | null) => (how ? kvSet(endKey(messageId), how) : kvDelete(endKey(messageId)))

/** Of a turn that had several, nobody knows which of them were done by then. */
function howEnded(how: HowEnded | null | undefined, isAtIt: boolean): string {
  if (how === 'stopped') return ' (they stopped the work on this: they may not want it any more, and some of it may be done)'
  // igor was killed in the middle of it
  if (how === 'failed' || (how === 'begun' && !isAtIt)) return ' (the work on this broke off: it may not be done)'
  return ''
}

/** What they had it do in earlier calls: of a long one the transcript has only the end, and what they said before that is still their word. */
function settled(mainThreadId: string): string {
  const rows = getDb()
    .prepare(
      // not what a turn handed over that they hadn't spoken in: nobody said yes to that
      `SELECT m.id, m.context, m.created_at AS at FROM message m JOIN run r ON r.id = m.run_id
        WHERE m.thread_id = ? AND m.source = 'call' AND m.role = 'system' AND m.context IS NOT NULL AND m.created_at > ?
          AND r.trigger IN (${[...USER_SOURCES].map((x) => `'${x}'`).join(', ')})
        ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
    )
    .all(mainThreadId, new Date(Date.now() - HANDED.ms).toISOString(), HANDED.count) as { id: string; context: string; at: string }[]
  const isAtIt = !!getDb().prepare("SELECT 1 FROM run WHERE thread_id = ? AND status = 'running'").get(mainThreadId)
  const lines = rows.reverse().flatMap((r) => {
    const title = titleOf(r)
    const brief = r.context.slice(r.context.indexOf('\n') + 1)
    return title ? [`(${when(r.at)}) “${title}”${howEnded(kvGet<HowEnded>(endKey(r.id)), isAtIt)}: ${oneSaid(clip(brief, HANDED.chars))}`] : []
  })
  if (!lines.length) return ''
  return [
    '[igor · what they asked for or said yes to in earlier calls, and you handed over. A later one replaces an earlier one. That one is here doesn’t say that it’s done]',
    ...lastOf(lines, HANDED.all),
  ].join('\n')
}

/** What it goes on with once somebody answers, say. */
function waitedFor(agentId: string | undefined): string {
  const watches = agentId ? schedulerStore.listWatches(agentId).reverse() : []
  if (!watches.length) return ''
  return ['[igor · what you wait for. You go on with each by yourself when it comes]', ...watches.map((w) => `(since ${when(w.createdAt)}) ${oneSaid(clip(w.description, 200))}`)].join('\n')
}

/** For a turn in a call: what was written in the chat since the one before, and what they were told there by the work that goes on in it. */
export function inChat(s: Threads, callThreadId: string, mainThreadId: string): Told {
  const before = kvGet<string>(key(callThreadId)) ?? ''
  const told = s.threads.messages(callThreadId, { after: before, limit: 200 }).messages.filter((m) => m.role === 'assistant' && !m.runId)
  const heard = new Set(told.map((m) => visibleText(m.parts)))
  const chat = s.threads
    .messages(mainThreadId, { after: before, limit: 200 })
    // what it sent there itself it knows
    .messages.filter((m) => m.taskId !== callThreadId && !m.fromAgent && (visibleText(m.parts) || files(m.parts).length) && !heard.has(visibleText(m.parts)))
  const lines = [
    ...told.map((m) => ({ at: m.createdAt, text: `You told them, here in the call: ${oneSaid(said(m))}` })),
    ...chat.map((m) => ({
      at: m.createdAt,
      text: `${m.role === 'user' ? 'They wrote in the chat' : m.role === 'assistant' ? 'You wrote in the chat' : 'igor wrote in the chat'}: ${oneSaid(clip([visibleText(m.parts), ...files(m.parts)].filter(Boolean).join(' '), 2_000))}`,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  if (!lines.length) return NOTHING
  kvSet(key(callThreadId), lines.at(-1)!.at)
  return {
    text: [
      '[igor · since they last spoke]',
      ...lastOf(
        lines.map((l) => `(${clock(l.at)}) ${l.text}`),
        MOST,
      ),
    ].join('\n'),
    undo: () => kvSet(key(callThreadId), before),
  }
}

// ── what is handed over ─────────────────────────────────────────────────────

/** what the main chat reads of it */
export const handedOver = (title: string, brief: string) => `“${title.replace(/[“”\n]/g, ' ').trim()}”\n${brief}`
export const titleOf = (m: Pick<Message, 'context'>) => /^“([^”]*)”/.exec(m.context ?? '')?.[1] ?? ''

/** … in this call, oldest first */
export function handedIn(callThreadId: string): string[] {
  const rows = getDb()
    .prepare(`SELECT m.context FROM run r JOIN message m ON m.run_id = r.id WHERE r.thread_id = ? AND m.source = 'call' AND m.thread_id <> r.thread_id ORDER BY m.created_at, m.rowid`)
    .all(callThreadId) as { context: string | null }[]
  return [...new Set(rows.map(titleOf).filter(Boolean))]
}
