// What the assistants remember: sixty notes, as after a year.
import type { Hono } from 'hono'
import type { ChangedMeanwhile, NewMemoryFile } from '../../../shared/api'
import type { MemoryFile } from '../../../shared/types'
import { agentById } from './agents'
import { ABOUT } from './settings'
import { ago, appEvent } from './state'

interface Note {
  file: MemoryFile
  content: string
}

const slug = (title: string) =>
  title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '') || 'note'

const lineWith = (content: string, words: string) => {
  const lines = content
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.replace(/^- /, ''))
  return lines.find((l) => l.toLowerCase().includes(words)) ?? lines[0] ?? ''
}

export function note(path: string, content: string, updatedAt = new Date().toISOString()): Note {
  const title = content.match(/^#\s+(.+)$/m)?.[1] ?? path.split('/').pop()!.replace(/\.md$/, '')
  return { file: { path, scope: path.startsWith('shared/') ? 'shared' : 'agent', title, line: lineWith(content, ''), size: new TextEncoder().encode(content).length, updatedAt }, content }
}

const SHARED: [string, string][] = [
  ['Home', 'Two keys: one at Jordan’s, one in the drawer. The boiler is serviced every October.'],
  ['People', '- Riley: partner in crime, calls on Sundays\n- Jordan: neighbour, has the spare key\n- José Almeida: the plumber, free after 17:00'],
  ['Bank', 'Rent leaves on the 1st, electricity on the 5th. Anything over $100 is worth a message.'],
]
const JUNIPER: [string, string][] = [
  ['Travel preferences', '- Aisle seat\n- No red-eyes\n- Quiet hotels, with a window that opens'],
  ['Bills and where they go', 'Electricity → Finance/<year>\nWater comes on paper, every two months.'],
  ['The dentist', 'Bright Smile Dental, 12 Main Street. Twice a year, in June and December. They want the X-rays brought along.'],
  ['Birthdays', 'Riley: 14 March. Jordan: 2 August, likes plants.'],
  ['Restaurants Sam liked', 'Corner Bistro (terrace, heated), Harbour Kitchen (counter only, no bookings).'],
]
/** what nobody looks at twice, so that there's something to search in */
const TOPICS = ['Parcel', 'Trip', 'Invoice', 'Doctor', 'School', 'Car', 'Garden', 'Phone', 'Insurance', 'Recipe', 'Concert', 'Repair', 'Gift']
const PLACES = ['Porto', 'Madrid', 'Harbour Street', 'the office', 'the cellar']

const seed = (): Note[] => [
  note('shared/USER.md', ABOUT, ago(60 * 24)),
  ...SHARED.map(([t, body], i) => note(`shared/memory/${slug(t)}.md`, `# ${t}\n\n${body}\n`, ago(60 * 24 * (3 + i * 9)))),
  ...JUNIPER.map(([t, body], i) => note(`agents/juniper/memory/${slug(t)}.md`, `# ${t}\n\n${body}\n`, ago(60 * (5 + i * 30)))),
  ...Array.from({ length: 51 }, (_, i) => {
    const [topic, place] = [TOPICS[i % TOPICS.length]!, PLACES[i % PLACES.length]!]
    return note(
      `agents/juniper/memory/${slug(topic)}-${i}.md`,
      `# ${topic}: ${place}\n\nSam asked about this ${i + 2} days ago. It was sorted out by mail, reference ${4000 + i * 37}.\n`,
      ago(60 * 24 * (2 + i * 6)),
    )
  }),
]

export let memory = new Map<string, Note>()

export function resetMemory(fresh: boolean) {
  memory = new Map(fresh ? [] : seed().map((m) => [m.file.path, m]))
}

/** the folder of an assistant's notes */
const folderOf = (agentId: string) => `agents/${agentById(agentId)?.slug ?? ''}/memory/`

/** the shared ones and their own, with this in them */
export const notesOf = (agentId: string | undefined, query: string) =>
  [...memory.values()]
    .filter((m) => (m.file.scope === 'shared' || (agentId && m.file.path.startsWith(folderOf(agentId)))) && m.content.toLowerCase().includes(query.toLowerCase()))
    .map((m) => ({ ...m.file, line: lineWith(m.content, query.toLowerCase()) }))

export function memoryRoutes(app: Hono) {
  /** An assistant writes in a note meanwhile (?path=, or “About you”): POST /__mock/remember?text=… */
  app.post('/__mock/remember', (c) => {
    const { path = 'shared/USER.md', text = 'Doesn’t like mornings.' } = c.req.query()
    memory.set(path, note(path, `${memory.get(path)?.content.trimEnd() ?? ''}\n${text}\n`))
    if (path === 'shared/USER.md') appEvent({ type: 'profile.changed' })
    return c.json({ ok: true })
  })
  app.get('/api/memory', (c) => {
    const { agentId, q } = c.req.query()
    return c.json(notesOf(agentId, q ?? ''))
  })
  app.get('/api/memory/file', (c) => {
    const m = memory.get(c.req.query('path') ?? '')
    return m ? c.json({ path: m.file.path, content: m.content }) : c.json({ error: 'No such note.' }, 404)
  })
  app.post('/api/memory/file', async (c) => {
    const { title, text = '', scope, agentId } = (await c.req.json()) as NewMemoryFile
    const folder = scope === 'shared' ? 'shared/memory/' : folderOf(agentId ?? '')
    let path = `${folder}${slug(title)}.md`
    for (let i = 2; memory.has(path); i++) path = `${folder}${slug(title)}-${i}.md`
    const m = note(path, `# ${title.trim()}\n\n${text}`)
    memory.set(path, m)
    return c.json(m.file, 201)
  })
  app.put('/api/memory/file', async (c) => {
    const { path, content, was } = (await c.req.json()) as { path: string; content: string; was?: string }
    const there = memory.get(path)?.content ?? ''
    if (was !== undefined && was.trimEnd() !== there.trimEnd()) return c.json({ error: 'Somebody changed this meanwhile.', content: there } satisfies ChangedMeanwhile, 409)
    const m = note(path, content)
    memory.set(path, m)
    return c.json(m.file)
  })
  app.delete('/api/memory/file', (c) => {
    memory.delete(c.req.query('path') ?? '')
    return c.json({ ok: true })
  })
}
