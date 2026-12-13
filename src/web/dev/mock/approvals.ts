// What waits for an OK.
import type { Hono } from 'hono'
import type { Agent, Approval } from '../../../shared/types'
import { agentById } from './agents'
import { connectors } from './connectors'
import { appEvent, nid } from './state'
import { taskById } from './tasks'
import { custom } from './threads'

export let approvals = new Map<string, { approval: Approval; resolve?: (ok: boolean) => void }>()

export function resetApprovals() {
  approvals = new Map()
}

const MAIL = {
  toolName: 'mail_send',
  title: 'Send an email to Riley about Friday',
  detail: 'To: riley@example.com\nSubject: Re: Friday\n\nSure! Friday at 21:00 works. I booked Corner Bistro for two, see you there.',
  effect: 'external',
  canAlways: true,
  words: { doing: 'Sending an email', done: 'Sent an email', from: 'mail' },
} as const
/** one that always has to ask */
const TRANSFER = {
  toolName: 'bank_transfer_draft',
  title: 'Prepare a transfer of $64.32 to Example Energy',
  detail: 'To: Example Energy\nAmount: $64.32\nNote: November bill',
  effect: 'money',
  canAlways: false,
  words: null,
} as const

/** it shows in the chat it's from, and one from a task in the main chat, too */
function tell(approval: Approval) {
  const main = agentById(approval.agentId)?.mainThreadId
  for (const id of new Set([approval.threadId, main])) if (id) custom(id, approval.runId, 'igor.approval', approval)
  appEvent({ type: 'approvals.changed', agentId: approval.agentId })
}

export function askFor(agent: Agent, threadId: string, o: { runId?: string; signal?: AbortSignal; money?: boolean } = {}): Promise<boolean> {
  const approval: Approval = {
    id: nid('ap'),
    agentId: agent.id,
    threadId,
    runId: o.runId ?? null,
    ...(o.money ? TRANSFER : MAIL),
    status: 'pending',
    always: false,
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolvedVia: null,
  }
  return new Promise((resolve, reject) => {
    approvals.set(approval.id, { approval, resolve })
    o.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    tell(approval)
  })
}

/** the ones that don't wait any more, as a chat shows them */
export const answeredIn = (threadId: string) =>
  [...approvals.values()].map((a) => a.approval).filter((a) => a.status !== 'pending' && (a.threadId === threadId || agentById(a.agentId)?.mainThreadId === threadId))

export function approvalRoutes(app: Hono) {
  /** POST /__mock/approval/:threadId: a chat's or a task's. `?money=1`: one that can't have "always" */
  app.post('/__mock/approval/:threadId', (c) => {
    const id = c.req.param('threadId')
    const agent = agentById(taskById(id)?.agentId ?? `a-${id.slice(2)}`)
    if (!agent) return c.json({ error: 'No such thread.' }, 404)
    void askFor(agent, id, { money: !!c.req.query('money') })
    return c.json({ ok: true })
  })
  app.get('/api/approvals', (c) => {
    const agentId = c.req.query('agentId')
    return c.json([...approvals.values()].map((a) => a.approval).filter((a) => a.status === 'pending' && (!agentId || a.agentId === agentId)))
  })
  app.post('/api/approvals/:id', async (c) => {
    const entry = approvals.get(c.req.param('id'))
    if (!entry) return c.json({ error: 'That request is gone.' }, 404)
    const { approved, always } = (await c.req.json()) as { approved: boolean; always?: boolean }
    if (entry.approval.status !== 'pending') return c.json(entry.approval)
    if (always) {
      const tool = connectors.flatMap((x) => x.tools).find((t) => t.name === entry.approval.toolName)
      if (!approved || !entry.approval.canAlways || !tool) return c.json({ error: 'This one is asked every time.' }, 400)
      tool.policy = 'allow'
      appEvent({ type: 'connectors.changed' })
    }
    entry.approval = { ...entry.approval, status: approved ? 'approved' : 'denied', always: !!always, resolvedAt: new Date().toISOString(), resolvedVia: 'web' }
    tell(entry.approval)
    entry.resolve?.(approved)
    return c.json(entry.approval)
  })
}
