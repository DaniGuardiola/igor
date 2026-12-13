// Schedules, watches and todos, as long as assistants really write them.
import type { Hono } from 'hono'
import type { NewTodo, TodoPatch } from '../../../shared/api'
import type { Schedule, Todo, Watch } from '../../../shared/types'
import { cleanDue, nextCronRun } from '../../../server/scheduler/time'
import { describeWhen } from '../../../shared/rhythm'
import { agentById } from './agents'
import { profile } from './settings'
import { ago, ahead, appEvent, day, nid } from './state'
import { startTask, tasks } from './tasks'

const DAY = 24 * 60
const zone = () => profile()?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
const nextTime = (s: Schedule) => (s.recurring ? nextCronRun(s.when, zone(), new Date())!.toISOString() : s.when)

const schedule = (s: Pick<Schedule, 'id' | 'title' | 'task' | 'when'> & Partial<Schedule>): Schedule => ({
  agentId: 'a-juniper',
  recurring: true,
  rhythm: s.recurring === false ? '' : describeWhen(s.when),
  paused: false,
  nextRunAt: null,
  lastRunAt: null,
  enabled: true,
  createdAt: ago(3 * DAY),
  ...s,
})

const scheduleSeed: Schedule[] = [
  schedule({
    id: 's1',
    title: 'Morning briefing',
    task: 'Morning briefing for Sam. Look at today’s calendar (calendar_list_events, Europe/Lisbon), the unread mail since yesterday 18:00 (skip newsletters and receipts) and the weather in Lisbon. Send one message with send_to_user: the day’s events with times, at most three mails that need an answer with who and what, and the weather only if it changes plans. Also say what is due today from the todo list, and mention birthdays from the calendar the day before, so that there is time to buy something. Sam’s words: “keep it short, no bullet salad”. If there is nothing worth a message, stay silent and don’t say that there was nothing.',
    when: '0 8 * * 1-5',
    lastRunAt: ago(9 * 60),
  }),
  schedule({
    id: 's2',
    title: 'Call the plumber',
    task: 'Remind Sam to call the plumber (José Almeida, +351 900 000 000) about the leak under the kitchen sink. He said he is free after 17:00. If Sam hasn’t said it is done two hours later, remind once more and then stop.',
    when: ahead(20 * 60),
    recurring: false,
    createdAt: ago(30),
  }),
  // made before schedules had titles: its first words
  schedule({
    id: 's3',
    title: 'Every Sunday evening look at the week ahead and tell Sam ab…',
    task: 'Every Sunday evening look at the week ahead and tell Sam about clashes, early starts and anything that needs booking.',
    when: '0 19 * * 0',
    createdAt: ago(60 * DAY),
  }),
  schedule({
    id: 's4',
    title: 'What left the bank account',
    task: 'Look at the bank account (bank_transactions, the last seven days) and tell Sam what is new: subscriptions that went up, anything over $100, and anything charged twice. One short message.',
    when: '30 9 * * 1',
    paused: true,
    lastRunAt: ago(2 * DAY),
  }),
]

const watch = (w: Pick<Watch, 'id' | 'source' | 'description' | 'task'> & Partial<Watch>): Watch => ({
  agentId: 'a-juniper',
  match: {},
  onTimeout: null,
  expiresAt: null,
  repeat: false,
  lastFiredAt: null,
  status: 'active',
  createdAt: ago(90),
  ...w,
})

const watchSeed: Watch[] = [
  watch({
    id: 'w1',
    source: 'mail',
    description: 'The refund confirmation for the headphones',
    match: { from: 'shop@example.com' },
    task: 'Tell Sam that the refund for the headphones ($89, ordered on 12 Nov) has been confirmed, and when the money arrives.',
    onTimeout: 'Ask the shop’s support where the refund is.',
    expiresAt: ahead(5 * DAY),
  }),
  watch({
    id: 'w2',
    source: 'mail',
    description: 'A mail from the school',
    match: { from: 'school.example.org' },
    task: 'Whenever the school writes, add the dates to Sam’s calendar and say in one line what it is about.',
    repeat: true,
    lastFiredAt: ago(DAY + 200),
    createdAt: ago(40 * DAY),
  }),
  watch({ id: 'w3', source: 'beeper', description: 'The parcel from the bookshop', task: 'Tell Sam where the parcel is and until when.', status: 'fired', lastFiredAt: ago(6) }),
]

const todo = (t: Pick<Todo, 'id' | 'text'> & Partial<Todo>): Todo => ({ agentId: 'a-juniper', due: null, done: false, createdAt: ago(2 * DAY), doneAt: null, ...t })
const todoSeed = (): Todo[] => [
  todo({ id: 'td2', text: 'Renew the bank consent', due: day(-2) }),
  todo({ id: 'td1', text: 'Send the meter reading to the landlord', due: day(0) }),
  todo({ id: 'td5', text: 'Pick up the parcel on Harbour Street (code 4821)', due: `${day(0)}T18:00` }),
  todo({ id: 'td6', text: 'Say yes to the new phone plan', due: day(4) }),
  todo({ id: 'td4', text: 'Ask Jordan for the spare key, and whether the one for the cellar still works after the lock was changed in October' }),
  todo({ id: 'td3', text: 'Book the car inspection', done: true, doneAt: ago(120) }),
  todo({ id: 'td7', text: 'Buy a birthday card for Riley', due: day(-5), done: true, doneAt: ago(5 * DAY) }),
]

/** deleted ones stay, off, so that a delete can be undone */
export let schedules: Schedule[] = []
export let watches: Watch[] = []
let todos: Todo[] = []

export function resetPlans() {
  schedules = scheduleSeed.map((s) => ({ ...s, nextRunAt: s.paused ? null : nextTime(s) }))
  watches = structuredClone(watchSeed)
  todos = todoSeed()
}

export const plansOf = (agentId: string) => {
  const mine = <T extends { agentId: string }>(list: T[]) => list.filter((x) => x.agentId === agentId)
  return { schedules: mine(schedules).filter((s) => s.enabled), watches: mine(watches).filter((w) => w.status === 'active'), todos: mine(todos).filter((t) => !t.done) }
}

const isDue = (due: unknown) => due === undefined || due === null || (typeof due === 'string' && cleanDue(due, zone()) !== null)
const isText = (text: unknown) => typeof text === 'string' && !!text.trim() && text.trim().length <= 500

export function planRoutes(app: Hono) {
  const changed = (agentId: string) => appEvent({ type: 'thread.changed', threadId: agentById(agentId)?.mainThreadId ?? '', agentId })
  // none of a deleted assistant
  const live = () => schedules.filter((s) => agentById(s.agentId))
  const scheduleById = (id: string) => live().find((s) => s.id === id)
  const begin = (s: Schedule) => {
    s.lastRunAt = new Date().toISOString()
    return startTask(agentById(s.agentId)!, s.title, { kind: 'schedule', id: s.id }).id
  }
  setInterval(() => {
    for (const s of live()) {
      if (!s.nextRunAt || Date.parse(s.nextRunAt) > Date.now()) continue
      Object.assign(s, s.recurring ? { nextRunAt: nextTime(s) } : { nextRunAt: null, enabled: false })
      begin(s)
      changed(s.agentId)
    }
  }, 1000).unref()
  /** a schedule's time has come, or a watch's news: POST /__mock/due/s1, /__mock/due/w2 */
  app.post('/__mock/due/:id', (c) => {
    const s = scheduleById(c.req.param('id'))
    if (s?.enabled) s.nextRunAt = new Date().toISOString()
    const w = watches.find((x) => x.id === c.req.param('id') && x.status === 'active')
    if (w) {
      Object.assign(w, { lastFiredAt: new Date().toISOString(), status: w.repeat ? 'active' : 'fired' })
      startTask(agentById(w.agentId)!, w.description, { kind: 'watch', id: w.id })
      changed(w.agentId)
    }
    return c.json({ ok: !!(s || w) })
  })

  const listed = (agentId: string) => schedules.filter((s) => s.agentId === agentId && s.enabled).sort((a, b) => (a.nextRunAt ?? '9').localeCompare(b.nextRunAt ?? '9'))
  app.get('/api/agents/:id/schedules', (c) => c.json(listed(c.req.param('id'))))
  app.get('/api/agents/:id/watches', (c) => c.json(watches.filter((w) => w.agentId === c.req.param('id') && w.status === 'active')))
  app.get('/api/agents/:id/todos', (c) => c.json(todos.filter((t) => t.agentId === c.req.param('id')).sort((a, b) => Number(a.done) - Number(b.done) || (a.due ?? '9').localeCompare(b.due ?? '9'))))

  app.delete('/api/schedules/:id', (c) => {
    const s = scheduleById(c.req.param('id'))
    if (!s) return c.json({ error: 'Schedule not found.' }, 404)
    Object.assign(s, { enabled: false, nextRunAt: null })
    changed(s.agentId)
    return c.json({ ok: true })
  })
  app.patch('/api/schedules/:id', async (c) => {
    const s = scheduleById(c.req.param('id'))
    if (!s) return c.json({ error: 'Schedule not found.' }, 404)
    const { on } = (await c.req.json()) as { on: boolean }
    if (!s.recurring && Date.parse(s.when) < Date.now() && (on || (!s.enabled && !s.paused))) return c.json({ error: 'That time has passed.' }, 409)
    Object.assign(s, { paused: !on, enabled: true, nextRunAt: on ? nextTime(s) : null })
    changed(s.agentId)
    return c.json(s)
  })
  app.post('/api/schedules/:id/run', (c) => {
    const s = scheduleById(c.req.param('id'))
    if (!s?.enabled) return c.json({ error: 'Schedule not found.' }, 404)
    if (tasks.some((t) => t.from?.id === s.id && (t.lastRun?.status === 'running' || t.lastRun?.status === 'waiting'))) return c.json({ error: 'It’s running already.' }, 409)
    const threadId = begin(s)
    changed(s.agentId)
    return c.json({ threadId })
  })

  app.on(['PATCH', 'DELETE'], '/api/watches/:id', (c) => {
    const w = watches.find((x) => x.id === c.req.param('id'))
    if (!w) return c.json({ error: 'Watch not found.' }, 404)
    if (c.req.method === 'PATCH' && (w.status === 'fired' || w.status === 'expired')) return c.json({ error: 'That time has passed.' }, 409)
    w.status = c.req.method === 'PATCH' ? 'active' : 'cancelled'
    changed(w.agentId)
    return c.json(c.req.method === 'PATCH' ? w : { ok: true })
  })

  app.post('/api/agents/:id/todos', async (c) => {
    const { id, text, due } = (await c.req.json()) as NewTodo
    const before = todos.find((t) => t.id === id)
    if (before) return c.json(before)
    if (!isText(text)) return c.json({ error: 'A todo has 1 to 500 characters.' }, 400)
    if (!isDue(due)) return c.json({ error: 'That isn’t a date.' }, 400)
    const t = todo({ id: id ?? nid('td'), agentId: c.req.param('id'), text: text.trim(), due: due ?? null, createdAt: new Date().toISOString() })
    todos.push(t)
    changed(t.agentId)
    return c.json(t, 201)
  })
  app.patch('/api/todos/:id', async (c) => {
    const patch = (await c.req.json()) as TodoPatch
    const t = todos.find((x) => x.id === c.req.param('id'))
    if (!t) return c.json({ error: 'Todo not found.' }, 404)
    if (!isDue(patch.due)) return c.json({ error: 'That isn’t a date.' }, 400)
    if (patch.text !== undefined && !isText(patch.text)) return c.json({ error: 'A todo has 1 to 500 characters.' }, 400)
    Object.assign(t, patch)
    t.text = t.text.trim()
    t.doneAt = t.done ? (t.doneAt ?? new Date().toISOString()) : null
    changed(t.agentId)
    return c.json(t)
  })
  app.delete('/api/todos/:id', (c) => {
    const t = todos.find((x) => x.id === c.req.param('id'))
    if (!t) return c.json({ error: 'Todo not found.' }, 404)
    todos = todos.filter((x) => x !== t)
    changed(t.agentId)
    return c.json({ ok: true })
  })
}
