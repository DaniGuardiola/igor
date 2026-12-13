// What waits for the owner’s OK.
import type { Hono } from 'hono'
import { z } from 'zod'
import type { Services } from '../../services'
import { json, notFound } from './common'

export function approvalRoutes(api: Hono, s: Services) {
  api.get('/approvals', (c) => c.json(s.approvals.pending(c.req.query('agentId') || undefined)))
  api.post('/approvals/:id', async (c) => {
    const { approved } = await json(c.req, z.object({ approved: z.boolean() }))
    const a = s.approvals.resolve(c.req.param('id'), approved, 'web')
    if (!a) throw notFound('Approval')
    return c.json(a)
  })
}
