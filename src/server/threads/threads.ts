// Thread storage: threads, messages (+ full-text index), and the per-thread AG-UI event log.
import { nanoid } from 'nanoid'
import type { BrainId, Message, MessagePart, TaskOrigin, Thread, ThreadEvent } from '@shared/types'
import { IgorEvent } from '@shared/types'
import type { AguiEvent } from '../brains/types'
import type { Services, ThreadsService } from '../services'
import { bus } from '../bus'
import { getDb, now } from '../db'
import { logger } from '../log'

const log = logger('threads')

/** Events older than this are pruned (messages stay). */
const EVENT_TTL_MS = 2 * 24 * 60 * 60 * 1000
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000
/** Longest string kept inside a stored event (tool results can be huge). */
const MAX_EVENT_STRING = 20_000

interface ThreadRow {
  id: string
  agent_id: string
  kind: string
  title: string
  parent_thread_id: string | null
  brain_session_id: string | null
  brain: string | null
  status: string
  source: string | null
  source_id: string | null
  created_at: string
  updated_at: string
}

interface MessageRow {
  id: string
  thread_id: string
  role: string
  parts: string
  source: string
  run_id: string | null
  external_id: string | null
  context: string | null
  from_agent: string | null
  created_at: string
}

interface EventRow {
  seq: number
  run_id: string | null
  type: string
  data: string
}

export const rowToThread = (r: ThreadRow): Thread => ({
  id: r.id,
  agentId: r.agent_id,
  kind: r.kind as Thread['kind'],
  title: r.title,
  parentThreadId: r.parent_thread_id,
  status: r.status as Thread['status'],
  unread: 0,
  last: null,
  from: r.source ? { kind: r.source as TaskOrigin, id: r.source_id } : null,
  lastRun: null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

function parseParts(json: string): MessagePart[] {
  try {
    const v = JSON.parse(json)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

const rowToMessage = (r: MessageRow): Message => ({
  id: r.id,
  threadId: r.thread_id,
  role: r.role as Message['role'],
  parts: parseParts(r.parts),
  source: r.source as Message['source'],
  runId: r.run_id,
  taskId: null,
  fromAgent: r.from_agent,
  context: r.context,
  createdAt: r.created_at,
})

/** Plain text of a message's text parts (what the FTS index holds). */
export function messageText(parts: MessagePart[]): string {
  return parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
    .trim()
}

/** Streamed events whose `delta` is all the log needs: the running total next to it is dropped. */
const DELTA_ONLY: Record<string, string> = {
  TEXT_MESSAGE_CONTENT: 'content',
  TEXT_MESSAGE_CHUNK: 'content',
  TOOL_CALL_ARGS: 'args',
}

/** CUSTOM events that carry a whole stored Message: the web treats them as the message itself. */
const FULL_MESSAGE_EVENTS = new Set<string>([IgorEvent.message, IgorEvent.userMessage])

/**
 * Strip what the log doesn't need (raw provider payloads, inline image data, running totals next to
 * a delta) and cap long strings. Messages carried by igor.message / igor.user_message keep their full
 * text: they are copies of rows already in the message table, and a cut copy would show live.
 */
export function compactEvent(ev: AguiEvent): Record<string, unknown> {
  const type = String(ev.type)
  const accumulated = typeof ev.delta === 'string' ? DELTA_ONLY[type] : undefined
  const cap = type === 'CUSTOM' && FULL_MESSAGE_EVENTS.has(String(ev.name)) ? Infinity : MAX_EVENT_STRING
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(ev)) {
    if (k === 'rawEvent' || k === accumulated || v === undefined) continue
    out[k] = compactValue(v, 0, cap)
  }
  return out
}

function compactValue(v: unknown, depth: number, cap: number): unknown {
  if (typeof v === 'string') return v.length > cap ? v.slice(0, cap) + '… (truncated)' : v
  if (!v || typeof v !== 'object' || depth > 8) return v
  if (Array.isArray(v)) return v.map((x) => compactValue(x, depth + 1, cap))
  const o = v as Record<string, unknown>
  // image content parts: keep the shape, drop the bytes
  if ((o.type === 'image' || o.type === 'image_url') && typeof o.data === 'string') return { ...o, data: '(image omitted)' }
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(o)) out[k] = compactValue(x, depth + 1, cap)
  return out
}

/**
 * Seq of the first event of the thread's run in progress (its igor.run "running" event), or null
 * when no run is in progress or it hasn't logged anything yet. A client loading mid-run streams
 * from just before it, so it replays the whole live turn.
 */
export function runStartSeq(threadId: string): number | null {
  const row = getDb()
    .prepare(
      `SELECT MIN(e.seq) AS m FROM event e
        WHERE e.thread_id = ?
          AND e.run_id = (SELECT r.id FROM run r WHERE r.thread_id = ? AND r.status = 'running' ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1)`,
    )
    .get(threadId, threadId) as { m: number | null } | undefined
  return row?.m ?? null
}

/** FTS5 query from free text: every word quoted, so punctuation never breaks the syntax. */
export function ftsQuery(q: string): string | null {
  const words = q
    .split(/\s+/)
    .map((w) => w.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 12)
  if (!words.length) return null
  return words.map((w) => `"${w}"`).join(' ')
}

export function createThreads(_s: Services): ThreadsService & { pruneEvents(): number; dispose(): void } {
  const db = () => getDb()
  /** last seq per thread; seeded lazily from the db and cleared on prune (the db keeps the max row) */
  const seqs = new Map<string, number>()

  function lastSeq(threadId: string): number {
    const cached = seqs.get(threadId)
    if (cached !== undefined) return cached
    const row = db().prepare('SELECT MAX(seq) AS m FROM event WHERE thread_id = ?').get(threadId) as { m: number | null }
    const seq = row.m ?? 0
    seqs.set(threadId, seq)
    return seq
  }

  function pruneEvents(): number {
    const cutoff = new Date(Date.now() - EVENT_TTL_MS).toISOString()
    // keep each thread's newest event so seq numbers keep increasing after a restart
    const r = db()
      .prepare(
        `DELETE FROM event WHERE created_at < ?
           AND seq < (SELECT MAX(e2.seq) FROM event e2 WHERE e2.thread_id = event.thread_id)`,
      )
      .run(cutoff)
    seqs.clear()
    const n = Number(r.changes)
    if (n) log.info(`pruned ${n} old events`)
    return n
  }

  let pruneTimer: NodeJS.Timeout | null = null
  try {
    pruneEvents()
  } catch (e) {
    log.warn('event prune failed', e)
  }
  pruneTimer = setInterval(() => {
    try {
      pruneEvents()
    } catch (e) {
      log.warn('event prune failed', e)
    }
  }, PRUNE_EVERY_MS)
  pruneTimer.unref()

  function changed(threadId: string) {
    const t = db().prepare('SELECT agent_id FROM thread WHERE id = ?').get(threadId) as { agent_id: string } | undefined
    if (t) bus.publish({ type: 'thread.changed', threadId, agentId: t.agent_id })
  }

  return {
    get(id) {
      const row = db().prepare('SELECT * FROM thread WHERE id = ?').get(id) as ThreadRow | undefined
      return row ? rowToThread(row) : null
    },

    getSession(id) {
      const row = db().prepare('SELECT brain, brain_session_id FROM thread WHERE id = ?').get(id) as { brain: string | null; brain_session_id: string | null } | undefined
      return { brain: (row?.brain as BrainId | null) ?? null, sessionId: row?.brain_session_id ?? null }
    },

    setSession(id, brain, sessionId) {
      db().prepare('UPDATE thread SET brain = ?, brain_session_id = ? WHERE id = ?').run(brain, sessionId, id)
    },

    createTask(agentId, title, parentThreadId, from = null) {
      const id = nanoid(16)
      const ts = now()
      const cleanTitle = title.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Background task'
      db()
        .prepare(
          `INSERT INTO thread (id, agent_id, kind, title, parent_thread_id, status, source, source_id, created_at, updated_at)
           VALUES (?, ?, 'task', ?, ?, 'idle', ?, ?, ?, ?)`,
        )
        .run(id, agentId, cleanTitle, parentThreadId, from?.kind ?? null, from?.id ?? null, ts, ts)
      bus.publish({ type: 'thread.changed', threadId: id, agentId })
      return this.get(id)!
    },

    listTasks(agentId, limit = 50) {
      const rows = db()
        .prepare(`SELECT * FROM thread WHERE agent_id = ? AND kind = 'task' ORDER BY updated_at DESC LIMIT ?`)
        .all(agentId, Math.max(1, Math.min(500, limit))) as unknown as ThreadRow[]
      return rows.map(rowToThread)
    },

    setStatus(id, status) {
      db().prepare('UPDATE thread SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id)
      changed(id)
    },

    messages(threadId, opts = {}) {
      const limit = Math.max(1, Math.min(200, opts.limit ?? 50))
      const rows = (opts.before
        ? db()
            .prepare(`SELECT * FROM message WHERE thread_id = ? AND created_at < ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
            .all(threadId, opts.before, limit + 1)
        : db()
            .prepare(`SELECT * FROM message WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
            .all(threadId, limit + 1)) as unknown as MessageRow[]
      const hasMore = rows.length > limit
      return { messages: rows.slice(0, limit).reverse().map(rowToMessage), hasMore }
    },

    addMessage(m) {
      const id = m.id ?? nanoid(16)
      const createdAt = now()
      const parts = JSON.stringify(m.parts)
      const text = [m.context, messageText(m.parts)].filter(Boolean).join('\n')
      const d = db()
      d.exec('BEGIN')
      try {
        d.prepare(
          `INSERT INTO message (id, thread_id, role, parts, source, run_id, external_id, context, from_agent, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, m.threadId, m.role, parts, m.source, m.runId, m.externalId ?? null, m.context ?? null, m.fromAgent ?? null, createdAt)
        if (text) d.prepare('INSERT INTO message_fts (text, message_id, thread_id) VALUES (?, ?, ?)').run(text, id, m.threadId)
        d.prepare('UPDATE thread SET updated_at = ? WHERE id = ?').run(createdAt, m.threadId)
        d.exec('COMMIT')
      } catch (e) {
        d.exec('ROLLBACK')
        throw e
      }
      return { id, threadId: m.threadId, role: m.role, parts: m.parts, source: m.source, runId: m.runId, taskId: null, fromAgent: m.fromAgent ?? null, context: m.context ?? null, createdAt }
    },

    findMessage(id) {
      const row = db().prepare('SELECT * FROM message WHERE id = ?').get(id) as MessageRow | undefined
      return row ? rowToMessage(row) : null
    },

    findByExternalId(externalId) {
      if (!externalId) return null
      const row = db().prepare('SELECT * FROM message WHERE external_id = ? LIMIT 1').get(externalId) as MessageRow | undefined
      return row ? rowToMessage(row) : null
    },

    appendEvent(threadId, runId, ev) {
      const seq = lastSeq(threadId) + 1
      const data = compactEvent(ev)
      db().prepare('INSERT INTO event (thread_id, seq, run_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(threadId, seq, runId, String(ev.type), JSON.stringify(data), now())
      seqs.set(threadId, seq)
      const te: ThreadEvent = { seq, runId, type: String(ev.type), data }
      bus.publishThread(threadId, te)
      return te
    },

    eventsAfter(threadId, seq) {
      const rows = db().prepare('SELECT seq, run_id, type, data FROM event WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT 5000').all(threadId, seq) as unknown as EventRow[]
      return rows.map((r) => ({ seq: r.seq, runId: r.run_id, type: r.type, data: JSON.parse(r.data) }))
    },

    firstSeq: (threadId) => (db().prepare('SELECT MIN(seq) AS m FROM event WHERE thread_id = ?').get(threadId) as { m: number | null }).m,
    lastSeq,

    markRead(id, at) {
      // a clock that's ahead must not mark what is still to come
      const upTo = [new Date(at).toISOString(), now()].sort()[0]
      db().prepare("UPDATE thread SET read_at = ? WHERE id = ? AND kind = 'main' AND (read_at IS NULL OR read_at < ?)").run(upTo, id, upTo)
    },

    search: () => [],

    recall(agentId, query, limit = 10) {
      const q = ftsQuery(query)
      if (!q) return []
      try {
        const rows = db()
          .prepare(
            `SELECT f.thread_id AS threadId, f.message_id AS messageId,
                    snippet(message_fts, 0, '[', ']', '…', 16) AS snippet, m.created_at AS createdAt
               FROM message_fts f
               JOIN thread t ON t.id = f.thread_id
               JOIN message m ON m.id = f.message_id
              WHERE message_fts MATCH ? AND t.agent_id = ?
              ORDER BY rank LIMIT ?`,
          )
          .all(q, agentId, Math.max(1, Math.min(50, limit))) as unknown as {
          threadId: string
          messageId: string
          snippet: string
          createdAt: string
        }[]
        return rows.map((r) => ({ ...r }))
      } catch (e) {
        log.warn('recall failed', e)
        return []
      }
    },

    pruneEvents,

    dispose() {
      if (pruneTimer) clearInterval(pruneTimer)
      pruneTimer = null
    },
  }
}
