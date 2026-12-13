// Schedules, watches and todos.
import type { Hono } from 'hono'
import type { Schedule, Todo, Watch } from '../../../shared/types'
import { ago, ahead } from './state'

const scheduleSeed: Schedule[] = [
  {
    id: 's1',
    agentId: 'a-juniper',
    task: 'Morning briefing: calendar, important mail, weather',
    when: '0 8 * * 1-5',
    recurring: true,
    nextRunAt: ahead(60 * 14),
    lastRunAt: ago(60 * 9),
    enabled: true,
    createdAt: ago(60 * 24 * 3),
  },
  { id: 's2', agentId: 'a-juniper', task: 'Remind Sam to call the plumber', when: ahead(60 * 20), recurring: false, nextRunAt: ahead(60 * 20), lastRunAt: null, enabled: true, createdAt: ago(30) },
]

const watchSeed: Watch[] = [
  {
    id: 'w1',
    agentId: 'a-juniper',
    source: 'mail',
    description: 'The refund confirmation for the headphones',
    match: {},
    task: 'Tell Sam',
    onTimeout: "Ask the shop's support",
    expiresAt: ahead(60 * 24 * 5),
    status: 'active',
    createdAt: ago(90),
  },
]

const todoSeed: Todo[] = [
  { id: 'td1', agentId: 'a-juniper', text: 'Send the meter reading to the landlord', due: ahead(60 * 30), done: false, createdAt: ago(60 * 5), doneAt: null },
  { id: 'td2', agentId: 'a-juniper', text: 'Renew the bank consent in Enable Banking', due: ago(60 * 4), done: false, createdAt: ago(60 * 24), doneAt: null },
  { id: 'td3', agentId: 'a-juniper', text: 'Book the car inspection', due: null, done: true, createdAt: ago(60 * 48), doneAt: ago(60 * 2) },
]

let schedules: Schedule[] = []
let watches: Watch[] = []
let todos: Todo[] = []

export function resetPlans() {
  schedules = structuredClone(scheduleSeed)
  watches = structuredClone(watchSeed)
  todos = structuredClone(todoSeed)
}

export function planRoutes(app: Hono) {
  app.get('/api/agents/:id/schedules', (c) => c.json(schedules.filter((s) => s.agentId === c.req.param('id'))))
  app.get('/api/agents/:id/watches', (c) => c.json(watches.filter((s) => s.agentId === c.req.param('id'))))
  app.get('/api/agents/:id/todos', (c) => c.json(todos.filter((s) => s.agentId === c.req.param('id'))))
  app.delete('/api/schedules/:id', (c) => ((schedules = schedules.filter((s) => s.id !== c.req.param('id'))), c.json({ ok: true })))
  app.delete('/api/watches/:id', (c) => ((watches = watches.filter((s) => s.id !== c.req.param('id'))), c.json({ ok: true })))
  app.patch('/api/todos/:id', async (c) => {
    const { done } = (await c.req.json()) as { done: boolean }
    const t = todos.find((x) => x.id === c.req.param('id'))
    if (!t) return c.json({ error: 'Gone.' }, 404)
    t.done = done
    t.doneAt = done ? new Date().toISOString() : null
    return c.json(t)
  })
}
