// Read/cancel schedules, watches and todos for the web app straight from the db (the scheduler
// service only exposes tools). The scheduler re-reads rows when they fire, so edits here are safe.
import type { Schedule, Todo, Watch } from '@shared/types'
import { getDb, now } from '../db'

interface ScheduleRow {
  id: string
  agent_id: string
  task: string
  when: string
  recurring: number
  next_run_at: string | null
  last_run_at: string | null
  enabled: number
  created_at: string
}
interface WatchRow {
  id: string
  agent_id: string
  source: string
  description: string
  match: string
  task: string
  on_timeout: string | null
  expires_at: string | null
  status: string
  created_at: string
}
interface TodoRow {
  id: string
  agent_id: string
  text: string
  due: string | null
  done: number
  created_at: string
  done_at: string | null
}

const toSchedule = (r: ScheduleRow): Schedule => ({
  id: r.id,
  agentId: r.agent_id,
  task: r.task,
  when: r.when,
  recurring: !!r.recurring,
  nextRunAt: r.next_run_at,
  lastRunAt: r.last_run_at,
  enabled: !!r.enabled,
  createdAt: r.created_at,
})

function parseMatch(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

const toWatch = (r: WatchRow): Watch => ({
  id: r.id,
  agentId: r.agent_id,
  source: r.source,
  description: r.description,
  match: parseMatch(r.match),
  task: r.task,
  onTimeout: r.on_timeout,
  expiresAt: r.expires_at,
  status: r.status as Watch['status'],
  createdAt: r.created_at,
})

const toTodo = (r: TodoRow): Todo => ({
  id: r.id,
  agentId: r.agent_id,
  text: r.text,
  due: r.due,
  done: !!r.done,
  createdAt: r.created_at,
  doneAt: r.done_at,
})

export function listSchedules(agentId: string): Schedule[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM schedule WHERE agent_id = ?
       ORDER BY enabled DESC, CASE WHEN next_run_at IS NULL THEN 1 ELSE 0 END, next_run_at, created_at DESC`,
    )
    .all(agentId) as unknown as ScheduleRow[]
  return rows.map(toSchedule)
}

export function listWatches(agentId: string): Watch[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM watch WHERE agent_id = ?
       ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, created_at DESC LIMIT 200`,
    )
    .all(agentId) as unknown as WatchRow[]
  return rows.map(toWatch)
}

/** open todos (by due date), then the 50 most recently done */
export function listTodos(agentId: string): Todo[] {
  const open = getDb()
    .prepare(`SELECT * FROM todo WHERE agent_id = ? AND done = 0 ORDER BY CASE WHEN due IS NULL THEN 1 ELSE 0 END, due, created_at`)
    .all(agentId) as unknown as TodoRow[]
  const done = getDb()
    .prepare(`SELECT * FROM todo WHERE agent_id = ? AND done = 1 ORDER BY done_at DESC LIMIT 50`)
    .all(agentId) as unknown as TodoRow[]
  return [...open, ...done].map(toTodo)
}

export function scheduleAgent(id: string): string | null {
  const r = getDb().prepare('SELECT agent_id FROM schedule WHERE id = ?').get(id) as { agent_id: string } | undefined
  return r?.agent_id ?? null
}

export function deleteSchedule(id: string): boolean {
  return Number(getDb().prepare('DELETE FROM schedule WHERE id = ?').run(id).changes) > 0
}

export function cancelWatch(id: string): boolean {
  return Number(getDb().prepare(`UPDATE watch SET status = 'cancelled' WHERE id = ? AND status = 'active'`).run(id).changes) > 0 ||
    !!getDb().prepare('SELECT 1 FROM watch WHERE id = ?').get(id)
}

export function setTodoDone(id: string, done: boolean): Todo | null {
  getDb()
    .prepare('UPDATE todo SET done = ?, done_at = ? WHERE id = ?')
    .run(done ? 1 : 0, done ? now() : null, id)
  const r = getDb().prepare('SELECT * FROM todo WHERE id = ?').get(id) as TodoRow | undefined
  return r ? toTodo(r) : null
}
