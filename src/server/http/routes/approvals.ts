// What waits for the owner’s OK.
import type { Hono } from 'hono'
import { z } from 'zod'
import { toolName } from '@shared/plugin'
import type { Approval } from '@shared/types'
import { errMsg } from '../../connectors/common'
import type { Services } from '../../services'
import { HttpError, json, notFound } from './common'

/** From now on this tool does what it does without asking. Its name in the approval is the assistant's: "mail_send" is mail's "send". */
async function allow(s: Services, a: Approval) {
  const id = a.toolName.slice(0, a.toolName.indexOf('_'))
  const tool = (await s.connectors.detail(id))?.tools.find((t) => toolName(id, t.name) === a.toolName)
  if (!tool) throw new HttpError(400, 'That tool isn’t there any more.')
  try {
    await s.connectors.setToolPolicy(id, [tool.name], 'allow')
  } catch (e) {
    throw new HttpError(400, errMsg(e))
  }
}

export function approvalRoutes(api: Hono, s: Services) {
  api.get('/approvals', (c) => c.json(s.approvals.pending(c.req.query('agentId') || undefined)))
  api.post('/approvals/:id', async (c) => {
    const { approved, always } = await json(c.req, z.object({ approved: z.boolean(), always: z.boolean().optional() }))
    const a = s.approvals.get(c.req.param('id'))
    if (!a) throw notFound('Approval')
    if (always) {
      if (!approved || !a.canAlways) throw new HttpError(400, 'This one is asked every time.')
      if (a.status === 'pending') await allow(s, a)
    }
    return c.json(s.approvals.resolve(a.id, approved, 'web', always))
  })
}
