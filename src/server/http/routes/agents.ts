// The assistants.
import type { Hono } from 'hono'
import { z } from 'zod'
import { AGENT_NAME_MAX, type AgentDetail } from '@shared/api'
import { isRingtone } from '@shared/ring'
import { logger } from '../../log'
import type { Services } from '../../services'
import { agentOr404, json } from './common'

const log = logger('http')

const brain = z.enum(['claude', 'chatgpt'])
const effort = z.enum(['low', 'medium', 'high', 'xhigh'])
const approvals = z.enum(['smart', 'always', 'never'])
const ringtone = z.string().refine(isRingtone, 'There is no such ringtone.')
const createAgentSchema = z.object({
  name: z.string().trim().min(1, 'The agent needs a name.').max(AGENT_NAME_MAX),
  description: z.string().max(300).default(''),
  instructions: z.string().max(100_000).default(''),
  brain: brain.default('claude'),
  model: z.string().max(100).optional(),
  effort: effort.optional(),
  approvals: approvals.optional(),
  connectors: z.array(z.string().max(64)).max(100).optional(),
  matrixBotId: z.string().max(200).optional(),
  avatar: z
    .string()
    .max(8 * 1024 * 1024)
    .nullable()
    .optional(),
  hello: z.boolean().optional(),
})
const updateAgentSchema = createAgentSchema
  .omit({ hello: true })
  .partial()
  .extend({
    name: z.string().trim().min(1, 'The agent needs a name.').max(AGENT_NAME_MAX).optional(),
    description: z.string().max(300).optional(),
    instructions: z.string().max(100_000).optional(),
    brain: brain.optional(),
    matrixBotId: z.string().max(200).nullable().optional(),
    ringtone: ringtone.nullable().optional(),
  })

const orderSchema = z.object({ order: z.array(z.string().max(64)).max(1000) })

export function agentRoutes(api: Hono, s: Services) {
  const detail = (id: string): AgentDetail => {
    const agent = agentOr404(s, id)
    let matrix: AgentDetail['matrix'] = null
    try {
      matrix = s.matrix.status(id)
    } catch (e) {
      log.warn('matrix status failed', e)
    }
    return { agent, instructions: s.agents.readInstructions(id), matrix }
  }

  api.get('/agents', (c) => c.json(s.agents.list()))
  api.post('/agents', async (c) => c.json(await s.agents.create(await json(c.req, createAgentSchema)), 201))
  api.patch('/agents', async (c) => c.json(s.agents.order((await json(c.req, orderSchema)).order)))
  api.get('/agents/:id', (c) => c.json(detail(c.req.param('id'))))
  api.patch('/agents/:id', async (c) => {
    agentOr404(s, c.req.param('id'))
    const patch = await json(c.req, updateAgentSchema)
    await s.agents.update(c.req.param('id'), patch, { by: 'owner' })
    return c.json(detail(c.req.param('id')))
  })
  api.get('/agents/:id/avatars', (c) => c.json(s.agents.avatars(agentOr404(s, c.req.param('id')).id)))
  api.delete('/agents/:id', async (c) => {
    agentOr404(s, c.req.param('id'))
    await s.agents.remove(c.req.param('id'))
    return c.json({ ok: true })
  })
}
