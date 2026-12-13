// What the assistants remember.
import type { Hono } from 'hono'
import type { MemoryFile } from '../../../shared/types'
import { ABOUT } from './settings'
import { ago } from './state'

const seed = (): { file: MemoryFile; content: string }[] => [
  { file: { path: 'shared/USER.md', scope: 'shared', title: 'About Sam', size: 2140, updatedAt: ago(60 * 24) }, content: ABOUT },
  {
    file: { path: 'agents/juniper/memory/travel.md', scope: 'agent', title: 'Travel preferences', size: 812, updatedAt: ago(60 * 5) },
    content: '# Travel preferences\n\n- Aisle seat\n- No red-eyes\n',
  },
  { file: { path: 'agents/juniper/memory/finance.md', scope: 'agent', title: 'Bills and where they go', size: 1290, updatedAt: ago(60 * 30) }, content: '# Bills\n\nElectricity → Finance/<year>\n' },
]

export let memory = new Map<string, { file: MemoryFile; content: string }>()

export function resetMemory(fresh: boolean) {
  memory = new Map(seed().map((m) => [m.file.path, m]))
  if (fresh) memory.delete('shared/USER.md')
}

export function memoryRoutes(app: Hono) {
  app.get('/api/memory', (c) => c.json([...memory.values()].map((m) => m.file)))
  app.get('/api/memory/file', (c) => {
    const m = memory.get(c.req.query('path') ?? '')
    return m ? c.json({ path: m.file.path, content: m.content }) : c.json({ error: 'No such note.' }, 404)
  })
  app.put('/api/memory/file', async (c) => {
    const { path, content } = (await c.req.json()) as { path: string; content: string }
    const title = content.match(/^#\s+(.+)$/m)?.[1] ?? path.split('/').pop()!.replace(/\.md$/, '')
    const file = { path, scope: path.startsWith('shared/') ? ('shared' as const) : ('agent' as const), title, size: content.length, updatedAt: new Date().toISOString() }
    memory.set(path, { file, content })
    return c.json(file)
  })
  app.delete('/api/memory/file', (c) => {
    memory.delete(c.req.query('path') ?? '')
    return c.json({ ok: true })
  })
}
