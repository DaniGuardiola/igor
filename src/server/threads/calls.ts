// A call and the main chat it belongs to are two conversations of one assistant, and the call is the bridge: it hands over what the chat
// needs, and is told what comes in the chat. When it's over the chat gets a short list of what happened in it (call-record.ts). docs/architecture.md, "Calls".
import type { Message, MessagePart } from '@shared/types'
import { getDb, kvDelete, kvGet, kvSet } from '../db'
import { recentMessages } from '../brains/history'
import type { Services } from '../services'
import type { Reason } from '../voice/ring'
import { schedulerStore } from '../scheduler/scheduler'
import { USER_SOURCES } from '../tools/types'
import { callsOf, clock, lastOf, recordOf, when } from './call-record'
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
/** of what a turn wrote that still goes on */
const UNDER_WAY = 4_000
/** of the calls before this one: so many, and so much of all of them */
const CALLS = { count: 12, all: 8_000 }

const BEING_WRITTEN =
  '[igor · you two talked on the phone just now, and your list of what happened in that call is still being written. If this only makes sense with what was said there, recall finds that.]'

const key = (threadId: string) => `call.told.${threadId}`
const reasonKey = (callThreadId: string) => `call.reason.${callThreadId}`
export const forgetTold = (threadId: string) => {
  kvDelete(key(threadId))
  kvDelete(reasonKey(threadId))
}

/** The assistant began this call itself. */
export const noteReason = (callThreadId: string, { topic, brief }: Reason) => kvSet(reasonKey(callThreadId), { topic, brief })
export const reasonOf = (callThreadId: string) => kvGet<Pick<Reason, 'topic' | 'brief'>>(reasonKey(callThreadId))
/** … as the chat knows it afterwards: it's the call that it made */
function withWhy(callThreadId: string, record: string): string {
  const why = record && reasonOf(callThreadId)
  return why ? `(the call you made with call_user, about “${oneSaid(why.topic)}”)\n${record}` : record
}
/** … as the call knows it from its beginning */
function whyCalled(callThreadId: string): string {
  const why = reasonOf(callThreadId)
  return why
    ? `[igor · in this call it's you who called them, from your chat, and they picked up. It's about “${oneSaid(why.topic)}”. What you say first is said for you; go on from there. What you noted for the call]\n${why.brief || '(nothing)'}`
    : ''
}

const files = (parts: MessagePart[]) => parts.flatMap((p) => (p.type === 'file' ? [`[file: ${p.name}]`] : []))
const said = (m: Message) => [m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' '), ...files(m.parts)].filter(Boolean).join(' ').trim()

/**
 * For a turn in the main chat: its calls since the one before, each as the list of what happened in it. `isAtIt`: that one is still being
 * written, and the next turn is told. What a call that goes on needs from the chat it hands over.
 */
export function fromCalls(s: Threads, mainThreadId: string, isAtIt: (callThreadId: string) => boolean): Told {
  const before = kvGet<string>(key(mainThreadId)) ?? ''
  const over = callsOf(mainThreadId, before).filter((c) => c.entered && c.entered > before)
  const waits = over.findIndex((c) => isAtIt(c.id))
  const calls = (waits < 0 ? over : over.slice(0, waits)).map((c) => ({ at: c.entered!, text: withWhy(c.id, recordOf(s, c.id)) }))
  const hint = waits < 0 ? [] : [BEING_WRITTEN]
  if (!calls.length) return { ...NOTHING, text: hint.join('') }
  kvSet(key(mainThreadId), calls.at(-1)!.at)
  const undo = () => kvSet(key(mainThreadId), before)
  const records = calls.flatMap((c) => c.text || [])
  if (!records.length) return { text: hint.join(''), undo }
  return {
    text: ['[igor · since your last turn here you two talked on the phone. This is what you noted when it was over; recall finds what was said]', ...lastOf(records, MOST), ...hint].join('\n'),
    undo,
  }
}

/** The end of the main chat, for the prompt of a call, and the calls before it. What comes in the chat later is told by `inChat`. */
export function chatBefore(s: Threads, mainThreadId: string, callThreadId: string): string {
  const all = recentMessages(s, mainThreadId, { forCall: true })
  if (!kvGet(key(callThreadId))) kvSet(key(callThreadId), s.threads.messages(mainThreadId, { limit: 1 }).messages.at(-1)?.createdAt ?? new Date(0).toISOString())
  const chat = lastOf(
    all.map((m) => `(${when(m.at)}) ${m.role === 'user' ? 'Them: ' : 'You: '}${oneSaid(m.text)}`),
    BEFORE,
  ).join('\n\n')
  return [chat, earlierCalls(s, mainThreadId, callThreadId), underWay(mainThreadId), waitedFor(s.threads.get(mainThreadId)?.agentId), whyCalled(callThreadId)].filter(Boolean).join('\n\n')
}

function earlierCalls(s: Threads, mainThreadId: string, callThreadId: string): string {
  const records = callsOf(mainThreadId, '')
    .filter((c) => c.id !== callThreadId)
    .slice(-CALLS.count)
    .flatMap((c) => recordOf(s, c.id) || [])
  return records.length ? ['[igor · your earlier calls with them, as you noted them. A later one replaces an earlier one]', ...lastOf(records, CALLS.all)].join('\n') : ''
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
        '[igor · your notes so far in the turn that goes on in your chat; they haven’t seen them. When something is news to them it comes by itself, so say it only when they ask, or before you ask them about it]',
        ...lastOf(lines, UNDER_WAY),
      ].join('\n')
    : ''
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
