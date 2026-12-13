// What the assistants remember.
import type { Hono } from 'hono'
import { z } from 'zod'
import type { ChangedMeanwhile } from '@shared/api'
import { canonicalMemoryPath } from '../../agents/folder'
import { bus } from '../../bus'
import type { Services } from '../../services'
import { createMemory, deleteMemory, listMemory, memoryDirs, memoryExists, readMemory, resolveMemoryPath, writeMemory } from '../../memory'
import { agentOr404, HttpError, json, notFound } from './common'

export function memoryRoutes(api: Hono, s: Services) {
  /** The owner did this: the history says so, and the profile's "about" is one of these files. */
  const changed = (rel: string) => {
    try {
      s.computer.panels?.history.note([rel], 'you')
    } catch {}
    if (rel === 'shared/USER.md') bus.publish({ type: 'profile.changed' })
  }
  const existing = (p: string) => {
    if (!memoryExists(p)) throw notFound('Memory file')
    return p
  }
  api.get('/memory', (c) => {
    const { agentId, q } = c.req.query()
    return c.json(listMemory(agentId ? agentOr404(s, agentId) : null, q))
  })
  api.get('/memory/file', (c) => {
    const p = resolveMemoryPath(c.req.query('path') ?? '').rel
    return c.json({ path: p, content: readMemory(existing(p)) })
  })
  api.put('/memory/file', async (c) => {
    const body = await json(c.req, z.object({ path: z.string().max(500), content: z.string().max(600_000), was: z.string().optional() }))
    // a note named after the agent's slug is in its folder (they differ after a rename)
    const p = resolveMemoryPath(canonicalMemoryPath(body.path)).rel
    const there = memoryExists(p) ? readMemory(p) : ''
    if (body.was !== undefined && body.was.trimEnd() !== there.trimEnd()) return c.json({ error: 'This note was changed meanwhile.', content: there } satisfies ChangedMeanwhile, 409)
    const file = writeMemory(p, body.content)
    changed(file.path)
    return c.json(file)
  })
  api.post('/memory/file', async (c) => {
    const body = await json(
      c.req,
      z.object({ title: z.string().trim().min(1, 'A note needs a title.').max(200), text: z.string().max(600_000).optional(), scope: z.enum(['shared', 'agent']), agentId: z.string().optional() }),
    )
    if (body.scope === 'agent' && !body.agentId) throw new HttpError(400, 'Whose note is it?')
    const file = createMemory(body.scope === 'agent' ? memoryDirs(agentOr404(s, body.agentId!)).agent : 'shared/memory', body.title, body.text)
    changed(file.path)
    return c.json(file, 201)
  })
  api.delete('/memory/file', (c) => {
    const p = resolveMemoryPath(c.req.query('path') ?? '').rel
    deleteMemory(existing(p))
    changed(p)
    return c.json({ ok: true })
  })
}
