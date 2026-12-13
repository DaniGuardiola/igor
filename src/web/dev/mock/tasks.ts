// Background tasks: the runs of schedules and watches, and helpers.
import type { Hono } from 'hono'
import type { Agent, Message, TaskRun, Thread } from '../../../shared/types'
import { agentById, agents } from './agents'
import { schedules, watches } from './plans'
import { ago, appEvent, nid } from './state'
import { BRIEFING, called, message, text } from './talk'
import { run } from './threads'

const DAY = 24 * 60
const DONE: TaskRun = { status: 'done', waitingFor: null, error: null, sentToUser: true, acted: false, startedAt: null, endedAt: null }

/** one that began `min` minutes ago and took `took` */
function task(id: string, title: string, from: Thread['from'], min: number, over: Partial<TaskRun> = {}, took = 1): Thread {
  const going = over.status === 'running' || over.status === 'waiting'
  const lastRun = { ...DONE, startedAt: over.status === 'waiting' ? null : ago(min), endedAt: going ? null : ago(min - took), ...over }
  return {
    id,
    agentId: 'a-juniper',
    kind: 'task',
    title,
    parentThreadId: from?.kind === 'helper' ? 't-juniper' : null,
    status: lastRun.status === 'running' ? 'running' : lastRun.status === 'error' ? 'error' : 'idle',
    unread: 0,
    working: 0,
    quiet: false,
    last: null,
    from,
    lastRun,
    createdAt: ago(min),
    updatedAt: lastRun.endedAt ?? ago(0),
  }
}
const SILENT = { sentToUser: false }
const SIGNED_OUT = { status: 'error', error: 'Claude is signed out.', sentToUser: false } as const

const seed = (): Thread[] => [
  task('tt-flights', 'Compare flights to Lisbon for January', { kind: 'helper', id: null }, 3, { status: 'running', sentToUser: false }),
  task('tt-parcel', 'The parcel from the bookshop', { kind: 'watch', id: 'w3' }, 6, { status: 'waiting', waitingFor: 'Claude', sentToUser: false }),
  // ten mornings of one schedule
  ...Array.from({ length: 10 }, (_, i) => task(`tt-s1-${i}`, 'Morning briefing', { kind: 'schedule', id: 's1' }, 9 * 60 + i * DAY, i === 3 ? SIGNED_OUT : i % 4 === 1 ? SILENT : {})),
  task('tt-s4', 'What left the bank account', { kind: 'schedule', id: 's4' }, 2 * DAY, { status: 'error', error: 'The bank consent expired on 2 Dec.', sentToUser: false }),
  task('tt-school-1', 'A mail from the school', { kind: 'watch', id: 'w2' }, DAY + 200),
  task('tt-hotel', 'Find a hotel near the venue', { kind: 'helper', id: null }, 25 * 60 - 3, SILENT, 4),
  task('tt-insurance', 'Look for cheaper car insurance', { kind: 'helper', id: null }, 3 * DAY, { status: 'stopped', sentToUser: false }),
  task('tt-school-0', 'A mail from the school', { kind: 'watch', id: 'w2' }, 6 * DAY),
]

export let tasks: Thread[] = []
export function resetTasks() {
  tasks = seed()
}
export const taskById = (id: string) => tasks.find((t) => t.id === id)

const HEADER = { schedule: '[recurring schedule]', watch: '[watch fired]', helper: null }
const briefOf = (t: Thread) =>
  (t.from?.kind === 'schedule' ? schedules.find((s) => s.id === t.from!.id)?.task : t.from?.kind === 'watch' ? watches.find((w) => w.id === t.from!.id)?.task : null) ??
  `${t.title}. Bring back two or three choices with prices, and say which one you would take.`

/** what's in its own chat */
export function taskTalk(t: Thread): Message[] {
  const r = t.lastRun!
  const at = t.createdAt
  const source = t.from!.kind === 'helper' ? 'agent' : t.from!.kind
  const brief = message(t.id, { id: `${t.id}-0`, role: 'user', source, createdAt: at, parts: [text(briefOf(t))], context: HEADER[t.from!.kind] })
  const answer = (parts: Message['parts']) => message(t.id, { id: `${t.id}-1`, role: 'assistant', source, runId: `r-${t.id}`, createdAt: r.endedAt ?? at, parts })
  const note = (words: string) => ({ type: 'text', text: words, private: true }) as const
  const looked = [called('calendar_list_events', { day: 'today' }, '2 events'), called('mail_search', { query: 'is:unread newer_than:1d' }, '14 unread, 2 important')]
  if (r.status === 'waiting' || r.status === 'running') return [brief]
  if (r.status === 'stopped') return [brief, answer([...looked.slice(1), note('Two offers so far; the third site is slow.')])]
  if (r.status === 'error')
    return [
      brief,
      message(t.id, {
        id: `${t.id}-1`,
        role: 'system',
        source: 'system',
        createdAt: r.endedAt ?? at,
        parts: [
          { type: 'text', text: r.error!, problem: true },
          r.error === SIGNED_OUT.error
            ? { type: 'action', action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' }
            : { type: 'action', action: 'open_connector', target: 'bank', title: 'Connect the bank again' },
        ],
      }),
    ]
  if (t.from!.kind === 'helper')
    return [brief, answer([...looked.slice(1), text('**Casa do Jardim**, $96 a night, quiet courtyard, 6 min on foot. Second choice: Hotel Alto, $110, on a busier street.')])]
  if (!r.sentToUser) return [brief, answer([...looked, note('Nothing that needs Sam today, so no message.')])]
  return [brief, answer([...looked, called('send_to_user', {}, 'Sent'), note('Sent.')])]
}

/** what one that is over sent */
export function taskSent(t: Thread): Message[] {
  const r = t.lastRun!
  if (!r.sentToUser || !r.endedAt) return []
  const school = [
    text('The school wrote: no classes on the 22nd. It’s in your calendar.'),
    { type: 'file', fileId: 'f-contract', name: 'School calendar.pdf', mime: 'application/pdf', size: 1_240 },
    { type: 'file', fileId: 'f-map', name: 'map.webp', mime: 'image/webp', size: 87_366 },
  ] satisfies Message['parts']
  return [message('t-juniper', { id: `${t.id}-sent`, role: 'assistant', runId: `r-${t.id}`, taskId: t.id, createdAt: r.endedAt, parts: t.from!.kind === 'watch' ? school : [text(BRIEFING)] })]
}

/** a new one, and what it does (threads.ts) */
export function startTask(agent: Agent, title: string, from: NonNullable<Thread['from']>): Thread {
  const t: Thread = { ...task(nid('tt-'), title, from, 0, { status: 'running', sentToUser: false }), agentId: agent.id, createdAt: new Date().toISOString() }
  tasks.unshift(t)
  void run(t.id, agent, briefOf(t))
  return t
}
export const taskChanged = (t: Thread) => appEvent({ type: 'thread.changed', threadId: t.id, agentId: t.agentId })

export function taskRoutes(app: Hono) {
  app.get('/api/agents/:id/tasks', (c) => {
    const mine = tasks.filter((t) => t.agentId === c.req.param('id'))
    const of = c.req.query('of')
    if (of) return c.json(mine.filter((t) => t.from?.id === of).slice(0, 20))
    // every helper, and the newest run of each schedule and watch
    const seen = new Set<string>()
    return c.json(mine.filter((t) => !t.from?.id || (!seen.has(t.from.id) && seen.add(t.from.id))))
  })
  app.post('/api/threads/:id/retry', (c) => {
    const agent = agents.find((a) => a.mainThreadId === c.req.param('id'))
    if (agent) return (void run(agent.mainThreadId, agent, 'Try again'), c.json({ ok: true }))
    const t = taskById(c.req.param('id'))
    if (!t) return c.json({ error: 'Thread not found.' }, 404)
    if (t.lastRun?.status !== 'error' && t.lastRun?.status !== 'stopped') return c.json({ error: 'It’s still going.' }, 409)
    void run(t.id, agentById(t.agentId) ?? agents[0]!, briefOf(t))
    return c.json({ ok: true })
  })
}
