// What is left of a call for whoever wasn't on it: its main chat, and the calls after it. Not what was said word by word, but the list of
// what happened, which the assistant writes when it's over. The owner sees the same list on the call's entry in the chat.
import type { CallPart, Message, MessagePart } from '@shared/types'
import { callLength } from '@shared/voice'
import { getDb, kvDelete, kvGet, kvSet } from '../db'
import { ownerTimezone } from '../owner'
import { localParts, shortDay } from '../scheduler/time'
import type { Services } from '../services'
import { oneSaid } from './quoted'
import { clip } from './visible'

type Threads = Pick<Services, 'threads'>

/** so many lines, and so much in each */
const LINES = 12
const LINE = 300
/** of what was said, when there is no list: its end */
const TAIL = 2_000

export const clock = (at: string) => localParts(new Date(at), ownerTimezone()).time
export const when = (at: string) => `${shortDay(new Date(at), ownerTimezone())} ${clock(at)}`

/** The end of it, whole lines. */
export function lastOf(lines: string[], most: number): string[] {
  let left = most
  const from = lines.findLastIndex((l) => (left -= l.length + 1) < 0) + 1
  return from ? ['(what came before is left out: recall finds it)', ...lines.slice(from)] : lines
}

// ── what is handed over ─────────────────────────────────────────────────────

/** what the main chat reads of it */
export const handedOver = (title: string, brief: string) => `“${title.replace(/[“”\n]/g, ' ').trim()}”\n${brief}`
export const titleOf = (m: Pick<Message, 'context'>) => /^“([^”]*)”/.exec(m.context ?? '')?.[1] ?? ''

/** begun: a turn has it. Nothing: it waits, or that turn is over and went well */
export type HowEnded = 'begun' | 'stopped' | 'failed'
const endKey = (messageId: string) => `call.handed.${messageId}`
export const noteHanded = (messageId: string, how: HowEnded | null) => (how ? kvSet(endKey(messageId), how) : kvDelete(endKey(messageId)))

const handed = (callThreadId: string) =>
  getDb()
    .prepare(
      `SELECT m.id, m.context, m.thread_id AS main FROM run r JOIN message m ON m.run_id = r.id
        WHERE r.thread_id = ? AND m.source = 'call' AND m.role = 'system' AND m.thread_id <> r.thread_id ORDER BY m.created_at, m.rowid`,
    )
    .all(callThreadId) as { id: string; context: string | null; main: string }[]

/** … in this call, oldest first */
export const handedIn = (callThreadId: string): string[] => [...new Set(handed(callThreadId).map(titleOf).filter(Boolean))]

/** What of it didn't come to its end. Of a turn that had several, nobody knows which of them were done by then. */
function unfinished(callThreadId: string): string[] {
  const rows = handed(callThreadId)
  const isAtIt = !!rows.length && !!getDb().prepare("SELECT 1 FROM run WHERE thread_id = ? AND status = 'running'").get(rows[0].main)
  return rows.flatMap((r) => {
    const how = kvGet<HowEnded>(endKey(r.id))
    if (how === 'stopped') return [`(they stopped the work on “${titleOf(r)}”: they may not want it any more, and some of it may be done)`]
    // igor was killed in the middle of it
    if (how === 'failed' || (how === 'begun' && !isAtIt)) return [`(the work on “${titleOf(r)}” broke off: it may not be done)`]
    return []
  })
}

// ── the list ────────────────────────────────────────────────────────────────

/** the start of what asks the call's assistant for it, once nobody is there any more */
const SUM_UP = '[igor · the call is over, and nobody hears you any more. Two things, in this order]'
export const sumUp = (heard: string | null) =>
  [
    ...(heard === null ? [] : [heard]),
    SUM_UP,
    `1. Hand over any work they asked for that is still waiting. The main chat decides whether to follow up on anything they missed. Don’t send it again here. Small talk, a goodbye and what they heard need nothing.`,
    `2. Then write the list of what happened in this call. Your chat and your later calls read it, and they see it in the chat, too. One line for each thing, beginning with "- ", at most 100 characters and seldom more than six lines: what they had you do (the titles you handed over are only a start), what they decided, said yes or no to, or told you that you'll need, and what is still open. With the names, amounts, dates and conditions. When they changed their mind, only what holds now. Include what you told them if it matters, whether they heard it or not. Leave out who heard what. You both read these lines, so without "they" or "you": "Blue tent, not the green one". Nothing about how the call went, no small talk, and nothing you aren't sure of. If there is nothing like that, end with no text.`,
  ].join('\n')
export const isSumUp = (m: Pick<Message, 'context' | 'source'>) => m.source === 'system' && !!m.context?.includes(SUM_UP)

const entryId = (callThreadId: string) =>
  (
    getDb()
      .prepare(
        `SELECT m.id FROM thread t JOIN message m ON m.thread_id = t.parent_thread_id, json_each(m.parts) p
          WHERE t.id = ? AND m.role = 'system' AND m.created_at >= t.created_at AND p.value ->> '$.type' = 'call' AND p.value ->> '$.threadId' = t.id LIMIT 1`,
      )
      .get(callThreadId) as { id: string } | undefined
  )?.id

const entryOf = (s: Threads, callThreadId: string) => {
  const id = entryId(callThreadId)
  const m = id ? s.threads.findMessage(id) : null
  const part = m?.parts.find((p): p is CallPart => p.type === 'call')
  return m && part ? { m, part } : null
}

export function listIn(text: string): string[] {
  const lines = text.split('\n').map((l) =>
    l
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
      .trim()
      .replace(/^not heard yet:\s*/i, ''),
  )
  return [...new Set(lines.filter((l) => l && !/^\W*(?:none|nothing(?: to (?:note|add|list))?)\W*$/i.test(l)).map((l) => clip(l, LINE)))].slice(0, LINES)
}

/** The list is there, or what was handed over changed. `text`: what the assistant wrote; without any, the titles are the list */
export function noteCall(s: Threads, callThreadId: string, text?: string) {
  const entry = entryOf(s, callThreadId)
  if (!entry || (text === undefined && entry.part.noted)) return
  const lines = listIn(text ?? '')
  const did = lines.length ? lines : handedIn(callThreadId)
  if (text === undefined && did.join('\n') === entry.part.did.join('\n')) return
  s.threads.setParts(
    entry.m.id,
    entry.m.parts.map((p): MessagePart => (p === entry.part ? { ...entry.part, did, ...(text !== undefined && { noted: true as const }) } : p)),
  )
}

/** A call, for whoever wasn't on it. Empty: there was nothing in it that matters now. */
export function recordOf(s: Threads, callThreadId: string): string {
  const entry = entryOf(s, callThreadId)
  const call = s.threads.get(callThreadId)
  const at = entry?.m.createdAt ?? call?.createdAt
  const head = `your voice call with them${at ? `, ${when(at)}` : ''}${entry ? `, ${callLength(entry.part.ms)}` : ''}`
  const state = unfinished(callThreadId)
  if (entry?.part.noted) return entry.part.did.length || state.length ? [`[${head}]`, ...entry.part.did.map((d) => `- ${oneSaid(d)}`), ...state].join('\n') : ''
  // it's being written, or igor was killed before it was
  const said = s.threads.messages(callThreadId, { limit: 60 }).messages.flatMap((m) => {
    const text = m.role === 'system' ? '' : m.parts.flatMap((p) => (p.type === 'text' && !p.private ? [p.text] : [])).join(' ')
    return text.trim() ? [`(${clock(m.createdAt)}) ${m.role === 'user' ? 'Them' : 'You'}: ${oneSaid(clip(text, TAIL / 2))}`] : []
  })
  const did = handed(callThreadId).flatMap((r) => (r.context ? [`- handed over: ${oneSaid(clip(r.context.replace('\n', ': '), LINE))}`] : []))
  return said.length || did.length ? [`[${head}. There is no list of it yet, so this is the end of what was said]`, ...did, ...lastOf(said, TAIL), ...state].join('\n') : ''
}

/** … those of a main chat that ended after a time, or began after it, oldest first */
export function callsOf(mainThreadId: string, after: string): { id: string; entered: string | null }[] {
  return getDb()
    .prepare(
      `SELECT t.id, (SELECT m.created_at FROM message m, json_each(m.parts) p WHERE m.thread_id = t.parent_thread_id AND m.role = 'system' AND m.created_at >= t.created_at
                AND p.value ->> '$.type' = 'call' AND p.value ->> '$.threadId' = t.id LIMIT 1) AS entered
        FROM thread t WHERE t.kind = 'call' AND t.parent_thread_id = ? AND (entered > ? OR t.created_at > ?) ORDER BY t.created_at, t.rowid`,
    )
    .all(mainThreadId, after, after) as { id: string; entered: string | null }[]
}
