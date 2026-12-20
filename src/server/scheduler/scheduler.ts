// Schedules (one-off + recurring), watches (wait for a mail/chat event) and todos, plus the agent
// tools for them. A 15 s tick fires due schedules and expires watches; watches listen to connector
// events and only start a model run when one matches.
import { randomBytes } from 'node:crypto'
import type { Manifest } from '@shared/plugin'
import type { NewTodo, TodoPatch } from '@shared/api'
import { dueState } from '@shared/due'
import type { Agent, Schedule, Todo, Watch } from '@shared/types'
import { bus } from '../bus'
import { getDb, kvGet, kvSet, now } from '../db'
import { logger } from '../log'
import type { ConnectorEvent, SchedulerService, Services } from '../services'
import { errorResult, text, type ToolDef, type ToolResult } from '../tools/types'
import { keysHelp, matches, validateMatch } from './match'
import { quoted } from '../threads/quoted'
import { because } from '../threads/problem'
import { describeWhen } from '@shared/rhythm'
import { cleanDue, formatLocal, nextCronRun, parseWhen } from './time'
import { ownerName, ownerTimezone } from '../owner'

const log = logger('scheduler')
const TICK_MS = 15_000
const MAX_SCHEDULES = 100
const MAX_WATCHES = 50
const MAX_REPEATING = 20
const DEFAULT_WATCH_HOURS = 24
const MAX_WATCH_HOURS = 30 * 24
/** gather a burst of matching events (several messages in a row) before waking the agent */
const BATCH_QUIET_MS = 15_000
const BATCH_MAX_MS = 45_000
const MAX_BATCH_EVENTS = 20
/** a watch that repeats: news this soon after it fired waits, so a busy chat is one run and not twenty */
const REST_MS = 5 * 60_000
/**
 * kv key holding a watch's matched-but-not-yet-fired events. The connectors move their
 * checkpoints past an event as soon as it is emitted, so a batch only in memory would be lost
 * by a restart in the batching window; start() picks these up again.
 */
const BATCH_KEY = 'watch.batch.'
/** the clock went back by more than its own corrections */
const CLOCK_BACK_MS = 60_000
type StoredBatch = { events: ConnectorEvent[]; first: number }

const tz = () => ownerTimezone()
const owner = () => ownerName()

export function newId(prefix: string) {
  return `${prefix}-${randomBytes(4).toString('hex').slice(0, 6)}`
}

// ── rows ↔ domain ──────────────────────────────────────────────────────────────────────────────
type Row = Record<string, any>
const toSchedule = (r: Row): Schedule => ({
  id: r.id,
  agentId: r.agent_id,
  title: r.title || short(r.task),
  task: r.task,
  when: r.when,
  recurring: r.recurring === 1,
  rhythm: r.recurring === 1 ? describeWhen(r.when) : '',
  paused: r.paused === 1,
  nextRunAt: r.next_run_at,
  lastRunAt: r.last_run_at,
  enabled: r.enabled === 1,
  createdAt: r.created_at,
})
const toWatch = (r: Row): Watch => ({
  id: r.id,
  agentId: r.agent_id,
  source: r.source,
  description: r.description,
  match: JSON.parse(r.match),
  task: r.task,
  onTimeout: r.on_timeout,
  expiresAt: r.expires_at,
  repeat: r.repeat === 1,
  lastFiredAt: r.last_fired_at,
  status: r.status,
  createdAt: r.created_at,
})
const toTodo = (r: Row): Todo => ({ id: r.id, agentId: r.agent_id, text: r.text, due: r.due, done: r.done === 1, createdAt: r.created_at, doneAt: r.done_at })

/** Live schedules, watches and todos, shared by the tools and the HTTP API. */
export const schedulerStore = {
  getSchedule(id: string): Schedule | null {
    const r = getDb().prepare('SELECT * FROM schedule WHERE id = ?').get(id) as Row | undefined
    return r ? toSchedule(r) : null
  },
  listSchedules(agentId: string): Schedule[] {
    return (getDb().prepare('SELECT * FROM schedule WHERE agent_id = ? AND enabled = 1 ORDER BY next_run_at IS NULL, next_run_at').all(agentId) as Row[]).map(toSchedule)
  },
  cancelSchedule(id: string): boolean {
    return Number(getDb().prepare('UPDATE schedule SET enabled = 0, next_run_at = NULL WHERE id = ? AND enabled = 1').run(id).changes) > 0
  },
  /** Off: paused. On: goes on at its next time. Both bring back a cancelled one. False: its time is over. */
  setScheduleOn(id: string, on: boolean): boolean {
    const r = schedulerStore.getSchedule(id)
    if (!r) return false
    if (on && r.enabled && !r.paused) return true
    const next = r.recurring ? nextCronRun(r.when, tz(), new Date()) : new Date(r.when)
    const over = !next || next.getTime() <= Date.now()
    // a paused one may outlive its time (it can still be run now), one that ran doesn't come back
    if (over && (on || (!r.enabled && !r.paused))) return false
    getDb()
      .prepare('UPDATE schedule SET enabled = 1, paused = ?, next_run_at = ? WHERE id = ?')
      .run(on ? 0 : 1, on ? next!.toISOString() : null, id)
    return true
  },
  getWatch(id: string): Watch | null {
    const r = getDb().prepare('SELECT * FROM watch WHERE id = ?').get(id) as Row | undefined
    return r ? toWatch(r) : null
  },
  listWatches(agentId: string): Watch[] {
    return (getDb().prepare("SELECT * FROM watch WHERE agent_id = ? AND status = 'active' ORDER BY created_at DESC").all(agentId) as Row[]).map(toWatch)
  },
  /** what is waited for of this connector */
  watchesOn(source: string): Watch[] {
    return (getDb().prepare("SELECT * FROM watch WHERE source = ? AND status = 'active' ORDER BY created_at").all(source) as Row[]).map(toWatch)
  },
  /** somebody waits for something of this connector */
  isWatched(source: string): boolean {
    return getDb().prepare("SELECT 1 FROM watch WHERE source = ? AND status = 'active' LIMIT 1").get(source) !== undefined
  },
  /** what it has matched is dropped when that would have fired (flush), so one that's back by then still has it */
  cancelWatch(id: string): boolean {
    return Number(getDb().prepare("UPDATE watch SET status = 'cancelled' WHERE id = ? AND status = 'active'").run(id).changes) > 0
  },
  /** a cancelled one goes on; false: it fired, or its time is over */
  restoreWatch(id: string): boolean {
    return Number(getDb().prepare("UPDATE watch SET status = 'active' WHERE id = ? AND status = 'cancelled' AND (expires_at IS NULL OR expires_at > ?)").run(id, now()).changes) > 0
  },
  /** open todos by due date, plus (includeDone) the 50 most recently done */
  listTodos(agentId: string, includeDone = false): Todo[] {
    const open = getDb().prepare('SELECT * FROM todo WHERE agent_id = ? AND done = 0 ORDER BY due IS NULL, due, created_at').all(agentId) as Row[]
    const done = includeDone ? (getDb().prepare('SELECT * FROM todo WHERE agent_id = ? AND done = 1 ORDER BY done_at DESC LIMIT 50').all(agentId) as Row[]) : []
    return [...open, ...done].map(toTodo)
  },
  getTodo(id: string): Todo | null {
    const r = getDb().prepare('SELECT * FROM todo WHERE id = ?').get(id) as Row | undefined
    return r ? toTodo(r) : null
  },
  addTodo(agentId: string, { id = newId('t'), text, due }: NewTodo): Todo {
    getDb()
      .prepare('INSERT INTO todo (id, agent_id, text, due, done, created_at, done_at) VALUES (?, ?, ?, ?, 0, ?, NULL)')
      .run(id, agentId, text, due ?? null, now())
    return schedulerStore.getTodo(id)!
  },
  updateTodo(id: string, { text, due, done }: TodoPatch): Todo | null {
    const t = schedulerStore.getTodo(id)
    if (!t) return null
    const isDone = done ?? t.done
    getDb()
      .prepare('UPDATE todo SET text = ?, due = ?, done = ?, done_at = ? WHERE id = ?')
      .run(text ?? t.text, due === undefined ? t.due : due, isDone ? 1 : 0, isDone ? (t.doneAt ?? now()) : null, id)
    return schedulerStore.getTodo(id)
  },
  deleteTodo(id: string) {
    getDb().prepare('DELETE FROM todo WHERE id = ?').run(id)
  },
}

function short(task: string, n = 60) {
  const first = task.split(/(?<=[.!?])\s|\n/)[0].trim()
  return first.length <= n ? first : `${first.slice(0, n - 1)}…`
}

/** Its task, in a thread of its own. `note`: a line for the assistant on why it runs at another time than it says. */
function startSchedule(s: Services, r: Schedule, note?: string): Promise<string> {
  const zone = tz()
  const created = formatLocal(new Date(r.createdAt), zone)
  const header = r.recurring ? `[recurring schedule ${r.id} · set ${created} · runs "${r.when}" (${zone})]` : `[one-off schedule ${r.id} · set ${created} · for ${formatLocal(new Date(r.when), zone)}]`
  const last = r.recurring ? lastRun(r, zone) : null
  // the empty line keeps the header and the task apart
  return s.conversation.startTask(r.agentId, {
    title: r.title,
    context: `${header}${last ? `\nLast run: ${last}` : ''}${note ? `\n(${note})` : ''}\n`,
    task: r.task,
    from: { kind: 'schedule', id: r.id },
  })
}

/** when its last run was and what it came to; the owner's own turns in its thread aren't it */
function lastRun(r: Schedule, zone: string): string | null {
  const run = getDb()
    .prepare("SELECT status, error, sent_to_user AS sent, started_at AS at FROM run WHERE thread_id = ? AND trigger = 'schedule' ORDER BY started_at DESC LIMIT 1")
    .get(lastRunOf(r)) as { status: string; error: string; sent: number; at: string } | undefined
  if (!run) return null
  const how = run.status === 'error' ? because('it didn’t finish', run.error) : run.status !== 'done' ? 'it was stopped.' : run.sent ? `it told ${owner()}.` : 'it sent nothing.'
  return `${formatLocal(new Date(run.at), zone)}, ${how}`
}

/** the thread of the newest run of a schedule or a watch */
function lastRunOf(p: Schedule | Watch): string | null {
  const r = getDb().prepare('SELECT id FROM thread WHERE agent_id = ? AND source_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(p.agentId, p.id) as { id: string } | undefined
  return r?.id ?? null
}

const isGoing = (s: Services, threadId: string) => s.conversation.isRunning(threadId) || !!s.conversation.waiting(threadId)

/** A schedule now, because the owner wants it; its next time stays. Null: its last run still goes. */
export async function runNow(s: Services, r: Schedule): Promise<string | null> {
  const last = lastRunOf(r)
  if (last && isGoing(s, last)) return null
  const threadId = await startSchedule(s, r, `run now: ${owner()} pressed it`)
  getDb().prepare('UPDATE schedule SET last_run_at = ? WHERE id = ?').run(now(), r.id)
  return threadId
}

// ── service ────────────────────────────────────────────────────────────────────────────────────
export function createScheduler(s: Services, opts: { tickMs?: number; batchQuietMs?: number; batchMaxMs?: number; restMs?: number } = {}): SchedulerService & { tick(): Promise<void> } {
  let timer: NodeJS.Timeout | null = null
  let unsubscribe: (() => void) | null = null
  let ticking = false
  let stopped = true
  let lastTick = 0
  const pending = new Map<string, { watch: Watch; events: ConnectorEvent[]; first: number; timer: NodeJS.Timeout }>()
  const quiet = opts.batchQuietMs ?? BATCH_QUIET_MS
  const maxWait = opts.batchMaxMs ?? BATCH_MAX_MS
  const rest = opts.restMs ?? REST_MS

  const changed = (agentId: string) => {
    const a = s.agents?.get(agentId)
    if (a) bus.publish({ type: 'thread.changed', threadId: a.mainThreadId, agentId })
  }

  async function start(what: string, task: Promise<string>) {
    try {
      await task
    } catch (e) {
      log.error(`couldn't start the task of ${what}`, e)
    }
  }

  const saveBatch = (id: string, b: StoredBatch) => {
    try {
      kvSet(BATCH_KEY + id, b)
    } catch (e) {
      log.error(`couldn't save the matched events of watch ${id}`, e)
    }
  }
  const dropBatch = (id: string) => {
    try {
      getDb()
        .prepare('DELETE FROM kv WHERE key = ?')
        .run(BATCH_KEY + id)
    } catch (e) {
      log.warn(`couldn't drop the saved events of watch ${id}`, e)
    }
  }

  /** ms until a watch that just fired may fire again */
  const restOf = (w: Watch) => (w.repeat && w.lastFiredAt ? Math.max(0, Date.parse(w.lastFiredAt) + rest - Date.now()) : 0)

  /** Re-arm the batches a previous process matched but never fired (restart, crash). */
  function recoverBatches() {
    let rows: { key: string }[]
    try {
      rows = getDb().prepare("SELECT key FROM kv WHERE key LIKE 'watch.batch.%'").all() as { key: string }[]
    } catch (e) {
      log.error('could not load saved watch batches', e)
      return
    }
    for (const { key } of rows) {
      const id = key.slice(BATCH_KEY.length)
      if (pending.has(id)) continue
      let b: StoredBatch | null = null
      let r: Row | undefined
      try {
        b = kvGet<StoredBatch>(key)
        r = getDb().prepare("SELECT * FROM watch WHERE id = ? AND status = 'active'").get(id) as Row | undefined
      } catch (e) {
        log.warn(`saved batch of watch ${id} is unreadable, dropping it`, e)
      }
      if (!r || !Array.isArray(b?.events) || !b.events.length) {
        dropBatch(id)
        continue
      }
      const watch = toWatch(r)
      log.info(`watch ${id}: firing ${b.events.length} event(s) matched before the restart`)
      pending.set(id, { watch, events: b.events, first: Number(b.first) || Date.now(), timer: setTimeout(() => void flush(id), Math.max(restOf(watch), Math.min(quiet, 1_000))) })
    }
  }

  /** The owner may be in another zone: "0 8 * * *" is 8:00 there. Or the Mac's clock was wrong when the next times were set. */
  function moveSchedules() {
    try {
      const rows = getDb().prepare('SELECT * FROM schedule WHERE enabled = 1 AND recurring = 1 AND next_run_at > ?').all(now()) as Row[]
      for (const r of rows.map(toSchedule)) {
        const next = nextCronRun(r.when, tz(), new Date())?.toISOString()
        if (!next || next === r.nextRunAt) continue
        getDb().prepare('UPDATE schedule SET next_run_at = ? WHERE id = ?').run(next, r.id)
        changed(r.agentId)
      }
    } catch (e) {
      log.error('could not move the schedules to the zone', e)
    }
  }

  async function tick() {
    if (ticking || stopped) return
    ticking = true
    try {
      const db = getDb()
      const t = new Date()
      const iso = t.toISOString()
      if (t.getTime() < lastTick - CLOCK_BACK_MS) moveSchedules()
      // igor was up and ticking before this: what came due meanwhile, it slept through
      const wasUp = lastTick > 0
      lastTick = t.getTime()
      const due = (db.prepare('SELECT * FROM schedule WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at').all(iso) as Row[]).map(toSchedule)
      for (const r of due) {
        if (stopped) break
        // advance first so a crash mid-fire never double-fires; missed recurring runs collapse into one
        let next: string | null = null
        if (r.recurring) {
          try {
            next = nextCronRun(r.when, tz(), t)?.toISOString() ?? null
          } catch (e) {
            log.warn(`schedule ${r.id} has a bad pattern, disabling`, e)
          }
        }
        const last = r.recurring ? lastRunOf(r) : null
        if (last && next && isGoing(s, last)) {
          log.info(`schedule ${r.id}: its last run still goes, so not this time`)
          db.prepare('UPDATE schedule SET next_run_at = ? WHERE id = ?').run(next, r.id)
          changed(r.agentId)
          continue
        }
        db.prepare('UPDATE schedule SET next_run_at = ?, last_run_at = ?, enabled = ? WHERE id = ?').run(next, iso, next ? 1 : 0, r.id)
        const late = t.getTime() - Date.parse(r.nextRunAt!) > 5 * 60_000
        log.info(`firing schedule ${r.id}${late ? ' (late)' : ''}`)
        void start(
          `schedule ${r.id}`,
          startSchedule(s, r, late ? `It was due at ${formatLocal(new Date(r.nextRunAt!), tz())}; ${wasUp ? 'the Mac was asleep' : 'igor was offline'}, so this runs late.` : undefined),
        )
        changed(r.agentId)
      }
      const expired = (db.prepare("SELECT * FROM watch WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?").all(iso) as Row[]).map(toWatch)
      for (const w of expired) {
        if (stopped) break
        if (pending.has(w.id)) continue
        const looked = s.connectors.lookedUntil(w.source, w.expiresAt!)
        if (!looked) continue
        if (Number(db.prepare("UPDATE watch SET status = 'expired' WHERE id = ? AND status = 'active'").run(w.id).changes) === 0) continue
        log.info(`watch ${w.id} expired${w.onTimeout ? ', running its timeout task' : ''}`)
        if (w.onTimeout) {
          const blind = looked === true ? null : looked
          const by = formatLocal(new Date(w.expiresAt!), tz())
          const came = blind
            ? `igor couldn't look at ${w.source}${blind.since ? ` from ${formatLocal(new Date(blind.since), tz())} on` : ''} (${blind.why}), so "${w.description}" may have arrived by ${by} without anybody noticing.`
            : `Nothing matching "${w.description}" arrived by ${by}.`
          const context = `[watch ${w.id} timed out · set ${formatLocal(new Date(w.createdAt), tz())}]\n${came}\n`
          void start(
            `watch ${w.id}`,
            s.conversation.startTask(w.agentId, { title: `${blind ? 'Couldn’t look' : 'No news'}: ${short(w.description, 50)}`, context, task: w.onTimeout, from: { kind: 'watch', id: w.id } }),
          )
        }
        changed(w.agentId)
      }
    } catch (e) {
      log.error('tick failed', e)
    } finally {
      ticking = false
    }
  }

  function onEvent(e: ConnectorEvent) {
    if (stopped) return
    let rows: Row[]
    let spec: Manifest['watch']
    try {
      spec = s.connectors.watchable([e.source])[0]?.watch
      rows = getDb().prepare("SELECT * FROM watch WHERE status = 'active' AND source = ?").all(e.source) as Row[]
    } catch (err) {
      log.error('watch lookup failed', err)
      return
    }
    if (!spec) return
    for (const w of rows.map(toWatch)) {
      // the owner may have taken the connector away from it since
      if (!s.agents.get(w.agentId)?.connectors.includes(e.source)) continue
      if (!matches(spec, w.match, e)) continue
      const p = pending.get(w.id)
      if (p) {
        clearTimeout(p.timer)
        if (p.events.length < MAX_BATCH_EVENTS) p.events.push(e)
        p.timer = setTimeout(() => void flush(w.id), Math.max(restOf(w), Math.min(quiet, p.first + maxWait - Date.now())))
        saveBatch(w.id, { events: p.events, first: p.first })
      } else {
        log.info(`watch ${w.id} matched ${e.source}/${e.kind}`)
        const first = Date.now()
        pending.set(w.id, { watch: w, events: [e], first, timer: setTimeout(() => void flush(w.id), Math.max(restOf(w), quiet)) })
        saveBatch(w.id, { events: [e], first })
      }
    }
  }

  async function flush(id: string) {
    if (stopped) return // the saved batch fires after the restart
    const p = pending.get(id)
    if (!p) return
    clearTimeout(p.timer)
    const w = p.watch
    // its last run hasn't begun (its brain is signed out, say): what comes until then is one run
    const last = w.repeat ? lastRunOf(w) : null
    if (last && s.conversation.waiting(last)) {
      p.timer = setTimeout(() => void flush(id), rest)
      return
    }
    pending.delete(id)
    const fired =
      Number(getDb().prepare("UPDATE watch SET status = CASE repeat WHEN 1 THEN 'active' ELSE 'fired' END, last_fired_at = ? WHERE id = ? AND status = 'active'").run(now(), id).changes) > 0
    dropBatch(id)
    if (!fired) return // cancelled meanwhile
    const events = p.events.slice(0, MAX_BATCH_EVENTS)
    const lines = events.map((e, i) => `${events.length > 1 ? `${i + 1}. ` : ''}${e.summary.replace(/\s+/g, ' ')}\n${JSON.stringify(e.data).slice(0, 2000)}`).join('\n\n')
    const count = events.length === 1 ? 'Matching event' : events.length < MAX_BATCH_EVENTS ? `${events.length} matching events` : `The first ${events.length} matching events; there may be more`
    const context = `[watch ${w.id} fired${w.lastFiredAt ? ' again' : ''} · set ${formatLocal(new Date(w.createdAt), tz())} · waiting for: ${w.description}]\n\n${count}; read the full message with the plugin before acting. ${quoted(lines)}\n\nYour task:`
    await start(`watch ${w.id}`, s.conversation.startTask(w.agentId, { title: short(w.description, 50), context, task: w.task, from: { kind: 'watch', id: w.id } }))
    changed(w.agentId)
  }

  // ── tools ──
  function tools(agent: Agent): ToolDef[] {
    const zone = tz()
    const who = owner()
    const def = (t: Omit<ToolDef, 'origin' | 'run'> & { run(a: any): ToolResult | Promise<ToolResult> }): ToolDef => ({
      ...t,
      origin: 'igor',
      async run(args) {
        try {
          return await t.run(args ?? {})
        } catch (e) {
          return errorResult((e as Error).message)
        }
      },
    })
    const selfContained = `It runs later in a fresh background run that sees none of this conversation: write the task as a complete note (who, what, names, numbers, addresses, links, ids, ${who}'s exact words when they matter).`
    const watchable = s.connectors.watchable(agent.connectors)
    const sources = watchable.map((w) => w.id)
    const ownSchedule = (id: unknown) => {
      const r = getDb()
        .prepare('SELECT * FROM schedule WHERE id = ? AND agent_id = ?')
        .get(String(id ?? ''), agent.id) as Row | undefined
      if (!r) throw new Error(`No schedule ${id} (see list_schedules).`)
      return toSchedule(r)
    }

    return [
      def({
        name: 'schedule',
        effect: 'write',
        description: `Do something later: a reminder, a check, a follow-up. when = ISO local time in ${zone} ("2026-12-07T09:00") for a one-off, or a 5-field cron for recurring ("0 9 * * 1-5" = weekdays 09:00; at most every 15 min). ${selfContained} Remind once, plus one follow-up if it's still not done, unless ${who} asked to be nagged; keep the cadence they asked for exactly. "Remind me to X" with no time is a todo, not a schedule.`,
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: `A few words ${who} sees in their list, e.g. “Morning briefing”` },
            task: { type: 'string', description: 'self-contained instructions for the future run' },
            when: { type: 'string', description: `ISO local time (${zone}) or cron` },
            recurring: { type: 'boolean', description: 'true for cron; inferred when omitted' },
          },
          required: ['title', 'task', 'when'],
          additionalProperties: false,
        },
        describe: (a) => `Schedule "${a?.title}" at ${a?.when}`,
        run(a) {
          const title = String(a.title ?? '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80)
          if (!title) throw new Error('Give it a title, a few words.')
          const task = String(a.task ?? '').trim()
          if (task.length < 10) throw new Error('Write the task out in full (what to do, for whom, with which details).')
          if (task.length > 4000) throw new Error('Keep the task under 4000 characters.')
          const count = (getDb().prepare('SELECT COUNT(*) AS n FROM schedule WHERE agent_id = ? AND enabled = 1').get(agent.id) as { n: number }).n
          if (count >= MAX_SCHEDULES) throw new Error(`There are already ${count} active schedules; cancel some first (list_schedules).`)
          const w = parseWhen(String(a.when ?? ''), typeof a.recurring === 'boolean' ? a.recurring : undefined, zone)
          const id = newId('s')
          const next = w.kind === 'once' ? w.at : w.next
          getDb()
            .prepare('INSERT INTO schedule (id, agent_id, title, task, "when", recurring, next_run_at, last_run_at, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)')
            .run(id, agent.id, title, task, w.kind === 'once' ? w.at.toISOString() : w.pattern, w.kind === 'cron' ? 1 : 0, next.toISOString(), now())
          changed(agent.id)
          return text(`Scheduled ${id}: ${w.kind === 'cron' ? `recurring "${w.pattern}", next run` : 'runs'} ${formatLocal(next, zone)} (${zone}).`)
        },
      }),
      def({
        name: 'list_schedules',
        effect: 'read',
        description: `List your schedules (id, title, next run, task). Only ${who} can pause one or have it go on.`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        run() {
          const rows = schedulerStore.listSchedules(agent.id)
          if (!rows.length) return text('No active schedules.')
          return text(
            rows
              .map(
                (r) =>
                  `${r.id} · ${r.title} · ${r.recurring ? `every "${r.when}", ` : ''}${r.paused ? 'paused' : `${r.recurring ? 'next ' : ''}${formatLocal(new Date(r.nextRunAt!), zone)}`} · ${r.task.length > 300 ? `${r.task.slice(0, 300)}…` : r.task}`,
              )
              .join('\n'),
          )
        },
      }),
      def({
        name: 'cancel_schedule',
        effect: 'write',
        description: 'Cancel one of your schedules by id (from list_schedules).',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
        run(a) {
          const r = ownSchedule(a.id)
          if (!r.enabled) return text(`${r.id} wasn't active.`)
          schedulerStore.cancelSchedule(r.id)
          changed(agent.id)
          return text(`Cancelled ${r.id}.`)
        },
      }),
      def({
        name: 'watch',
        effect: 'write',
        description: `Wait for a new message and act when it arrives (no polling). Set it up before sending something that expects a reply. Sources and match keys (case-insensitive substrings; all given keys must match): ${watchable.map((w) => `${w.id} = ${w.watch.what}: ${keysHelp(w.watch)}; e.g. ${JSON.stringify(w.watch.example)}`).join(' | ')}. It fires once (a burst arrives together), or every time with repeat. ${selfContained} Relay only what changes something or needs ${who}.`,
        inputSchema: {
          type: 'object',
          properties: {
            source: { type: 'string', enum: sources },
            description: { type: 'string', description: 'what you are waiting for, one line ("Ana\'s reply about Friday")' },
            match: { type: 'object', description: 'matcher, see description' },
            task: { type: 'string', description: 'self-contained instructions for when it arrives' },
            expires_in_hours: { type: 'number', description: `default ${DEFAULT_WATCH_HOURS}, max ${MAX_WATCH_HOURS}` },
            repeat: { type: 'boolean', description: 'for “whenever …”: it goes on until cancelled (no expires_in_hours, no on_timeout)' },
            on_timeout: { type: 'string', description: 'optional: what to do if nothing arrives in time (self-contained)' },
          },
          required: ['source', 'description', 'match', 'task'],
          additionalProperties: false,
        },
        describe: (a) => `Watch ${a?.source}: ${a?.description}`,
        run(a) {
          const source = String(a.source ?? '')
          const spec = watchable.find((w) => w.id === source)?.watch
          if (!spec) throw new Error(`Watch one of: ${sources.join(', ')}.`)
          const match = validateMatch(source, spec, a.match)
          const task = String(a.task ?? '').trim()
          const description = String(a.description ?? '')
            .trim()
            .slice(0, 200)
          if (!description) throw new Error('Describe in one line what you are waiting for.')
          if (task.length < 10) throw new Error('Write the task out in full (what to do when it arrives, with the details).')
          const repeat = a.repeat === true
          const onTimeout = typeof a.on_timeout === 'string' && a.on_timeout.trim() ? a.on_timeout.trim() : null
          if (repeat && (a.expires_in_hours !== undefined || onTimeout)) throw new Error('A watch that repeats goes on until it is cancelled: leave out expires_in_hours and on_timeout.')
          const hours = a.expires_in_hours === undefined ? DEFAULT_WATCH_HOURS : Number(a.expires_in_hours)
          if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_WATCH_HOURS) throw new Error(`expires_in_hours must be between 0 and ${MAX_WATCH_HOURS}.`)
          const active = schedulerStore.listWatches(agent.id)
          if (active.length >= MAX_WATCHES) throw new Error(`There are already ${active.length} active watches; cancel some first (list_watches).`)
          if (repeat && active.filter((w) => w.repeat).length >= MAX_REPEATING) throw new Error(`There are already ${MAX_REPEATING} watches that repeat; cancel some first (list_watches).`)
          const id = newId('w')
          const expires = repeat ? null : new Date(Date.now() + hours * 3600_000)
          const first = !schedulerStore.isWatched(source)
          getDb()
            .prepare("INSERT INTO watch (id, agent_id, source, description, match, task, on_timeout, expires_at, repeat, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)")
            .run(id, agent.id, source, description, JSON.stringify(match), task, onTimeout, expires?.toISOString() ?? null, repeat ? 1 : 0, now())
          if (first) s.connectors.watching(source)
          changed(agent.id)
          return text(`Watching (${id}) for ${description}, ${expires ? `until ${formatLocal(expires, zone)}` : 'every time, until cancelled'}${onTimeout ? ', with a timeout task' : ''}.`)
        },
      }),
      def({
        name: 'list_watches',
        effect: 'read',
        description: 'List your active watches.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        run() {
          const rows = schedulerStore.listWatches(agent.id)
          if (!rows.length) return text('No active watches.')
          return text(
            rows.map((w) => `${w.id} · ${w.source} ${JSON.stringify(w.match)} · ${w.description} · ${w.expiresAt ? `until ${formatLocal(new Date(w.expiresAt), zone)}` : 'every time'}`).join('\n'),
          )
        },
      }),
      def({
        name: 'cancel_watch',
        effect: 'write',
        description: 'Cancel one of your watches by id.',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
        run(a) {
          const r = getDb()
            .prepare('SELECT * FROM watch WHERE id = ? AND agent_id = ?')
            .get(String(a.id ?? ''), agent.id) as Row | undefined
          if (!r) throw new Error(`No watch ${a.id} (see list_watches).`)
          if (!schedulerStore.cancelWatch(r.id)) return text(`${r.id} wasn't active (${r.status}).`)
          changed(agent.id)
          return text(`Cancelled ${r.id}.`)
        },
      }),
      def({
        name: 'todo_add',
        effect: 'write',
        description: `Add a todo for ${who} (things to do without a fixed reminder time, e.g. "remind me to X" with no time). Keep the text short but specific (who, what, the one detail they'll need). due: optional date "YYYY-MM-DD" or local time "YYYY-MM-DDTHH:MM" (${zone}). Add it right away; don't ask when it's due.`,
        inputSchema: { type: 'object', properties: { text: { type: 'string' }, due: { type: 'string' } }, required: ['text'], additionalProperties: false },
        describe: (a) => `Add todo: ${a?.text}`,
        run(a) {
          const t = String(a.text ?? '').trim()
          if (!t) throw new Error('What is the todo?')
          if (t.length > 500) throw new Error('Keep a todo under 500 characters.')
          let due: string | null = null
          if (a.due !== undefined && a.due !== null && String(a.due).trim()) {
            const d = String(a.due).trim()
            due = cleanDue(d, zone)
            if (!due) throw new Error(`due must be "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", not "${d}".`)
          }
          const { id } = schedulerStore.addTodo(agent.id, { text: t, due })
          changed(agent.id)
          return text(`Added ${id}${due ? ` (due ${due})` : ''}.`)
        },
      }),
      def({
        name: 'todo_list',
        effect: 'read',
        description: `List ${who}'s open todos (oldest due first). include_done adds the last finished ones.`,
        inputSchema: { type: 'object', properties: { include_done: { type: 'boolean' } }, additionalProperties: false },
        run(a) {
          const all = schedulerStore.listTodos(agent.id, a.include_done === true)
          const open = all.filter((t) => !t.done)
          const done = all.filter((t) => t.done).slice(0, 20)
          if (!open.length && !done.length) return text('No todos.')
          const line = (t: Todo) => `${t.id} · ${t.done ? '[done] ' : ''}${t.text}${t.due ? ` · due ${t.due}${!t.done && dueState(t.due, zone) === 'late' ? ' (overdue)' : ''}` : ''}`
          return text([...open.map(line), ...(done.length ? ['— done —', ...done.map(line)] : [])].join('\n'))
        },
      }),
      def({
        name: 'todo_done',
        effect: 'write',
        description: 'Mark a todo done by id.',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
        run(a) {
          const r = getDb()
            .prepare('SELECT * FROM todo WHERE id = ? AND agent_id = ?')
            .get(String(a.id ?? ''), agent.id) as Row | undefined
          if (!r) throw new Error(`No todo ${a.id} (see todo_list).`)
          if (r.done === 1) return text(`${r.id} was already done.`)
          schedulerStore.updateTodo(r.id, { done: true })
          changed(agent.id)
          return text(`Done: ${r.text}`)
        },
      }),
    ].filter((t) => t.name !== 'watch' || sources.length)
  }

  return {
    tools,
    tick,
    start() {
      if (timer) return
      stopped = false
      recoverBatches()
      moveSchedules()
      const offNews = s.connectors.onEvent(onEvent)
      const offBus = bus.on((e) => e.type === 'profile.changed' && moveSchedules())
      unsubscribe = () => {
        offNews()
        offBus()
      }
      timer = setInterval(() => void tick(), opts.tickMs ?? TICK_MS)
      timer.unref()
      void tick()
    },
    /**
     * Stop ticking and listening. Call it first on shutdown: work started now would be dropped by
     * the stopping conversation. Batches in flight stay saved and fire after the restart.
     */
    stop() {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
      unsubscribe?.()
      unsubscribe = null
      for (const p of pending.values()) clearTimeout(p.timer)
      pending.clear()
    },
  }
}
