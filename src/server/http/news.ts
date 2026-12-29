// What an app tells its person while they aren't looking at igor: an assistant waits for their OK, or wrote to them
// by itself (a reminder, something it was watching for, a hand needed on the computer, a task that went wrong), or the time
// of a todo has come. It's gone once it's answered, read or done, wherever that was. The phones are told the same
// (server/push.ts), and the answers too.
import type { Agent, MessagePart, News } from '@shared/types'
import { byToken } from '../computer/takeover'
import { getDb } from '../db'
import { ownerTimezone } from '../owner'
import { schedulerStore } from '../scheduler/scheduler'
import { parseLocalTime } from '../scheduler/time'
import type { Services } from '../services'
import { isCardOf, IS_VISIBLE, oneLine } from '../threads/visible'

const KEEP = 20
const LENGTH = 300
const DAY = 86_400_000

interface Row {
  id: string
  agent_id: string
  role: 'assistant' | 'system'
  parts: string
  error: string | null
  created_at: string
}

/** Not an answer to the owner's own turn, and not about this very chat: those are for whoever looks at it, and may wait a minute. */
const UNASKED = `CASE m.role
  WHEN 'system' THEN r.id IS NULL OR r.thread_id <> t.id
  WHEN 'assistant' THEN m.parts LIKE '%"action":"take_over"%' OR NOT (
    COALESCE(r.trigger, '') IN ('web', 'matrix', 'takeover')
    -- or they wrote into it
    OR EXISTS (SELECT 1 FROM message o WHERE o.thread_id = r.thread_id AND o.role = 'user' AND o.source IN ('web', 'matrix')
                AND o.created_at BETWEEN r.started_at AND m.created_at))
  END`

/** that there was a call they know */
const IS_NEWS = `m.parts NOT LIKE '%"type":"call"%'`

/** Unread in the chats, newest first. */
function unread(answers: boolean): Row[] {
  return getDb()
    .prepare(
      `SELECT m.id, t.agent_id, m.role, m.parts, r.error, m.created_at
         FROM thread t JOIN message m ON m.thread_id = t.id LEFT JOIN run r ON r.id = m.run_id
        WHERE t.kind = 'main' AND ${IS_NEWS} AND m.created_at > COALESCE(t.read_at, '') AND ${IS_VISIBLE} AND NOT ${isCardOf(`COALESCE(t.read_at, '')`)} AND ${answers ? `m.role <> 'user'` : UNASKED}
        ORDER BY m.created_at DESC LIMIT 200`,
    )
    .all() as unknown as Row[]
}

/** it asked for a hand on the computer, and had it */
const isOver = (parts: MessagePart[]) => parts.some((p) => p.type === 'action' && p.action === 'take_over' && !/requested|active/.test(byToken(p.target ?? '')?.status ?? ''))

interface WaitingMessage {
  kind: 'message'
  id: string
  agent: Agent
  parts: MessagePart[]
  at: string
}
interface WaitingTodo {
  kind: 'todo'
  id: string
  agent: Agent
  text: string
  at: string
}
interface WaitingApproval {
  kind: 'approval'
  id: string
  agent: Agent
  title: string
  detail: string
  at: string
}
type Waiting = WaitingApproval | WaitingTodo | WaitingMessage

/** The todos with a time that came in the last day. */
const dueTodos = (agent: Agent, zone: string) =>
  schedulerStore.listTodos(agent.id).flatMap((t): WaitingTodo[] => {
    const at = t.due?.includes('T') ? parseLocalTime(t.due, zone)?.getTime() : undefined
    return at && at <= Date.now() && at > Date.now() - DAY ? [{ kind: 'todo', id: `${t.id} ${t.due}`, agent, text: t.text, at: new Date(at).toISOString() }] : []
  })

/** All that waits for the owner, newest messages first. `answers`: also to their own turns. */
export function waiting(s: Services, { answers }: { answers: boolean }): Waiting[] {
  const agents = new Map(s.agents.list().map((a) => [a.id, a]))
  const approvals = s.approvals.pending().flatMap((a): WaitingApproval[] => {
    const agent = agents.get(a.agentId)
    return agent ? [{ kind: 'approval', id: a.id, agent, title: a.title, detail: a.detail, at: a.createdAt }] : []
  })
  const zone = ownerTimezone()
  const todos = [...agents.values()].flatMap((a) => dueTodos(a, zone))
  /** each assistant's problems by their cause: ten tasks that fail for one reason are one notice, the first */
  const causes = new Map<string, string>()
  const rows = unread(answers)
  const call = s.voice.on()
  for (const r of rows) if (r.role === 'system' && r.error) causes.set(`${r.agent_id} ${r.error}`, r.id)
  const messages = rows.flatMap((r): WaitingMessage[] => {
    const agent = agents.get(r.agent_id)
    const parts = JSON.parse(r.parts) as MessagePart[]
    // on the phone they hear that it's there; what they still haven't seen when they hang up is news then
    if (call && agent?.mainThreadId === call.threadId && r.created_at >= call.since) return []
    if (!agent || isOver(parts) || (r.role === 'system' && r.error && causes.get(`${r.agent_id} ${r.error}`) !== r.id)) return []
    return [{ kind: 'message', id: r.id, agent, parts, at: r.created_at }]
  })
  return [...approvals, ...todos, ...messages]
}

/** What waits for an OK, the todos whose time has come and the newest messages nobody asked for, oldest first. */
export function news(s: Services): News[] {
  const all = waiting(s, { answers: false })
  return [...all.filter((w) => w.kind !== 'message'), ...all.filter((w) => w.kind === 'message').slice(0, KEEP)]
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((w) => ({
      id: w.id,
      kind: w.kind === 'approval' ? 'approval' : 'message',
      from: w.agent.name,
      text: w.kind === 'approval' ? w.title : w.kind === 'todo' ? w.text : oneLine(w.parts, LENGTH),
      path: pathOf(w),
      at: w.at,
    }))
}

const ASIDE = { approval: () => '', todo: () => '?panel=todos', message: (id: string) => `?m=${id}` }
export const pathOf = (w: Waiting) => `/a/${w.agent.slug}${ASIDE[w.kind](w.id)}`
