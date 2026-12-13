// Finding what was said, in every assistant's chat, and what they keep track of.
import type { Hono } from 'hono'
import type { SearchResult } from '@shared/types'
import { listMemory } from '../../memory'
import { schedulerStore } from '../../scheduler/scheduler'
import type { Services } from '../../services'
import { findThings } from '../../things'

export function searchRoutes(api: Hono, s: Services) {
  api.get('/search', (c) => {
    const q = (c.req.query('q') ?? '').trim().slice(0, 100)
    if (q.length < 2) return c.json({ things: [], messages: [] } satisfies SearchResult)
    const after = c.req.query('after')
    const all = s.agents.list().map((agent) => ({
      agent,
      schedules: schedulerStore.listSchedules(agent.id),
      watches: schedulerStore.listWatches(agent.id),
      todos: schedulerStore.listTodos(agent.id),
      tasks: s.threads.listTasks(agent.id),
      notes: listMemory(agent, q),
    }))
    return c.json({ things: after ? [] : findThings(q, all), messages: s.threads.search(q, after) } satisfies SearchResult)
  })
}
