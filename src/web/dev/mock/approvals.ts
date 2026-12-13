// What waits for an OK.
import type { Hono } from 'hono'
import type { Approval } from '../../../shared/types'
import { appEvent } from './state'
import { custom } from './threads'

export let approvals = new Map<string, { approval: Approval; resolve?: (ok: boolean) => void }>()

export function resetApprovals() {
  approvals = new Map()
}

export function approvalRoutes(app: Hono) {
  app.get('/api/approvals', (c) => {
    const agentId = c.req.query('agentId')
    return c.json([...approvals.values()].map((a) => a.approval).filter((a) => a.status === 'pending' && (!agentId || a.agentId === agentId)))
  })
  app.post('/api/approvals/:id', async (c) => {
    const entry = approvals.get(c.req.param('id'))
    if (!entry) return c.json({ error: 'That request is gone.' }, 404)
    const { approved } = (await c.req.json()) as { approved: boolean }
    if (entry.approval.status !== 'pending') return c.json(entry.approval)
    entry.approval = { ...entry.approval, status: approved ? 'approved' : 'denied', resolvedAt: new Date().toISOString(), resolvedVia: 'web' }
    custom(entry.approval.threadId, entry.approval.runId, 'igor.approval', entry.approval)
    appEvent({ type: 'approvals.changed', agentId: entry.approval.agentId })
    entry.resolve?.(approved)
    return c.json(entry.approval)
  })
}
