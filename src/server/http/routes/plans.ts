// What is planned: schedules, watches and todos.
import type { Hono } from 'hono'
import { z } from 'zod'
import { bus } from '../../bus'
import { ownerTimezone } from '../../owner'
import { runNow, schedulerStore } from '../../scheduler/scheduler'
import { cleanDue } from '../../scheduler/time'
import type { Services } from '../../services'
import { agentOr404, HttpError, json, madeId, notFound } from './common'

const text = z.string().trim().min(1, 'A todo has 1 to 500 characters.').max(500, 'A todo has 1 to 500 characters.')
const due = z
  .string()
  .refine((d) => cleanDue(d, ownerTimezone()), 'That isn’t a date.')
  .transform((d) => cleanDue(d, ownerTimezone()))
  .nullish()

export function planRoutes(api: Hono, s: Services) {
  const plansChanged = (agentId: string) => {
    const a = s.agents.get(agentId)
    if (a) bus.publish({ type: 'thread.changed', threadId: a.mainThreadId, agentId })
  }
  api.get('/agents/:id/schedules', (c) => c.json(schedulerStore.listSchedules(agentOr404(s, c.req.param('id')).id)))
  api.get('/agents/:id/watches', (c) => c.json(schedulerStore.listWatches(agentOr404(s, c.req.param('id')).id)))
  api.get('/agents/:id/todos', (c) => c.json(schedulerStore.listTodos(agentOr404(s, c.req.param('id')).id, true)))
  api.delete('/schedules/:id', (c) => {
    const r = schedulerStore.getSchedule(c.req.param('id'))
    if (!r) throw notFound('Schedule')
    if (schedulerStore.cancelSchedule(r.id)) plansChanged(r.agentId)
    return c.json({ ok: true })
  })
  api.patch('/schedules/:id', async (c) => {
    const { on } = await json(c.req, z.object({ on: z.boolean() }))
    const r = schedulerStore.getSchedule(c.req.param('id'))
    if (!r) throw notFound('Schedule')
    if (!schedulerStore.setScheduleOn(r.id, on)) throw new HttpError(409, 'That time has passed.')
    plansChanged(r.agentId)
    return c.json(schedulerStore.getSchedule(r.id))
  })
  api.post('/schedules/:id/run', async (c) => {
    const r = schedulerStore.getSchedule(c.req.param('id'))
    if (!r?.enabled) throw notFound('Schedule')
    const threadId = await runNow(s, r)
    if (!threadId) throw new HttpError(409, 'It’s running already.')
    plansChanged(r.agentId)
    return c.json({ threadId })
  })
  api.delete('/watches/:id', (c) => {
    const w = schedulerStore.getWatch(c.req.param('id'))
    if (!w) throw notFound('Watch')
    if (schedulerStore.cancelWatch(w.id)) plansChanged(w.agentId)
    return c.json({ ok: true })
  })
  api.patch('/watches/:id', async (c) => {
    await json(c.req, z.object({ on: z.literal(true) }))
    const w = schedulerStore.getWatch(c.req.param('id'))
    if (!w) throw notFound('Watch')
    if (w.status !== 'active' && !schedulerStore.restoreWatch(w.id)) throw new HttpError(409, 'That time has passed.')
    s.connectors.watchingAgain()
    plansChanged(w.agentId)
    return c.json(schedulerStore.getWatch(w.id))
  })
  api.post('/agents/:id/todos', async (c) => {
    const agent = agentOr404(s, c.req.param('id'))
    const todo = await json(c.req, z.object({ id: madeId.optional(), text, due }))
    const before = todo.id && schedulerStore.getTodo(todo.id)
    if (before) return c.json(before)
    const added = schedulerStore.addTodo(agent.id, todo)
    plansChanged(agent.id)
    return c.json(added, 201)
  })
  api.patch('/todos/:id', async (c) => {
    const todo = schedulerStore.updateTodo(c.req.param('id'), await json(c.req, z.object({ text: text.optional(), due, done: z.boolean().optional() })))
    if (!todo) throw notFound('Todo')
    plansChanged(todo.agentId)
    return c.json(todo)
  })
  api.delete('/todos/:id', (c) => {
    const todo = schedulerStore.getTodo(c.req.param('id'))
    if (!todo) throw notFound('Todo')
    schedulerStore.deleteTodo(todo.id)
    plansChanged(todo.agentId)
    return c.json({ ok: true })
  })
}
