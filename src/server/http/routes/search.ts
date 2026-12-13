// Finding what was said, in every assistant's chat.
import type { Hono } from 'hono'
import type { Services } from '../../services'

export function searchRoutes(api: Hono, s: Services) {
  api.get('/search', (c) => {
    const q = (c.req.query('q') ?? '').trim().slice(0, 100)
    return c.json(q.length < 2 ? [] : s.threads.search(q, c.req.query('after')))
  })
}
