// What an app tells its person while they aren't looking at igor: an assistant waits for their OK, or wrote to them
// by itself (a reminder, something it was watching for, a hand needed on the computer, a task that went wrong), or the time
// of a todo has come. It's gone once it's answered, read or done, wherever that was.
import type { MessagePart, News } from '@shared/types'
import { byToken } from '../computer/takeover'
import { getDb } from '../db'
import { ownerTimezone } from '../owner'
import { schedulerStore } from '../scheduler/scheduler'
import { parseLocalTime } from '../scheduler/time'
import type { Services } from '../services'
import { IS_VISIBLE, oneLine } from '../threads/visible'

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

/** Unread in the chats, newest first, without the answers to the owner's own turns: those they asked for, and may wait a minute for. */
function unread(): Row[] {
  return getDb()
    .prepare(
      `SELECT m.id, t.agent_id, m.role, m.parts, r.error, m.created_at
         FROM thread t JOIN message m ON m.thread_id = t.id LEFT JOIN run r ON r.id = m.run_id
        WHERE t.kind = 'main' AND m.created_at > COALESCE(t.read_at, '') AND ${IS_VISIBLE} AND CASE m.role
          -- what igor says about this very chat is for whoever looks at it
          WHEN 'system' THEN r.id IS NULL OR r.thread_id <> t.id
          WHEN 'assistant' THEN m.parts LIKE '%"action":"take_over"%' OR NOT (
            COALESCE(r.trigger, '') IN ('web', 'matrix', 'takeover')
            -- or they wrote into it
            OR EXISTS (SELECT 1 FROM message o WHERE o.thread_id = r.thread_id AND o.role = 'user' AND o.source IN ('web', 'matrix')
                        AND o.created_at BETWEEN r.started_at AND m.created_at))
          END
        ORDER BY m.created_at DESC LIMIT 200`,
    )
    .all() as unknown as Row[]
}

/** it asked for a hand on the computer, and had it */
const isOver = (parts: MessagePart[]) => parts.some((p) => p.type === 'action' && p.action === 'take_over' && !/requested|active/.test(byToken(p.target ?? '')?.status ?? ''))

/** The todos with a time that came in the last day. */
const dueTodos = (agentId: string, zone: string) =>
  schedulerStore.listTodos(agentId).flatMap((t) => {
    const at = t.due?.includes('T') ? parseLocalTime(t.due, zone)?.getTime() : undefined
    return at && at <= Date.now() && at > Date.now() - DAY ? [{ id: `${t.id} ${t.due}`, kind: 'message' as const, agentId, text: t.text, at: new Date(at).toISOString(), path: '?panel=todos' }] : []
  })

/** What waits for an OK, the todos whose time has come and the newest messages, oldest first. */
export function news(s: Services): News[] {
  const approvals = s.approvals.pending().map((a) => ({ id: a.id, kind: 'approval' as const, agentId: a.agentId, text: a.title, at: a.createdAt, path: '' }))
  /** each assistant's problems by their cause: ten tasks that fail for one reason are one notice, the first */
  const causes = new Map<string, string>()
  const rows = unread()
  for (const r of rows) if (r.role === 'system' && r.error) causes.set(`${r.agent_id} ${r.error}`, r.id)
  const messages = rows.flatMap((r) => {
    const parts = JSON.parse(r.parts) as MessagePart[]
    if (isOver(parts) || (r.role === 'system' && r.error && causes.get(`${r.agent_id} ${r.error}`) !== r.id)) return []
    return [{ id: r.id, kind: 'message' as const, agentId: r.agent_id, text: oneLine(parts, LENGTH), at: r.created_at, path: `?m=${r.id}` }]
  })
  const zone = ownerTimezone()
  const todos = s.agents.list().flatMap((a) => dueTodos(a.id, zone))
  return [...approvals, ...todos, ...messages.slice(0, KEEP)]
    .sort((a, b) => a.at.localeCompare(b.at))
    .flatMap(({ agentId, ...n }) => {
      const agent = s.agents.get(agentId)
      return agent ? [{ ...n, from: agent.name, path: `/a/${agent.slug}${n.path}` }] : []
    })
}
