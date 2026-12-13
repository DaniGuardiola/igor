// Finding what igor has by its name: what's planned, todos, errands and notes. What was said is in threads.search.
import type { Agent, FoundThing, MemoryFile, Schedule, Thread, Todo, Watch } from '@shared/types'
import { excerpt, searchWords } from './threads/visible'

const MOST = 20

/** what one assistant has; `notes` have the words in them already (memory.ts) */
export interface Has {
  agent: Pick<Agent, 'id' | 'slug'>
  schedules: Schedule[]
  watches: Watch[]
  todos: Todo[]
  tasks: Thread[]
  notes: MemoryFile[]
}

export function findThings(query: string, all: Has[]): FoundThing[] {
  const words = searchWords(query)
  if (!words.length) return []
  const has = (name: string) => excerpt(name, words) !== null
  const seen = new Set<string>()
  const found = all.flatMap(({ agent, schedules, watches, todos, tasks, notes }): FoundThing[] => {
    const at = `/a/${encodeURIComponent(agent.slug)}`
    const of = (kind: FoundThing['kind'], id: string, name: string, href: string): FoundThing => ({ kind, id, agentId: agent.id, name, href })
    const planned = new Set([...schedules, ...watches].map((p) => p.id))
    return [
      ...todos.filter((t) => has(t.text)).map((t) => of('todo', t.id, t.text, `${at}?panel=todos`)),
      ...schedules.filter((s) => has(s.title)).map((s) => of('schedule', s.id, s.title, `${at}?panel=later&open=${encodeURIComponent(s.id)}`)),
      ...watches.filter((w) => has(w.description)).map((w) => of('watch', w.id, w.description, `${at}?panel=later&open=${encodeURIComponent(w.id)}`)),
      // the runs of what's still planned are on its own page
      ...tasks.filter((t) => has(t.title) && !planned.has(t.from?.id ?? '')).map((t) => of('task', t.id, t.title, `${at}/t/${encodeURIComponent(t.id)}`)),
      // what's shared is everybody's: once is enough
      ...notes
        .filter((n) => !seen.has(n.path) && seen.add(n.path))
        .map((n) => of('note', n.path, n.title, n.path === 'shared/USER.md' ? '/settings/you' : `${at}/settings/memory?note=${encodeURIComponent(n.path)}`)),
    ]
  })
  // by name first, then the notes that only have it inside
  const inName = new Set(found.filter((f) => has(f.name)))
  return [...inName, ...found.filter((f) => !inName.has(f))].slice(0, MOST)
}
