// Thread storage: threads, messages (+ full-text index), and the per-thread AG-UI event log.
import { nanoid } from 'nanoid'
import { asPieces } from '@shared/pieces'
import type { BrainId, Message, MessagePart, SearchHit, TaskOrigin, TaskRun, Thread, ThreadEvent } from '@shared/types'
import { SEARCH_PAGE, type TurnOutcome } from '@shared/api'
import { IgorEvent } from '@shared/types'
import { reactionsOf, toggled, withReactions } from '@shared/reactions'
import type { AguiEvent } from '../brains/types'
import { ReactionError, type Services, type ThreadsService } from '../services'
import { bus } from '../bus'
import { getDb, now, tx } from '../db'
import { logger } from '../log'
import { excerpt, isCardOf, IS_VISIBLE, oneLine, REF, searchQuery, searchText, searchWords } from './visible'

const log = logger('threads')

/** Events older than this are pruned (messages stay). */
const EVENT_TTL_MS = 2 * 24 * 60 * 60 * 1000
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000
/** Longest string kept inside a stored event (tool results can be huge). */
const MAX_EVENT_STRING = 20_000
/** messages on each side of the one a page is asked for */
const AROUND = 30
/** nobody counts further than this ("99+") */
const MANY = 100
const MAX_REACTIONS = 12
/** the newest runs of one schedule or watch */
const RUNS_OF_ONE = 20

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
  read_at: string | null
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
  /** the thread its run is in */
  run_thread: string | null
  created_at: string
}

const MESSAGE = 'SELECT m.*, r.thread_id AS run_thread FROM message m LEFT JOIN run r ON r.id = m.run_id'

interface EventRow {
  seq: number
  run_id: string | null
  type: string
  data: string
}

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
  taskId: r.run_thread === r.thread_id ? null : r.run_thread,
  fromAgent: r.from_agent,
  context: r.context,
  createdAt: r.created_at,
})

/** Plain text of a message's text parts (what the FTS index holds). */
export function messageText(parts: MessagePart[]): string {
  return parts
    .flatMap((p) => (p.type === 'text' ? [p.text] : p.type === 'file' ? [p.name] : []))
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
const FULL_MESSAGE_EVENTS = new Set<string>([IgorEvent.message, IgorEvent.sent, IgorEvent.userMessage])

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

export function createThreads(s: Services): ThreadsService & { pruneEvents(): number; dispose(): void } {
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

  /** igor says something went wrong; NEWS: not in a turn the owner started, so it's the first they hear of it */
  const PROBLEM = `(m.role = 'system' AND m.parts LIKE '%"problem":true%')`
  const NEWS = `(${PROBLEM} AND NOT EXISTS (SELECT 1 FROM run r WHERE r.id = m.run_id AND r.thread_id = m.thread_id AND r.trigger IN ('web', 'matrix', 'takeover')))`

  /** how much there is in the chat that the owner hasn't seen */
  const unread = (threadId: string, readAt: string | null): number =>
    (
      db()
        .prepare(
          `SELECT COUNT(*) AS n FROM (SELECT 1 FROM message m WHERE m.thread_id = ?1 AND m.created_at > ?2 AND (m.role = 'assistant' OR ${NEWS}) AND ${IS_VISIBLE} AND NOT ${isCardOf('?2')} LIMIT ${MANY})`,
        )
        .get(threadId, readAt ?? '') as { n: number }
    ).n

  const working = (agentId: string): number => (db().prepare("SELECT COUNT(*) AS n FROM thread WHERE agent_id = ? AND kind = 'task' AND status = 'running'").get(agentId) as { n: number }).n

  /** the last thing the owner or the assistant said, or what went wrong since */
  function last(threadId: string): Thread['last'] {
    const row = db()
      .prepare(
        `SELECT m.role, m.parts, m.created_at FROM message m
          WHERE m.thread_id = ? AND (m.role = 'assistant' OR ${PROBLEM} OR (m.role = 'user' AND m.source IN ('web', 'matrix'))) AND ${IS_VISIBLE} AND NOT ${isCardOf()}
          ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`,
      )
      .get(threadId) as Pick<MessageRow, 'role' | 'parts' | 'created_at'> | undefined
    return row ? { text: oneLine(parseParts(row.parts)), at: row.created_at, role: row.role === 'user' ? 'user' : 'assistant' } : null
  }

  function lastRun(threadId: string): TaskRun | null {
    const waiting = s.conversation?.waiting(threadId)
    if (waiting) return { status: 'waiting', waitingFor: waiting.for, error: null, sentToUser: false, acted: false, startedAt: null, endedAt: null }
    const r = db()
      .prepare(
        `SELECT status, error, sent_to_user AS sent, acted, started_at AS startedAt, ended_at AS endedAt FROM run
          WHERE thread_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      )
      .get(threadId) as { status: 'running' | 'done' | 'error' | 'interrupted'; error: string | null; sent: number; acted: number; startedAt: string; endedAt: string | null } | undefined
    if (!r) return null
    const { status, startedAt, endedAt } = r
    return { status: status === 'interrupted' ? 'stopped' : status, waitingFor: null, error: status === 'error' ? r.error : null, sentToUser: !!r.sent, acted: !!r.acted, startedAt, endedAt }
  }

  const toThread = (r: ThreadRow): Thread => ({
    id: r.id,
    agentId: r.agent_id,
    kind: r.kind as Thread['kind'],
    title: r.title,
    parentThreadId: r.parent_thread_id,
    status: r.status as Thread['status'],
    ...(r.kind === 'main'
      ? { unread: unread(r.id, r.read_at), working: working(r.agent_id), quiet: !!s.conversation?.isQuiet(r.id), last: last(r.id), lastRun: null }
      : { unread: 0, working: 0, quiet: false, last: null, lastRun: lastRun(r.id) }),
    from: r.source ? { kind: r.source as TaskOrigin, id: r.source_id } : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  })

  const newestMessage = (threadId: string) => (db().prepare('SELECT MAX(created_at) AS m FROM message WHERE thread_id = ?').get(threadId) as { m: string | null }).m

  return {
    get(id) {
      const row = db().prepare('SELECT * FROM thread WHERE id = ?').get(id) as ThreadRow | undefined
      return row ? toThread(row) : null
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

    createCall(agentId, mainThreadId) {
      const id = nanoid(16)
      const ts = now()
      db()
        .prepare(`INSERT INTO thread (id, agent_id, kind, title, parent_thread_id, status, created_at, updated_at) VALUES (?, ?, 'call', 'Voice chat', ?, 'idle', ?, ?)`)
        .run(id, agentId, mainThreadId, ts, ts)
      return this.get(id)!
    },

    dropCall(id) {
      tx(() => {
        for (const table of ['event', 'run', 'message_fts']) db().prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(id)
        db().prepare("DELETE FROM thread WHERE id = ? AND kind = 'call'").run(id)
      })
      seqs.delete(id)
    },

    callsWithoutEntry() {
      const rows = db()
        .prepare(
          `SELECT t.* FROM thread t WHERE t.kind = 'call' AND NOT EXISTS (
             SELECT 1 FROM message m, json_each(m.parts) p WHERE m.thread_id = t.parent_thread_id AND m.role = 'system' AND m.created_at >= t.created_at
                AND p.value ->> '$.type' = 'call' AND p.value ->> '$.threadId' = t.id)
            ORDER BY t.created_at`,
        )
        .all() as unknown as ThreadRow[]
      return rows.map(toThread)
    },

    setParts(id, parts) {
      db().prepare('UPDATE message SET parts = ? WHERE id = ?').run(JSON.stringify(parts), id)
      const message = this.findMessage(id)!
      this.appendEvent(message.threadId, null, { type: 'CUSTOM', name: IgorEvent.message, value: message })
      return message
    },

    listTasks(agentId, of) {
      const list = (where: string, ...args: (string | number)[]) =>
        (
          db()
            .prepare(`SELECT *${where}`)
            .all(...args) as unknown as ThreadRow[]
        ).map(toThread)
      if (of) return list(` FROM thread WHERE agent_id = ? AND source_id = ? AND kind = 'task' ORDER BY created_at DESC, rowid DESC LIMIT ?`, agentId, of, RUNS_OF_ONE)
      return [
        ...list(` FROM thread WHERE agent_id = ? AND kind = 'task' AND source_id IS NULL ORDER BY updated_at DESC LIMIT 50`, agentId),
        // with MAX, SQLite takes the other columns from the newest row
        ...list(`, MAX(created_at) FROM thread WHERE agent_id = ? AND kind = 'task' AND source_id IS NOT NULL GROUP BY source_id ORDER BY updated_at DESC LIMIT 50`, agentId),
      ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },

    setStatus(id, status) {
      db().prepare('UPDATE thread SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id)
      changed(id)
    },

    messages(threadId, opts = {}) {
      /** one more than asked for, so it shows whether there are others */
      const page = (than: '<' | '>', at: { created_at: string; rowid: number }, limit: number) => {
        const order = than === '<' ? 'DESC' : 'ASC'
        const rows = db()
          .prepare(`${MESSAGE} WHERE m.thread_id = ? AND (m.created_at, m.rowid) ${than} (?, ?) ORDER BY m.created_at ${order}, m.rowid ${order} LIMIT ?`)
          .all(threadId, at.created_at, at.rowid, limit + 1) as unknown as MessageRow[]
        const messages = rows.slice(0, limit).map(rowToMessage)
        return { messages: than === '<' ? messages.reverse() : messages, others: rows.length > limit }
      }
      const limit = Math.max(1, Math.min(200, opts.limit ?? 50))
      if (opts.around) {
        const at = db().prepare('SELECT rowid, created_at FROM message WHERE id = ? AND thread_id = ?').get(opts.around, threadId) as { rowid: number; created_at: string } | undefined
        if (!at) return { messages: [], hasMore: false, hasNewer: false }
        const older = page('<', at, AROUND)
        // from just before it, so it's the first of these
        const newer = page('>', { ...at, rowid: at.rowid - 1 }, AROUND + 1)
        return { messages: [...older.messages, ...newer.messages], hasMore: older.others, hasNewer: newer.others }
      }
      if (opts.after) {
        const { messages, others } = page('>', { created_at: opts.after, rowid: Number.MAX_SAFE_INTEGER }, limit)
        const older = db().prepare('SELECT 1 FROM message WHERE thread_id = ? AND created_at <= ? LIMIT 1').get(threadId, opts.after)
        return { messages, hasMore: !!older, hasNewer: others }
      }
      const { messages, others } = page('<', { created_at: opts.before ?? '9999', rowid: 0 }, limit)
      return { messages, hasMore: others, hasNewer: false }
    },

    outcomes(threadId, { from, to, runIds }) {
      const rows = db()
        .prepare(
          `SELECT id, status, error, ended_at AS at FROM run WHERE thread_id = ? AND status IN ('error', 'interrupted')
              AND (ended_at BETWEEN ? AND ? OR id IN (SELECT value FROM json_each(?)))`,
        )
        .all(threadId, from, to, JSON.stringify(runIds)) as unknown as (TurnOutcome & { id: string })[]
      return Object.fromEntries(rows.map(({ id, ...outcome }) => [id, outcome]))
    },

    addMessage(m) {
      const id = m.id ?? nanoid(16)
      // each one later than the one before it: pages, what was read and the order all go by it
      const before = newestMessage(m.threadId)
      const time = now()
      const createdAt = before && before >= time ? new Date(Date.parse(before) + 1).toISOString() : time
      // what an assistant says is as many messages as its paragraphs, as it was shown while it went
      const said = m.role === 'assistant' ? asPieces(m.parts) : m.parts
      const parts = JSON.stringify(said)
      const text = [m.context, messageText(said)].filter(Boolean).join('\n')
      tx(() => {
        const d = db()
        d.prepare(
          `INSERT INTO message (id, thread_id, role, parts, source, run_id, external_id, context, from_agent, waits, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, m.threadId, m.role, parts, m.source, m.runId, m.externalId ?? null, m.context ?? null, m.fromAgent ?? null, Number(!!m.waits), createdAt)
        if (text) d.prepare('INSERT INTO message_fts (text, message_id, thread_id) VALUES (?, ?, ?)').run(text, id, m.threadId)
        d.prepare('UPDATE thread SET updated_at = ? WHERE id = ?').run(createdAt, m.threadId)
      })
      return this.findMessage(id)!
    },

    findMessage(id) {
      const row = db().prepare(`${MESSAGE} WHERE m.id = ?`).get(id) as MessageRow | undefined
      return row ? rowToMessage(row) : null
    },

    findByExternalId(externalId) {
      if (!externalId) return null
      const row = db().prepare(`${MESSAGE} WHERE m.external_id = ? LIMIT 1`).get(externalId) as MessageRow | undefined
      return row ? rowToMessage(row) : null
    },

    findByRef(threadId, ref) {
      const start = ref.trim().replace(/^#/, '')
      if (start.length < REF) return null
      const row = db()
        .prepare(
          `${MESSAGE} WHERE m.thread_id = ? AND substr(m.id, 1, ?) = ? AND (m.role = 'assistant' OR (m.role = 'user' AND m.source IN ('web', 'matrix')))
            ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`,
        )
        .get(threadId, start.length, start) as MessageRow | undefined
      return row ? rowToMessage(row) : null
    },

    latestOfOwner(threadId) {
      const row = db().prepare(`${MESSAGE} WHERE m.thread_id = ? AND m.role = 'user' AND m.source IN ('web', 'matrix') ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`).get(threadId) as
        | MessageRow
        | undefined
      return row ? rowToMessage(row) : null
    },

    react(message, emoji, on, part) {
      const before = reactionsOf(message.parts)
      const reactions = toggled(before, emoji, part, on)
      if (reactions === before) return message
      if (reactions.length > MAX_REACTIONS) throw new ReactionError('That’s enough reactions.')
      const { parts } = withReactions(message, reactions)
      db().prepare('UPDATE message SET parts = ? WHERE id = ?').run(JSON.stringify(parts), message.id)
      this.appendEvent(message.threadId, null, { type: 'CUSTOM', name: IgorEvent.reaction, value: { messageId: message.id, reactions } })
      return { ...message, parts }
    },

    sent(threadId) {
      const rows = db().prepare(`${MESSAGE} WHERE r.thread_id = ? AND m.thread_id <> r.thread_id AND m.role = 'assistant' ORDER BY m.created_at`).all(threadId) as unknown as MessageRow[]
      return rows.map(rowToMessage)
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

    readAt: (id) => (db().prepare('SELECT read_at AS at FROM thread WHERE id = ?').get(id) as { at: string | null } | undefined)?.at ?? null,

    markRead(id, at) {
      const thread = db().prepare("SELECT read_at FROM thread WHERE id = ? AND kind = 'main'").get(id) as { read_at: string | null } | undefined
      const newest = newestMessage(id)
      if (!thread || !newest) return
      // a clock that's ahead must not mark what is still to come
      const upTo = [new Date(at).toISOString(), newest].sort()[0]
      if (thread.read_at && thread.read_at >= upTo) return
      db().prepare('UPDATE thread SET read_at = ? WHERE id = ?').run(upTo, id)
      changed(id)
    },

    search(query, after) {
      const words = searchWords(query)
      if (!words.length) return []
      const rows = db()
        .prepare(
          `SELECT m.id, m.thread_id, m.role, m.parts, m.created_at, t.agent_id FROM message_fts f
             JOIN message m ON m.id = f.message_id
             JOIN thread t ON t.id = m.thread_id AND t.kind = 'main'
            WHERE message_fts MATCH ? AND m.role IN ('user', 'assistant')
            ORDER BY f.rowid DESC`, // as they came in, so it needn't look at more than it takes
        )
        .iterate(searchQuery(words)) as unknown as Iterable<Pick<MessageRow, 'id' | 'thread_id' | 'role' | 'parts' | 'created_at'> & { agent_id: string }>
      const hits: SearchHit[] = []
      let isMore = !after
      for (const r of rows) {
        if (!isMore) {
          isMore = r.id === after
          continue
        }
        // the index has what only the model reads, too
        const found = excerpt(searchText(parseParts(r.parts)), words)
        if (found) hits.push({ threadId: r.thread_id, agentId: r.agent_id, messageId: r.id, role: r.role as SearchHit['role'], at: r.created_at, excerpt: found })
        if (hits.length === SEARCH_PAGE) break
      }
      return hits
    },

    recall(agentId, query, limit = 10) {
      const all = ftsQuery(query)
      if (!all) return []
      const any = all.replaceAll('" "', '" OR "')
      const n = Math.max(1, Math.min(50, limit))
      try {
        // a schedule's own task and igor's notices come again and again: what was said is the rest
        const find = db().prepare(
          `SELECT f.thread_id AS threadId, f.message_id AS messageId,
                  snippet(message_fts, 0, '[', ']', '…', 16) AS snippet, m.created_at AS createdAt,
                  (m.role = 'assistant' AND NOT ${IS_VISIBLE}) AS isNote
             FROM message_fts f
             JOIN thread t ON t.id = f.thread_id
             JOIN message m ON m.id = f.message_id
            WHERE message_fts MATCH ? AND t.agent_id = ? AND NOT ${PROBLEM} AND NOT (m.role = 'user' AND m.source = 'schedule')
            ORDER BY rank LIMIT ?`,
        )
        // every word, else any of them
        const rows = find.all(all, agentId, n)
        const found = (rows.length || any === all ? rows : find.all(any, agentId, n)) as unknown as { threadId: string; messageId: string; snippet: string; createdAt: string; isNote: number }[]
        return found.map((r) => ({ ...r, isNote: !!r.isNote }))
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
