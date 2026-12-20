// What each background task came to, and which of them are listed.
import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Thread } from '@shared/types'
import { bus } from '../bus'
import { getDb } from '../db'
import { echoScript, type FakeStep } from './fake-brain'

const schedule = (id: string) => ({ kind: 'schedule' as const, id })
const idle = (k: ReturnType<typeof makeServices>, threadId: string) => waitFor(() => !k.s.conversation.isRunning(threadId) && !k.s.conversation.waiting(threadId))

test('a task is waiting, running, done, stopped or failed, and the app hears of each', async () => {
  const scripts: Record<string, FakeStep[]> = {
    fine: [{ wait: 80 }, { tool: 'send_to_user', args: { text: 'Here.' } }],
    broken: [{ error: 'The network is gone.' }],
    long: [{ wait: 5000 }],
  }
  const k = makeServices({ conversation: { maxConcurrentRuns: 1 }, brain: { script: (t) => scripts[t.input.text.split('\n').at(-1)!] } })
  try {
    const agent = await newAgent(k.s)
    const run = (id: string) => k.s.threads.get(id)!.lastRun
    const heard: Record<string, string[]> = {}
    const off = bus.on((e) => {
      if (e.type !== 'thread.changed') return
      const status = run(e.threadId)?.status
      const list = (heard[e.threadId] ??= [])
      if (status && list.at(-1) !== status) list.push(status)
    })
    const start = (task: string) => k.s.conversation.startTask(agent.id, { title: task, task, from: schedule(task) })
    const fine = await start('fine')
    await waitFor(() => run(fine)?.status === 'running')
    const broken = await start('broken')
    const long = await start('long')
    const never = await start('fine')
    assert.deepEqual(run(broken), { status: 'waiting', waitingFor: null, error: null, sentToUser: false, acted: false, startedAt: null, endedAt: null })
    await waitFor(() => run(long)?.status === 'running')
    await k.s.conversation.interrupt(never)
    await k.s.conversation.interrupt(long)
    await idle(k, long)
    off()

    const came = (id: string) => {
      const { status, error, sentToUser, startedAt, endedAt } = run(id)!
      return [status, error, sentToUser, !!startedAt && !!endedAt]
    }
    assert.deepEqual(came(fine), ['done', null, true, true])
    assert.deepEqual(came(broken), ['error', 'The network is gone.', false, true])
    assert.deepEqual(came(long), ['stopped', null, false, true])
    assert.deepEqual(came(never), ['stopped', null, false, true])
    assert.deepEqual(heard[broken], ['waiting', 'running', 'error'])
    assert.deepEqual(heard[never], ['waiting', 'stopped'])
    assert.equal(k.s.threads.get(agent.mainThreadId)!.lastRun, null)
  } finally {
    await k.dispose()
  }
})

test('held for a provider that’s signed out: waiting for it, then going, or stopped for good', async () => {
  const k = makeServices({ conversation: { heldRetryMs: 30 } })
  try {
    const agent = await newAgent(k.s)
    k.brain.state = 'signed_out'
    const start = (title: string) => k.s.conversation.startTask(agent.id, { title, task: 'x', from: schedule(title) })
    const [a, b] = [await start('a'), await start('b')]
    const states = () => [a, b].map((id) => k.s.threads.get(id)!.lastRun).map((r) => [r?.status, r?.waitingFor])
    await waitFor(() => states().every(([, whom]) => whom === 'Claude'))
    assert.deepEqual(states(), [
      ['waiting', 'Claude'],
      ['waiting', 'Claude'],
    ])
    // it asks again and again, and has nothing new to say
    let n = 0
    const off = bus.on((e) => void (e.type === 'thread.changed' && n++))
    await sleep(150)
    off()
    assert.equal(n, 0)
    await k.s.conversation.interrupt(b)
    k.brain.state = 'ready'
    await waitFor(() => states()[0][0] === 'done')
    assert.deepEqual(states()[1], ['stopped', null])
  } finally {
    await k.dispose()
  }
})

test('a task held for one provider goes on when its assistant gets another', async () => {
  const k = makeServices({ conversation: { heldRetryMs: 30 } })
  try {
    const agent = await newAgent(k.s)
    const chatgpt = Object.assign(Object.create(Object.getPrototypeOf(k.brain)), k.brain, { state: 'ready' })
    const brains = k.s.brains.get
    k.s.brains.get = (id) => (id === 'chatgpt' ? chatgpt : brains(id))
    k.brain.state = 'signed_out'
    const t = await k.s.conversation.startTask(agent.id, { title: 'a', task: 'x', from: schedule('a') })
    await waitFor(() => k.s.threads.get(t)!.lastRun?.waitingFor === 'Claude')
    await k.s.agents.update(agent.id, { brain: 'chatgpt' })
    await waitFor(() => k.s.threads.get(t)!.lastRun?.status === 'done')
  } finally {
    await k.dispose()
  }
})

test('tried again: the same brief and the same context, and the list says it goes', async () => {
  let ok = false
  const k = makeServices({ brain: { script: () => (ok ? [{ text: 'done' }] : [{ error: 'The network is gone.' }]) } })
  try {
    const agent = await newAgent(k.s)
    const t = await k.s.conversation.startTask(agent.id, { title: 'Job', task: 'look', context: '[schedule x]\n', from: schedule('x') })
    const status = () => k.s.threads.get(t)!.lastRun?.status
    await waitFor(() => status() === 'error')
    await idle(k, t)
    ok = true
    k.s.conversation.retry(t)
    await waitFor(() => status() === 'done')
    const [first, second] = k.brain.stats.inputs.map((i) => i.text.replace(/^\[[^\]]+\]\n/, ''))
    assert.equal(first, '[schedule x]\n\nlook')
    assert.equal(second, first)
    assert.equal(k.s.threads.messages(t).messages.filter((m) => m.role === 'user').length, 1)
  } finally {
    await k.dispose()
  }
})

test('a helper stopped before it started: whoever waits for it hears that', async () => {
  const k = makeServices({ conversation: { maxConcurrentRuns: 1 }, brain: { script: (t) => (t.input.text.endsWith('long') ? [{ wait: 5000 }] : [{ text: 'noted' }]) } })
  try {
    const agent = await newAgent(k.s)
    const long = await k.s.conversation.startTask(agent.id, { title: 'Long', task: 'long', from: schedule('l') })
    await waitFor(() => k.brain.stats.active === 1)
    const helper = await k.s.conversation.startTask(agent.id, { title: 'Flights', task: 'find flights', from: { kind: 'helper', id: null }, parentThreadId: agent.mainThreadId })
    await k.s.conversation.interrupt(helper)
    assert.equal(k.s.threads.get(helper)!.lastRun!.status, 'stopped')
    const [note] = k.s.threads.messages(agent.mainThreadId).messages
    assert.deepEqual([note.parts, note.context], [[], 'Helper was stopped (“Flights”).'])
    // but not of what the owner writes to it and takes back
    await k.s.conversation.post(helper, { text: 'business class', source: 'web' })
    await k.s.conversation.interrupt(helper)
    assert.equal(k.s.threads.messages(agent.mainThreadId).messages.length, 1)
    await k.s.conversation.interrupt(long)
  } finally {
    await k.dispose()
  }
})

test('the owner writes to a helper as its turn ends: whoever started it still hears what came of it', async () => {
  const k = makeServices({ brain: { rejectSteer: true, script: (t) => (t.input.text.endsWith('find flights') ? [{ wait: 100 }, { text: '3 flights' }] : [{ text: 'ok' }]) } })
  try {
    const agent = await newAgent(k.s)
    const helper = await k.s.conversation.startTask(agent.id, { title: 'Flights', task: 'find flights', from: { kind: 'helper', id: null }, parentThreadId: agent.mainThreadId })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(helper, { text: 'business class', source: 'web' })
    await waitFor(() => !k.s.conversation.anyRunning())
    const told = k.s.threads.messages(agent.mainThreadId).messages.flatMap((m) => m.context ?? [])
    assert.equal(told.length, 1)
    assert.match(told[0], /^Helper finished \(“Flights”\)\.[^]*\n3 flights\n/)
  } finally {
    await k.dispose()
  }
})

test('its assistant adds to a helper: into the turn that goes, or it goes on after it finished, and each time it reports back', async () => {
  const k = makeServices({
    brain: { script: (t) => (t.input.text.endsWith('find flights') ? [{ wait: 150 }, { text: '3 flights' }] : t.input.text.endsWith('long') ? [{ wait: 5000 }] : echoScript(t)) },
  })
  try {
    const agent = await newAgent(k.s)
    const main = agent.mainThreadId
    const ask = async (args: object) => {
      await k.s.conversation.post(main, { text: `use delegate ${JSON.stringify(args)}`, source: 'web' })
      await waitFor(() => !k.s.conversation.anyRunning())
    }
    const told = () => k.s.threads.messages(main).messages.flatMap((m) => m.context ?? [])
    const helper = await k.s.conversation.startTask(agent.id, { title: 'Flights', task: 'find flights', from: { kind: 'helper', id: null }, parentThreadId: main })
    await waitFor(() => k.brain.stats.active === 1)
    await ask({ helper, brief: 'only refundable' })
    const steered = k.brain.stats.steerInputs.at(-1)!
    assert.equal(steered.fromUser, false, "not the owner's words")
    assert.match(steered.text, /\[from the assistant that started you: more for your brief\]\nonly refundable$/)
    assert.equal(told().length, 1)
    assert.match(told()[0], /^Helper finished \(“Flights”\)\.[^]*Also noted: only refundable/)

    await ask({ helper, brief: 'and trains' })
    assert.equal(told().length, 2)
    assert.match(told()[1], /^Helper finished \(“Flights”\)\.[^]*You said: and trains/)

    const long = await k.s.conversation.startTask(agent.id, { title: 'Long', task: 'long', from: { kind: 'helper', id: null }, parentThreadId: main })
    await waitFor(() => k.s.threads.get(long)!.lastRun?.status === 'running')
    await ask({ helper: long, stop: true })
    assert.equal(k.s.threads.get(long)!.lastRun!.status, 'stopped')
  } finally {
    await k.dispose()
  }
})

test('the list: every helper, and one for each schedule and watch; its last runs when asked for it', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const other = await newAgent(k.s)
    const at = getDb().prepare('UPDATE thread SET created_at = ?, updated_at = ? WHERE id = ?')
    let n = 0
    const task = (title: string, from: Thread['from'], agentId = agent.id) => {
      const { id } = k.s.threads.createTask(agentId, title, null, from)
      const time = new Date(Date.parse('2026-12-01T09:00:00Z') + n++ * 60_000).toISOString()
      at.run(time, time, id)
    }
    const titles = (of?: string) => k.s.threads.listTasks(agent.id, of).map((t) => t.title)
    for (let i = 1; i <= 25; i++) {
      task(`morning ${i}`, schedule('s-1'))
      if (i < 4) task(`parcel ${i}`, { kind: 'watch', id: 'w-1' })
      if (i > 22) task(`helper ${i}`, { kind: 'helper', id: null })
    }
    task('from before they had a name', { kind: 'schedule', id: null })
    task('somebody else’s', schedule('s-1'), other.id)
    assert.deepEqual(titles(), ['from before they had a name', 'helper 25', 'morning 25', 'helper 24', 'helper 23', 'parcel 3'])
    assert.deepEqual(
      titles('s-1'),
      Array.from({ length: 20 }, (_, i) => `morning ${25 - i}`),
    )
    assert.deepEqual(titles('w-1'), ['parcel 3', 'parcel 2', 'parcel 1'])
    assert.deepEqual(titles('nope'), [])
    for (let i = 0; i < 60; i++) task(`many ${i}`, { kind: 'helper', id: null })
    assert.equal(titles().filter((t) => t.startsWith('many')).length, 50)
    assert.ok(titles().includes('parcel 3'), 'however many helpers there are')
  } finally {
    await k.dispose()
  }
})
