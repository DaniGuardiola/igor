import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { Agent, Thread } from '@shared/types'
import { getDb, openDb } from '../db'
import type { ConnectorEvent, Services } from '../services'
import type { ToolContext } from '../tools/types'
import { createScheduler, schedulerStore } from './scheduler'

const started: { agentId: string; title: string; task: string; from: Thread['from'] }[] = []
const WATCH: Record<string, ReturnType<Services['connectors']['watchable']>[number]['watch']> = {
  mail: { what: 'new email', match: { from: { in: ['fromAddress'], help: 'sender' } }, example: { from: 'ana@' } },
  beeper: { what: 'new chat message', match: { chat: { in: ['chatName'], help: 'chat name' } }, example: { chat: 'Mum' } },
}
/** connectors whose first watch was set */
const watched: string[] = []
let listener: ((e: ConnectorEvent) => void) | null = null
const s = {
  conversation: {
    startTask: async (agentId: string, o: { title: string; task: string; from: Thread['from'] }) => {
      started.push({ agentId, ...o })
      return 'thread-x'
    },
  },
  connectors: {
    watchable: (ids: string[]) => ids.filter((id) => WATCH[id]).map((id) => ({ id, watch: WATCH[id] })),
    // what there is of it is in the database by now
    watching: (id: string) => watched.push(schedulerStore.isWatched(id) ? id : `${id} too early`),
    onEvent: (fn: (e: ConnectorEvent) => void) => {
      listener = fn
      return () => (listener = null)
    },
  },
  agents: { get: () => agent },
} as unknown as Services

const agent = { id: 'ag1', name: 'Juniper', mainThreadId: 'main1', connectors: ['mail', 'drive', 'beeper'] } as unknown as Agent
const ctx = {} as ToolContext
const sched = createScheduler(s, { tickMs: 3600_000, batchQuietMs: 30, batchMaxMs: 100 })
const tool = (name: string) => sched.tools(agent).find((t) => t.name === name)!
const call = async (name: string, args: unknown) => {
  const r = await tool(name).run(args, ctx)
  return { text: (r.content[0] as { text: string }).text, isError: !!r.isError }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

before(() => {
  openDb(':memory:')
  getDb().prepare("INSERT INTO agent (id, slug, name, model, created_at) VALUES ('ag1', 'juniper', 'Juniper', 'm', '2026-01-01')").run()
  sched.start()
})
after(() => sched.stop())
beforeEach(() => {
  started.length = watched.length = 0
  getDb().exec("DELETE FROM schedule; DELETE FROM watch; DELETE FROM todo; DELETE FROM kv WHERE key LIKE 'watch.batch.%';")
})

test('one-off schedule fires once and is disabled', async () => {
  const r = await call('schedule', { task: 'Remind Sam to call the plumber (Juan, 600 123 456) about the leak.', when: '2099-01-01T09:00' })
  assert.equal(r.isError, false, r.text)
  assert.match(r.text, /^Scheduled s-/)
  const [row] = schedulerStore.listSchedules('ag1')
  assert.equal(row.recurring, false)
  getDb()
    .prepare('UPDATE schedule SET next_run_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 1000).toISOString(), row.id)
  await sched.tick()
  await sleep(5)
  assert.equal(started.length, 1)
  assert.deepEqual(started[0].from, { kind: 'schedule', id: row.id })
  assert.match(started[0].task, /plumber \(Juan, 600 123 456\)/)
  assert.match(started[0].task, /one-off schedule/)
  assert.doesNotMatch(started[0].task, /runs late/)
  assert.equal(schedulerStore.listSchedules('ag1').length, 0, 'disabled after firing')
  await sched.tick()
  assert.equal(started.length, 1, 'never fires twice')
})

test('recurring schedule advances; missed runs collapse; late runs say so', async () => {
  await call('schedule', { task: 'Send Sam the morning rundown: calendar, mail, todos.', when: '0 9 * * *' })
  const [row] = schedulerStore.listSchedules('ag1')
  assert.equal(row.recurring, true)
  getDb()
    .prepare('UPDATE schedule SET next_run_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 3 * 86400_000).toISOString(), row.id)
  await sched.tick()
  await sleep(5)
  assert.equal(started.length, 1, 'three missed days fire once')
  assert.match(started[0].task, /runs late/)
  const [after] = schedulerStore.listSchedules('ag1')
  assert.ok(Date.parse(after.nextRunAt!) > Date.now(), 'next run is in the future')
  assert.ok(after.lastRunAt)
})

test('schedule validation messages', async () => {
  assert.match((await call('schedule', { task: 'Check the thing for Sam please.', when: '*/5 * * * *' })).text, /every 15 minutes/)
  assert.match((await call('schedule', { task: 'Check the thing for Sam please.', when: '2001-01-01T09:00' })).text, /already passed/)
  assert.match((await call('schedule', { task: 'x', when: '2099-01-01T09:00' })).text, /in full/)
})

test('cancel_schedule only touches own schedules', async () => {
  await call('schedule', { task: 'Remind Sam about the dentist on Friday.', when: '2099-01-01T09:00' })
  const [row] = schedulerStore.listSchedules('ag1')
  assert.match((await call('list_schedules', {})).text, new RegExp(row.id))
  assert.match((await call('cancel_schedule', { id: 'nope' })).text, /No schedule/)
  assert.match((await call('cancel_schedule', { id: row.id })).text, /Cancelled/)
  assert.equal((await call('list_schedules', {})).text, 'No active schedules.')
})

test('watch fires once on a matching burst of events', async () => {
  const r = await call('watch', {
    source: 'beeper',
    description: "Mum's answer about Friday dinner",
    match: { chat: 'Mum' },
    task: 'Tell Sam what Mum says about Friday dinner at 21:00.',
  })
  assert.equal(r.isError, false, r.text)
  const ev = (text: string, chatName = 'Mum'): ConnectorEvent => ({ source: 'beeper', kind: 'message-received', summary: `Message from ${chatName}: ${text}`, data: { chatName, text } })
  listener!(ev('hey there', 'Pablo'))
  listener!(ev('Yes'))
  listener!(ev('21:00 is perfect'))
  await sleep(80)
  assert.equal(started.length, 1)
  assert.equal(started[0].from?.kind, 'watch')
  assert.match(started[0].task, /2 matching events/)
  assert.match(started[0].task, /21:00 is perfect/)
  assert.doesNotMatch(started[0].task, /hey there/)
  assert.match(started[0].task, /Friday dinner at 21:00/)
  listener!(ev('something else'))
  await sleep(60)
  assert.equal(started.length, 1, 'fired watches stay quiet')
  assert.equal(schedulerStore.listWatches('ag1').length, 0)
})

test('a matched batch survives a restart in the batching window and fires instead of timing out', async () => {
  await call('watch', {
    source: 'beeper',
    description: "Mum's answer about Friday",
    match: { chat: 'Mum' },
    task: 'Tell Sam what Mum says about Friday.',
    on_timeout: 'Tell Sam that Mum has not answered.',
  })
  listener!({ source: 'beeper', kind: 'message-received', summary: 'Message from Mum: sure', data: { chatName: 'Mum', text: 'sure' } })
  sched.stop() // igor restarts before the batch flushes; the connector checkpoint has already moved on
  await sleep(60)
  assert.equal(started.length, 0)
  getDb()
    .prepare('UPDATE watch SET expires_at = ?')
    .run(new Date(Date.now() - 1000).toISOString())
  const next = createScheduler(s, { tickMs: 3600_000, batchQuietMs: 30, batchMaxMs: 100 })
  next.start()
  try {
    await next.tick()
    await sleep(80)
    assert.equal(started.length, 1, 'fired once')
    assert.match(started[0].task, /watch .* fired/)
    assert.match(started[0].task, /Mum: sure/)
    assert.doesNotMatch(started[0].task, /has not answered/)
    assert.equal((getDb().prepare('SELECT status FROM watch').get() as { status: string }).status, 'fired')
    assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM kv WHERE key LIKE 'watch.batch.%'").get() as { n: number }).n, 0, 'saved batch cleared')
  } finally {
    next.stop()
    sched.start()
  }
})

test('a stopped scheduler neither fires schedules nor flushes watches', async () => {
  await call('schedule', { task: 'Remind Sam to water the plants on the balcony.', when: '2099-01-01T09:00' })
  const [row] = schedulerStore.listSchedules('ag1')
  getDb()
    .prepare('UPDATE schedule SET next_run_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 1000).toISOString(), row.id)
  await call('watch', { source: 'mail', description: 'Reply from Ana', match: { from: 'ana@' }, task: 'Tell Sam what Ana replied.' })
  listener!({ source: 'mail', kind: 'email-received', summary: 'Email from Ana', data: { fromAddress: 'ana@x.com' } })
  sched.stop()
  try {
    await sched.tick()
    await sleep(60)
    assert.equal(started.length, 0)
    assert.equal(schedulerStore.listSchedules('ag1').length, 1, 'one-off still due, so it fires after the restart')
    assert.equal(schedulerStore.listWatches('ag1').length, 1, 'watch still active')
  } finally {
    sched.start()
  }
  await sleep(60)
  assert.equal(started.length, 2, 'both run once the scheduler is back')
})

test('expired watch runs its timeout task; without one it just expires', async () => {
  await call('watch', {
    source: 'mail',
    description: 'Invoice from Ana',
    match: { from: 'ana@' },
    task: 'File the invoice from Ana in Folders/money.',
    on_timeout: 'Tell Sam that Ana has not sent the invoice yet.',
  })
  await call('watch', { source: 'mail', description: 'Reply from Bob', match: { from: 'bob@' }, task: 'Tell Sam what Bob replied.' })
  getDb()
    .prepare('UPDATE watch SET expires_at = ?')
    .run(new Date(Date.now() - 1000).toISOString())
  await sched.tick()
  await sleep(5)
  assert.equal(started.length, 1)
  assert.match(started[0].task, /Ana has not sent the invoice/)
  assert.match(started[0].task, /timed out/)
  const statuses = (getDb().prepare('SELECT status FROM watch').all() as { status: string }[]).map((r) => r.status)
  assert.deepEqual(statuses, ['expired', 'expired'])
})

test('watch validation and cancel', async () => {
  assert.match((await call('watch', { source: 'mail', description: 'x', match: { chat: 'Mum' }, task: 'Do the thing for Sam.' })).text, /isn't a mail match key/)
  assert.match((await call('watch', { source: 'mail', description: 'x', match: { from: 'a@' }, task: 'Do the thing for Sam.', expires_in_hours: 99999 })).text, /expires_in_hours/)
  await call('watch', { source: 'mail', description: 'Reply from Ana', match: { from: 'ana@' }, task: 'Tell Sam what Ana replied.' })
  const [w] = schedulerStore.listWatches('ag1')
  assert.match((await call('cancel_watch', { id: w.id })).text, /Cancelled/)
  listener!({ source: 'mail', kind: 'email-received', summary: 'Email from Ana', data: { fromAddress: 'ana@x.com' } })
  await sleep(60)
  assert.equal(started.length, 0)
})

test('what can be watched is what its connectors say', async () => {
  const watch = tool('watch')
  assert.deepEqual((watch.inputSchema.properties!.source as { enum: string[] }).enum, ['mail', 'beeper'])
  assert.match(watch.description, /mail = new email: from \(sender\); e\.g\. \{"from":"ana@"\} \| beeper = new chat message: chat \(chat name\); e\.g\. \{"chat":"Mum"\}\./)
  assert.match((await call('watch', { source: 'drive', description: 'x', match: { from: 'a@' }, task: 'Do the thing for Sam.' })).text, /Watch one of: mail, beeper/)
  assert.ok(!sched.tools({ ...agent, connectors: ['drive'] }).some((t) => t.name === 'watch'), 'nothing to watch: no tool')
})

test('the first watch on a connector has it begin from now, the next ones leave it going', async () => {
  const on = (source: string, match: Record<string, string>) => call('watch', { source, description: 'An answer', match, task: 'Tell Sam what they said.' })
  await on('mail', { chat: 'Mum' })
  assert.deepEqual(watched, [], 'not for one that was refused')
  await on('mail', { from: 'ana@' })
  await on('mail', { from: 'bob@' })
  await on('beeper', { chat: 'Mum' })
  assert.deepEqual(watched, ['mail', 'beeper'])
  for (const w of schedulerStore.listWatches('ag1')) schedulerStore.cancelWatch(w.id)
  assert.equal(schedulerStore.isWatched('mail'), false)
  await on('mail', { from: 'ana@' })
  assert.deepEqual(watched, ['mail', 'beeper', 'mail'])
})

test('a watch says nothing while its assistant may not use the connector', async () => {
  await call('watch', { source: 'mail', description: 'Reply from Ana', match: { from: 'ana@' }, task: 'Tell Sam what Ana replied.' })
  const mail: ConnectorEvent = { source: 'mail', kind: 'email-received', summary: 'Email from Ana', data: { fromAddress: 'ana@x.com' } }
  const connectors = agent.connectors
  agent.connectors = ['beeper']
  try {
    listener!(mail)
    await sleep(60)
    assert.equal(started.length, 0)
  } finally {
    agent.connectors = connectors
  }
  listener!(mail)
  await sleep(60)
  assert.equal(started.length, 1)
})

test('todos: add, list, done', async () => {
  assert.match((await call('todo_add', { text: 'Book the car service', due: '2026-01-02' })).text, /^Added t-/)
  assert.match((await call('todo_add', { text: 'Buy a birthday present for Alex' })).text, /^Added/)
  assert.match((await call('todo_add', { text: 'x', due: 'soon' })).text, /due must be/)
  const list = (await call('todo_list', {})).text
  assert.match(list, /car service.*overdue/)
  assert.ok(list.indexOf('car service') < list.indexOf('Alex'), 'due first')
  const id = schedulerStore.listTodos('ag1')[0].id
  assert.match((await call('todo_done', { id })).text, /Done: Book the car service/)
  assert.doesNotMatch((await call('todo_list', {})).text, /car service/)
  assert.match((await call('todo_list', { include_done: true })).text, /\[done\] Book the car service/)
})
