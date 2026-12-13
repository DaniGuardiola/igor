// What the assistants remember.
import type { Hono } from 'hono'
import { z } from 'zod'
import { canonicalMemoryPath } from '../../agents/folder'
import { bus } from '../../bus'
import type { Services } from '../../services'
import { deleteMemory, listMemory, readMemory, writeMemory } from '../memory'
import { agentOr404, json, notFound } from './common'

export function memoryRoutes(api: Hono, s: Services) {
  /** file history credits edits from the memory editor and settings to "you" */
  const noteOwnerEdit = (rel: string) => {
    try {
      s.computer.panels?.history.note(
        [
          rel
            .split('/')
            .filter((x) => x && x !== '.')
            .join('/'),
        ],
        'you',
      )
    } catch {}
  }
  api.get('/memory', (c) => {
    const agentId = c.req.query('agentId')
    return c.json(listMemory(agentId ? agentOr404(s, agentId) : null))
  })
  api.get('/memory/file', (c) => {
    const p = c.req.query('path') ?? ''
    const content = readMemory(p)
    if (content === null) throw notFound('Memory file')
    return c.json({ path: p, content })
  })
  api.put('/memory/file', async (c) => {
    const body = await json(c.req, z.object({ path: z.string().max(500), content: z.string().max(600_000) }))
    // a new note named after the agent's slug goes to its folder (they differ after a rename)
    const file = writeMemory(canonicalMemoryPath(body.path), body.content)
    noteOwnerEdit(file.path)
    if (file.path === 'shared/USER.md') bus.publish({ type: 'profile.changed' }) // the profile's "about"
    return c.json(file)
  })
  api.delete('/memory/file', (c) => {
    const p = c.req.query('path') ?? ''
    if (!deleteMemory(p)) throw notFound('Memory file')
    noteOwnerEdit(p)
    if (p === 'shared/USER.md') bus.publish({ type: 'profile.changed' })
    return c.json({ ok: true })
  })
}
