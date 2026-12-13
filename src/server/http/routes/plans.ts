// What is planned: schedules, watches and todos.
import type { Hono } from 'hono'
import { z } from 'zod'
import { bus } from '../../bus'
import { schedulerStore } from '../../scheduler/scheduler'
import type { Services } from '../../services'
import { agentOr404, json, notFound } from './common'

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
  api.delete('/watches/:id', (c) => {
    const w = schedulerStore.getWatch(c.req.param('id'))
    if (!w) throw notFound('Watch')
    if (schedulerStore.cancelWatch(w.id)) plansChanged(w.agentId)
    return c.json({ ok: true })
  })
  api.patch('/todos/:id', async (c) => {
    const { done } = await json(c.req, z.object({ done: z.boolean() }))
    const todo = schedulerStore.setTodoDone(c.req.param('id'), done)
    if (!todo) throw notFound('Todo')
    plansChanged(todo.agentId)
    return c.json(todo)
  })
}
