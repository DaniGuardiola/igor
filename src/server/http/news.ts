// What an app tells its person while they aren't looking at igor: an assistant waits for their OK, or wrote to them
// by itself (a reminder, something it was watching for, a hand needed on the computer, a task that went wrong). It's
// gone once it's answered or read, wherever that was. The phones are told the same (server/push.ts), and the answers too.
import type { Agent, MessagePart, News } from '@shared/types'
import { byToken } from '../computer/takeover'
import { getDb } from '../db'
import type { Services } from '../services'
import { IS_VISIBLE, oneLine } from '../threads/visible'

const KEEP = 20
const LENGTH = 300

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

/** Unread in the chats, newest first. */
function unread(answers: boolean): Row[] {
  return getDb()
    .prepare(
      `SELECT m.id, t.agent_id, m.role, m.parts, r.error, m.created_at
         FROM thread t JOIN message m ON m.thread_id = t.id LEFT JOIN run r ON r.id = m.run_id
        WHERE t.kind = 'main' AND m.created_at > COALESCE(t.read_at, '') AND ${IS_VISIBLE} AND ${answers ? `m.role <> 'user'` : UNASKED}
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
interface WaitingApproval {
  kind: 'approval'
  id: string
  agent: Agent
  title: string
  detail: string
  at: string
}

/** All that waits for the owner, newest messages first. `answers`: also to their own turns. */
export function waiting(s: Services, { answers }: { answers: boolean }): (WaitingApproval | WaitingMessage)[] {
  const agents = new Map(s.agents.list().map((a) => [a.id, a]))
  const approvals = s.approvals.pending().flatMap((a): WaitingApproval[] => {
    const agent = agents.get(a.agentId)
    return agent ? [{ kind: 'approval', id: a.id, agent, title: a.title, detail: a.detail, at: a.createdAt }] : []
  })
  /** each assistant's problems by their cause: ten tasks that fail for one reason are one notice, the first */
  const causes = new Map<string, string>()
  const rows = unread(answers)
  for (const r of rows) if (r.role === 'system' && r.error) causes.set(`${r.agent_id} ${r.error}`, r.id)
  const messages = rows.flatMap((r): WaitingMessage[] => {
    const agent = agents.get(r.agent_id)
    const parts = JSON.parse(r.parts) as MessagePart[]
    if (!agent || isOver(parts) || (r.role === 'system' && r.error && causes.get(`${r.agent_id} ${r.error}`) !== r.id)) return []
    return [{ kind: 'message', id: r.id, agent, parts, at: r.created_at }]
  })
  return [...approvals, ...messages]
}

/** What waits for an OK and the newest messages nobody asked for, oldest first. */
export function news(s: Services): News[] {
  const all = waiting(s, { answers: false })
  return [...all.filter((w) => w.kind === 'approval'), ...all.filter((w) => w.kind === 'message').slice(0, KEEP)]
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((w) => ({
      id: w.id,
      kind: w.kind,
      from: w.agent.name,
      text: w.kind === 'approval' ? w.title : oneLine(w.parts, LENGTH),
      path: pathOf(w),
      at: w.at,
    }))
}

export const pathOf = (w: WaitingApproval | WaitingMessage) => `/a/${w.agent.slug}${w.kind === 'message' ? `?m=${w.id}` : ''}`
