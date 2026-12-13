// Plans over the API: what the owner does by hand to schedules, watches and todos, on the real conversation.
import { makeServices, newAgent, waitFor } from '../../threads/testkit'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Agent, Schedule, Todo } from '@shared/types'
import { bus, type AppEvent } from '../../bus'
import { getDb } from '../../db'
import { createScheduler, schedulerStore } from '../../scheduler/scheduler'
import { buildBrainInput } from '../../threads/conversation'
import type { ToolContext } from '../../tools/types'
import { localKey } from '../auth'
import { startHttp } from '../server'

let k: ReturnType<typeof makeServices>
let scheduler: ReturnType<typeof createScheduler>
let server: Server
let base = ''
let agent: Agent
/** how often a watch came back */
let again = 0

before(async () => {
  k = makeServices({ brain: { script: () => [{ wait: 10_000 }] } })
  k.s.connectors.watchable = () => [{ id: 'mail', watch: { what: 'new email', match: { from: { in: ['from'], help: 'sender' } }, example: { from: 'ana@' } } }]
  k.s.connectors.watchingAgain = () => void again++
  scheduler = createScheduler(k.s)
  server = await startHttp(k.s, 0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  agent = await newAgent(k.s)
})
after(async () => {
  scheduler.stop()
  await k.dispose()
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

async function api<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}/api${path}`, { method, headers: { 'x-igor-key': localKey(), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as T }
}
/** what `act` tells the app that changed */
async function changes(act: () => Promise<unknown>) {
  const events: AppEvent[] = []
  const off = bus.on((e) => events.push(e))
  await act()
  off()
  return events.filter((e) => e.type === 'thread.changed' && e.threadId === agent.mainThreadId).length
}
const call = (name: string, args: unknown) =>
  scheduler
    .tools(agent)
    .find((t) => t.name === name)!
    .run(args, {} as ToolContext)
const planned = async (title: string, when: string) => {
  await call('schedule', { title, task: 'Send Sam the weather in Lisbon.', when })
  return schedulerStore.listSchedules(agent.id).find((s) => s.title === title)!
}

test('a schedule can be paused, go on, be deleted and come back', async () => {
  const plan = await planned('Morning briefing', '0 8 * * 1-5')
  const path = `/schedules/${plan.id}`
  assert.equal(await changes(() => api('PATCH', path, { on: false })), 1)
  const [listed] = (await api<Schedule[]>('GET', `/agents/${agent.id}/schedules`)).json
  assert.deepEqual([listed.title, listed.rhythm, listed.paused, listed.nextRunAt], ['Morning briefing', 'Weekdays at 8:00', true, null])
  const on = await api<Schedule>('PATCH', path, { on: true })
  assert.deepEqual([on.status, on.json], [200, plan])
  await api('DELETE', path)
  assert.deepEqual((await api('GET', `/agents/${agent.id}/schedules`)).json, [])
  assert.deepEqual((await api('PATCH', path, { on: true })).json, plan)
  assert.equal((await api('PATCH', path, {})).status, 400)
  assert.equal((await api('PATCH', '/schedules/nope', { on: true })).status, 404)
})

test('a one-off whose time is over stays over', async () => {
  const plan = await planned('Plumber', '2099-01-01T09:00')
  getDb().prepare(`UPDATE schedule SET enabled = 0, next_run_at = NULL, "when" = '2020-01-01T09:00:00.000Z' WHERE id = ?`).run(plan.id)
  assert.deepEqual(await api('PATCH', `/schedules/${plan.id}`, { on: true }), { status: 409, json: { error: 'That time has passed.' } })
})

test('run now starts its task, and once at a time', async () => {
  const plan = await planned('Evening', '0 19 * * *')
  const path = `/schedules/${plan.id}/run`
  const { status, json } = await api<{ threadId: string }>('POST', path)
  assert.equal(status, 200)
  const thread = k.s.threads.get(json.threadId)!
  assert.deepEqual([thread.title, thread.from], ['Evening', { kind: 'schedule', id: plan.id }])
  assert.deepEqual(await api('POST', path), { status: 409, json: { error: 'It’s running already.' } })

  // the owner reads the brief, the model where it came from, too
  const [m] = k.s.threads.messages(json.threadId).messages
  assert.deepEqual(m.parts, [{ type: 'text', text: 'Send Sam the weather in Lisbon.' }])
  const { text } = buildBrainInput([{ message: m, files: [] }], 'UTC')
  assert.match(text, /^\[.+\]\n\[recurring schedule s-\w+ · set .+ · runs "0 19 \* \* \*" \(.+\)\]\n\(run now: .+ pressed it\)\n\nSend Sam the weather in Lisbon\.$/)

  await waitFor(() => k.conversation.isRunning(json.threadId))
  await k.conversation.interrupt(json.threadId)
  await waitFor(() => !k.conversation.isRunning(json.threadId))
  const again = await api<{ threadId: string }>('POST', path)
  assert.equal(again.status, 200)
  await k.conversation.interrupt(again.json.threadId)
  const { nextRunAt, lastRunAt } = schedulerStore.getSchedule(plan.id)!
  assert.equal(nextRunAt, plan.nextRunAt)
  assert.ok(lastRunAt)
  assert.equal((await api('POST', '/schedules/nope/run')).status, 404)
  await api('DELETE', `/schedules/${plan.id}`)
  assert.equal((await api('POST', path)).status, 404, 'deleted')
})

test('a deleted watch comes back, and its connector goes on looking for news', async () => {
  await call('watch', { source: 'mail', description: 'Mail from school', match: { from: 'school' }, task: 'Add the dates to the calendar.', repeat: true })
  const [w] = schedulerStore.listWatches(agent.id)
  const path = `/watches/${w.id}`
  await api('DELETE', path)
  assert.deepEqual((await api('GET', `/agents/${agent.id}/watches`)).json, [])
  let back: unknown
  assert.equal(await changes(async () => (back = await api('PATCH', path, { on: true }))), 1)
  assert.deepEqual(back, { status: 200, json: w })
  assert.equal(again, 1)
  assert.equal((await api('PATCH', path, { on: false })).status, 400)
  assert.equal((await api('PATCH', '/watches/nope', { on: true })).status, 404)
  getDb().prepare("UPDATE watch SET status = 'fired' WHERE id = ?").run(w.id)
  assert.equal((await api('PATCH', path, { on: true })).status, 409)
})

test('todos by hand', async () => {
  const path = `/agents/${agent.id}/todos`
  let added: { status: number; json: Todo }
  assert.equal(await changes(async () => (added = await api('POST', path, { text: ' Milk ' }))), 1)
  const milk = added!.json
  assert.deepEqual([added!.status, milk.text, milk.due, milk.done], [201, 'Milk', null, false])
  assert.match(((await call('todo_list', {})).content[0] as { text: string }).text, /Milk/, 'its assistant has it')

  assert.deepEqual((await api('PATCH', `/todos/${milk.id}`, { text: 'Oat milk', due: '2026-12-13T18:00' })).json, { ...milk, text: 'Oat milk', due: '2026-12-13T18:00' })
  assert.deepEqual((await api('PATCH', `/todos/${milk.id}`, { due: null })).json, { ...milk, text: 'Oat milk' })
  assert.ok((await api<Todo>('PATCH', `/todos/${milk.id}`, { done: true })).json.doneAt)

  // the same one sent again, because its answer was lost
  const eggs = { id: 'm1abc234-x7k2p9', text: 'Eggs' }
  assert.deepEqual([(await api('POST', path, eggs)).status, (await api('POST', path, eggs)).json], [201, schedulerStore.getTodo(eggs.id)])
  assert.equal((await api<Todo[]>('GET', path)).json.length, 2)
  await api('DELETE', `/todos/${eggs.id}`)

  for (const bad of [{}, { id: 'X', text: 'x' }, { text: ' ' }, { text: 'x'.repeat(501) }, { text: 'x', due: 'soon' }, { text: 'x', due: '2026-02-30' }])
    assert.equal((await api('POST', path, bad)).status, 400, JSON.stringify(bad))
  assert.equal((await api('PATCH', `/todos/${milk.id}`, { due: 'soon' })).status, 400)
  assert.equal((await api('PATCH', `/todos/${milk.id}`, { text: '' })).status, 400)
  assert.deepEqual((await api('GET', path)).json[0].text, 'Oat milk')

  assert.equal(await changes(() => api('DELETE', `/todos/${milk.id}`)), 1)
  assert.deepEqual((await api('GET', path)).json, [])
  for (const [method, body] of [['PATCH', { done: true }], ['DELETE']] as const) assert.equal((await api(method, `/todos/${milk.id}`, body)).status, 404)
  assert.equal((await api('POST', '/agents/nope/todos', { text: 'x' })).status, 404)
})
