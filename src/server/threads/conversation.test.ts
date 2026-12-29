import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDb } from '../db'
import { saveFile } from '../files'
import { bus } from '../bus'
import { igorTools } from '../tools/igor-tools'
import { createTools } from '../tools/registry'
import { selfTools } from '../tools/self-tools'
import type { Message, ThreadEvent } from '@shared/types'
import { buildBrainInput, inputHeader, nudgeText } from './conversation'
import { runStartSeq } from './threads'
import type { FakeStep } from './fake-brain'

const runs = (threadId: string) => getDb().prepare('SELECT * FROM run WHERE thread_id = ? ORDER BY started_at, rowid').all(threadId) as any[]

const textOf = (m: Message) =>
  m.parts
    .filter((p) => p.type === 'text')
    .map((p: any) => p.text)
    .join('\n')

/** a message, with a note marked as one */
const shapeOf = (m: Message) => m.parts.map((p) => (p.type === 'text' && p.private ? 'note' : p.type === 'tool' ? p.name : p.type))
/** what of the chat the owner sees it said, a message at a time */
const saidIn = (k: ReturnType<typeof makeServices>, threadId: string) =>
  k.s.threads
    .messages(threadId)
    .messages.filter((m) => m.role === 'assistant')
    .flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' && !p.private ? [p.text] : [])))
/** what went to where they talk to it besides the app */
const sentOut = (k: ReturnType<typeof makeServices>) => k.outbound.map((o) => [o.kind, textOf(o.message)])

function collect(threadId: string) {
  const events: ThreadEvent[] = []
  const off = bus.onThread(threadId, (e) => events.push(e))
  return { events, off }
}

test('a web message runs the brain, and stores what it sent and then the folded turn', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const { events, off } = collect(agent.mainThreadId)
    const userMsg = await k.s.conversation.post(agent.mainThreadId, { text: 'hello there', source: 'web' })
    assert.equal(userMsg.role, 'user')
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 3000, 'run end')
    off()
    const { messages } = k.s.threads.messages(agent.mainThreadId)
    assert.equal(messages.length, 3)
    assert.deepEqual(messages[1].parts, [{ type: 'text', text: 'You said: hello there' }])
    assert.deepEqual(shapeOf(messages[2]), ['send_to_user', 'interjection'])
    assert.partialDeepStrictEqual(messages[2].parts[1], { messageId: messages[1].id })
    for (const m of messages.slice(1)) assert.deepEqual([m.role, m.source, m.runId], ['assistant', 'web', runs(agent.mainThreadId)[0].id])
    // events: user message, run running, brain events, what it sent, igor.message, run done
    const names = events.filter((e) => e.type === 'CUSTOM').map((e) => `${e.data.name}:${(e.data.value as any)?.status ?? ''}`)
    assert.deepEqual(names, ['igor.user_message:', 'igor.run:running', 'igor.sent:', 'igor.message:', 'igor.run:done'])
    assert.ok(events.some((e) => e.type === 'TOOL_CALL_ARGS'))
    // seq is strictly increasing
    for (let i = 1; i < events.length; i++) assert.equal(events[i].seq, events[i - 1].seq + 1)
    assert.equal(k.s.threads.get(agent.mainThreadId)!.status, 'idle')
    assert.equal(runs(agent.mainThreadId)[0].status, 'done')
    assert.deepEqual(sentOut(k), [['reply', 'You said: hello there']], 'the reply goes everywhere the owner talks to it')
    // input header
    assert.match(k.brain.stats.inputs[0].text, /^\[web · \w{3} \d{1,2} \w{3} \d{2}:\d{2} · #[\w-]{6}\]\nhello there$/)
  } finally {
    await k.dispose()
  }
})

test('a matrix turn replies with all that it sent, also before a step, and with none of its notes', async () => {
  const k = makeServices({
    brain: { script: () => [{ say: 'let me check' }, { tool: 'get_time' }, { text: 'after ten' }, { say: 'it is late' }] },
  })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'what time is it', source: 'matrix', externalId: '$ev1' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 3000, 'run end')
    assert.deepEqual(sentOut(k), [
      ['reply', 'let me check'],
      ['reply', 'it is late'],
    ])
    assert.deepEqual(saidIn(k, agent.mainThreadId), ['let me check', 'it is late'], 'the app shows the same')
    const stored = k.s.threads.messages(agent.mainThreadId).messages.at(-1)!
    assert.deepEqual(shapeOf(stored), ['send_to_user', 'interjection', 'get_time', 'note', 'send_to_user', 'interjection'])
    const tool = stored.parts[2] as any
    assert.equal(tool.name, 'get_time')
    assert.equal(tool.status, 'done')
    assert.match(tool.result, /^\d{4}-/)
    // the tool's activity line was logged
    assert.ok(k.s.threads.eventsAfter(agent.mainThreadId, 0).some((e) => e.data.name === 'igor.activity'))
  } finally {
    await k.dispose()
  }
})

test('an answer that only it can read: one reminder to send it, and it’s never sent for it', async () => {
  for (const isTaken of [true, false]) {
    const k = makeServices({
      brain: { script: (t) => (t.turn === 1 ? [{ say: 'let me check' }, { tool: 'get_time' }, { text: 'it is late' }] : [isTaken ? { say: 'It’s late.' } : { text: 'They know.' }]) },
    })
    try {
      const { mainThreadId: t } = await newAgent(k.s)
      const { events, off } = collect(t)
      await k.s.conversation.post(t, { text: 'what time is it', source: 'matrix' })
      await waitFor(() => k.brain.stats.inputs.length === 2 && !k.s.conversation.isRunning(t))
      await sleep(30)
      off()
      assert.deepEqual([k.brain.stats.inputs.length, runs(t).length], [2, 1], 'one reminder, in the same run: whoever waits for the answer waits for that, too')
      assert.ok(k.brain.stats.inputs[1].text.endsWith(nudgeText()))
      assert.deepEqual(sentOut(k), [['reply', 'let me check'], ...(isTaken ? [['reply', 'It’s late.']] : [])])
      assert.deepEqual(
        saidIn(k, t),
        k.outbound.map((o) => textOf(o.message)),
      )
      assert.equal(k.s.threads.messages(t).messages.filter((m) => m.role !== 'assistant').length, 1, 'the reminder is never stored')
      const written = events.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT')
      assert.ok(written.length > 0 && written.every((e) => e.data.role === 'note'))
      for (const type of ['RUN_STARTED', 'RUN_FINISHED']) assert.equal(events.filter((e) => e.type === type).length, 1)
    } finally {
      await k.dispose()
    }
  }
})

test("a connector's call is kept with its words, in the log and in the message", async () => {
  const k = makeServices({ brain: { script: () => [{ tool: 'mail_send' }, { tool: 'get_time' }] } })
  const words = { doing: 'Sending an email', done: 'Sent an email', from: 'mail' }
  const asked: string[] = []
  k.s.connectors.words = (name) => {
    asked.push(name)
    return name === 'mail_send' ? words : null
  }
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'tell Ana', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 3000, 'run end')
    assert.deepEqual(asked, ['mail_send', 'get_time'], 'by the plain name, whatever the brain puts before it')
    const starts = k.s.threads.eventsAfter(agent.mainThreadId, 0).filter((e) => e.type === 'TOOL_CALL_START')
    assert.deepEqual(
      starts.map((e) => e.data.words),
      [words, undefined],
    )
    const parts = k.s.threads.messages(agent.mainThreadId).messages.at(-1)!.parts
    assert.deepEqual(
      parts.map((p) => p.type === 'tool' && p.words),
      [words, undefined],
    )
  } finally {
    await k.dispose()
  }
})

test('duplicate external ids are stored once', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const a = await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'matrix', externalId: '$dup' })
    const b = await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'matrix', externalId: '$dup' })
    assert.equal(a.id, b.id)
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.equal(runs(agent.mainThreadId).length, 1)
  } finally {
    await k.dispose()
  }
})

test('a message sent mid-run is steered into the live turn', async () => {
  const k = makeServices({ brain: { script: () => [{ say: 'working' }, { wait: 200 }, { say: 'done' }] } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'first', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'second', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.deepEqual(k.brain.stats.steers, ['second'])
    assert.equal(runs(agent.mainThreadId).length, 1)
    assert.deepEqual(saidIn(k, agent.mainThreadId), ['working', 'Also noted: second', 'done'])
  } finally {
    await k.dispose()
  }
})

test('messages that arrive while the session opens join the opening input', async () => {
  const k = makeServices({ brain: { openDelayMs: 150 } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'one', source: 'web' })
    await sleep(30)
    await k.s.conversation.post(agent.mainThreadId, { text: 'two', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.equal(runs(agent.mainThreadId).length, 1)
    assert.equal(k.brain.stats.inputs.length, 1)
    assert.match(k.brain.stats.inputs[0].text, /one\n\n\[web · .*\]\ntwo$/)
  } finally {
    await k.dispose()
  }
})

test('when steering is refused, the message waits for the next run', async () => {
  const k = makeServices({ brain: { rejectSteer: true, script: (t) => [{ wait: 100 }, { say: `turn ${t.turn}` }] } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'a', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'b', source: 'web' })
    await waitFor(() => runs(agent.mainThreadId).length === 2 && !k.s.conversation.isRunning(agent.mainThreadId))
    assert.match(k.brain.stats.inputs[1].text, /\nb$/)
    assert.equal(k.brain.stats.opened, 1, 'the session is reused for the second run')
  } finally {
    await k.dispose()
  }
})

test('at most N background tasks run at once', async () => {
  const k = makeServices({
    conversation: { maxConcurrentRuns: 2 },
    brain: { script: () => [{ wait: 80 }, { say: 'ok' }] },
  })
  try {
    const agent = await newAgent(k.s)
    const tasks: string[] = []
    for (let i = 0; i < 4; i++) {
      const t = k.s.threads.createTask(agent.id, `task ${i}`, null)
      tasks.push(t.id)
      await k.s.conversation.post(t.id, { text: `job ${i}`, source: 'schedule' })
    }
    await waitFor(() => tasks.every((t) => !k.s.conversation.isRunning(t)), 5000, 'all runs')
    assert.equal(k.brain.stats.maxActive, 2)
    assert.ok(tasks.every((t) => runs(t).length > 0))
  } finally {
    await k.dispose()
  }
})

test("the owner's message never waits for background work, also when their chat was in the queue already", async () => {
  const order: string[] = []
  const k = makeServices({
    conversation: { maxConcurrentRuns: 1 },
    brain: {
      script: (t) => {
        order.push(t.input.text.split('\n').pop()!)
        return [{ wait: 60 }, { tool: 'send_to_user', args: { text: 'ok' } }]
      },
    },
  })
  try {
    const agent = await newAgent(k.s)
    const main = agent.mainThreadId
    const start = (title: string) => k.s.conversation.startTask(agent.id, { title, task: title, from: { kind: 'schedule', id: null } })
    await start('busy')
    await waitFor(() => k.brain.stats.active === 1)
    await start('later')
    await k.s.conversation.post(main, { text: 'a helper is done', source: 'system' })
    assert.deepEqual(k.s.conversation.waiting(main), { for: null })
    await k.s.conversation.post(main, { text: 'from sam', source: 'web' })
    await waitFor(() => k.brain.stats.active === 2)
    await waitFor(() => order.length >= 3, 3000, 'three runs')
    assert.deepEqual(order.slice(0, 3), ['busy', 'from sam', 'later'])
    assert.equal(runs(main).length, 1, 'with what waited in it')
    await waitFor(() => !k.s.conversation.anyRunning()) // what's cut off is told at the next start, which is the next test
  } finally {
    await k.dispose()
  }
})

test('a task that waits for an OK lets another one work', async () => {
  let answer!: (a: 'approved') => void
  const k = makeServices({
    conversation: { maxConcurrentRuns: 1 },
    brain: { script: (t) => (/pay/.test(t.input.text) ? [{ tool: 'ask' }, { wait: 50 }, { tool: 'send_to_user', args: { text: 'Paid.' } }] : [{ tool: 'send_to_user', args: { text: 'Watered.' } }]) },
  })
  k.s.tools.addProvider('bank', () => [
    {
      name: 'ask',
      origin: 'bank',
      description: '',
      inputSchema: { type: 'object' },
      effect: 'money',
      async run(_, ctx) {
        const goOn = ctx.pause!()
        await new Promise((r) => (answer = r))
        goOn()
        return { content: [] }
      },
    },
  ])
  try {
    const agent = await newAgent(k.s)
    const start = (title: string) => k.s.conversation.startTask(agent.id, { title, task: title, from: { kind: 'schedule', id: null } })
    const pay = await start('pay')
    await waitFor(() => !!answer)
    const water = await start('water')
    await waitFor(() => runs(water)[0]?.status === 'done')
    assert.equal(runs(pay)[0].status, 'running')
    answer('approved')
    await sleep(10)
    const third = await start('water again')
    await waitFor(() => !k.s.conversation.anyRunning())
    assert.deepEqual([runs(pay)[0].status, runs(third)[0].status], ['done', 'done'])
    assert.deepEqual(
      k.outbound.map((o) => textOf(o.message)),
      ['Watered.', 'Paid.', 'Watered.'],
    )
  } finally {
    await k.dispose()
  }
})

test('an OK nobody gave: the task isn’t done, the owner hears what for, and can have it tried again', async () => {
  const k = makeServices({ brain: { script: () => [{ wait: 60 }, { say: 'They didn’t answer.' }] } })
  const ask = (runId: string, title: string) =>
    getDb()
      .prepare("INSERT INTO approval (id, agent_id, thread_id, run_id, tool_name, title, detail, effect, status, created_at) VALUES (?, 'a', 't', ?, 'x', ?, '', 'external', 'expired', ?)")
      .run(runId, runId, title, new Date().toISOString())
  try {
    const agent = await newAgent(k.s)
    const main = agent.mainThreadId
    for (const title of ['Send the rent form', 'Answer Ana']) {
      const t = await k.s.conversation.startTask(agent.id, { title, task: 'x', from: { kind: 'schedule', id: title } })
      await waitFor(() => runs(t)[0]?.status === 'running')
      ask((getDb().prepare('SELECT id FROM run WHERE thread_id = ?').get(t) as { id: string }).id, `Email about “${title}”`)
      await waitFor(() => !k.s.conversation.isRunning(t))
      assert.partialDeepStrictEqual(k.s.threads.get(t)!.lastRun, { status: 'error', error: `It needed your OK for “Email about “${title}””.` })
      assert.equal(runs(t).length, 1, 'no reminder to say something')
    }
    assert.equal(k.outbound.length, 2, 'both are told: they are two things')
    assert.match(textOf(k.outbound[0].message), /^“Send the rent form” didn’t finish: it needed your OK for /)
    assert.equal(k.s.threads.get(main)!.unread, 2)
    // the owner was there: it says so itself
    await k.s.conversation.post(main, { text: 'send it', source: 'web' })
    await waitFor(() => runs(main)[0]?.status === 'running')
    ask((getDb().prepare('SELECT id FROM run WHERE thread_id = ?').get(main) as { id: string }).id, 'Email Ana')
    await waitFor(() => !k.s.conversation.isRunning(main))
    assert.equal(runs(main)[0].status, 'done')
  } finally {
    await k.dispose()
  }
})

test('background work that fails for something that passes goes again by itself; the owner hears of it when it doesn’t', async () => {
  let down = true
  const k = makeServices({
    conversation: { heldRetryMs: 30, stuckMs: 200 },
    brain: { script: () => (down ? [{ error: 'This Mac can’t reach Claude.', code: 'network' }] : [{ tool: 'send_to_user', args: { text: 'Call the notary.' } }]) },
  })
  try {
    const agent = await newAgent(k.s)
    const start = () => k.s.conversation.startTask(agent.id, { title: 'Notary', task: 'remind them', from: { kind: 'schedule', id: null } })
    const t = await start()
    await waitFor(() => k.brain.stats.inputs.length > 1, 3000, 'another try')
    assert.deepEqual(k.s.threads.messages(agent.mainThreadId).messages, [])
    down = false
    await waitFor(() => runs(t)[0]?.status === 'done', 3000, 'the reminder')
    assert.deepEqual(
      k.outbound.map((o) => textOf(o.message)),
      ['Call the notary.'],
    )
    assert.equal(runs(t).length, 1)

    down = true
    const stuck = await start()
    await waitFor(() => k.outbound.length === 2, 3000, 'the problem')
    assert.equal(textOf(k.outbound[1].message), '“Notary” didn’t finish: this Mac can’t reach Claude.')
    assert.equal(runs(stuck)[0].status, 'error')
    // the owner is there: told at once
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'web' })
    await waitFor(() => runs(agent.mainThreadId)[0]?.status === 'error')
  } finally {
    await k.dispose()
  }
})

test('a chat whose answer failed can be tried again, with all that has no answer', async () => {
  let ok = true
  const k = makeServices({ brain: { script: () => (ok ? [{ say: 'Yes.' }] : [{ say: 'Let me' }, { error: 'Claude is busy right now.' }]) } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const say = async (text: string) => {
      await k.s.conversation.post(t, { text, source: 'web' })
      await waitFor(() => !k.s.conversation.isRunning(t))
    }
    await say('one')
    assert.throws(() => k.s.conversation.retry(t), /nothing to try again/)
    ok = false
    await say('two')
    await say('three')
    assert.deepEqual(k.s.threads.messages(t).messages.at(-1)!.parts, [{ type: 'text', text: 'Claude is busy right now.', problem: true, retry: t }])
    assert.equal(k.s.threads.get(t)!.last!.text, 'Claude is busy right now.')
    ok = true
    k.s.conversation.retry(t)
    await waitFor(() => !k.s.conversation.isRunning(t))
    const again = k.brain.stats.inputs.at(-1)!.text
    assert.match(again, /two\n\n.*\nthree$/)
    assert.doesNotMatch(again, /one/)
    assert.equal(k.s.threads.messages(t).messages.filter((m) => m.role === 'user').length, 3, 'written once')
    assert.throws(() => k.s.conversation.retry(t), /nothing to try again/)
  } finally {
    await k.dispose()
  }
})

test('what they stopped isn’t tried again with what failed after it', async () => {
  let script: FakeStep[] = [{ wait: 5000 }]
  const k = makeServices({ brain: { script: () => script } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'send it to Ana', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.interrupt(t)
    await waitFor(() => !k.s.conversation.isRunning(t))
    script = [{ error: 'Claude is busy right now.' }]
    await k.s.conversation.post(t, { text: 'what else is there?', source: 'web' })
    await waitFor(() => runs(t).length === 2 && !k.s.conversation.isRunning(t))
    k.s.conversation.retry(t)
    await waitFor(() => k.brain.stats.inputs.length === 3)
    assert.match(k.brain.stats.inputs[2].text, /^\[web · [^\n]*\]\nwhat else is there\?$/)
  } finally {
    await k.dispose()
  }
})

test('what joined background work that then has to go again goes with it', async () => {
  let down = true
  const k = makeServices({
    conversation: { heldRetryMs: 30 },
    brain: { openDelayMs: 60, script: () => (down ? [{ error: 'This Mac can’t reach Claude.', code: 'network' }] : []) },
  })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'first', source: 'agent' })
    await waitFor(() => runs(t)[0]?.status === 'running')
    await k.s.conversation.post(t, { text: 'second', source: 'agent' })
    await waitFor(() => k.brain.stats.inputs.length === 1)
    down = false
    await waitFor(() => runs(t)[0]?.status === 'done')
    for (const input of k.brain.stats.inputs) assert.match(input.text, /first\n\n.*\nsecond$/)
  } finally {
    await k.dispose()
  }
})

test('work that has to go again takes its time, whatever happens meanwhile', async () => {
  const k = makeServices({ conversation: { heldRetryMs: 400 }, brain: { script: () => [{ error: 'Claude’s limit is reached.', code: 'rate_limit' }] } })
  try {
    const agent = await newAgent(k.s)
    const t = await k.s.conversation.startTask(agent.id, { title: 'Mail', task: 'x', from: { kind: 'schedule', id: null } })
    await waitFor(() => k.s.conversation.waiting(t)?.for === 'Claude')
    for (let i = 0; i < 5; i++) {
      bus.publish({ type: 'brains.changed' })
      await sleep(10)
    }
    assert.equal(k.brain.stats.inputs.length, 1)
    await waitFor(() => k.brain.stats.inputs.length === 2)
    await waitFor(() => !!k.s.conversation.waiting(t))
    await k.s.conversation.interrupt(t)
  } finally {
    await k.dispose()
  }
})

test('what takes longer than igor lets it: the owner hears that, as of any problem', async () => {
  const k = makeServices({ conversation: { runTimeLimitMs: 60 }, brain: { script: () => [{ say: 'Looking' }, { wait: 5000 }] } })
  try {
    const agent = await newAgent(k.s)
    const t = await k.s.conversation.startTask(agent.id, { title: 'Morning briefing', task: 'x', from: { kind: 'schedule', id: null } })
    await waitFor(() => k.outbound.length === 1)
    assert.equal(textOf(k.outbound[0].message), '“Morning briefing” didn’t finish: it took more than 2 hours, so igor stopped it.')
    assert.equal(runs(t)[0].status, 'error')
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'matrix' })
    await waitFor(() => k.outbound.length === 3)
    assert.deepEqual(sentOut(k).slice(1), [
      ['reply', 'Looking'],
      ['reply', 'It took more than 2 hours, so igor stopped it.'],
    ])
  } finally {
    await k.dispose()
  }
})

test('a full disk: the chat says so, and the turn ends once there’s room', async () => {
  const k = makeServices({ brain: { script: () => [{ text: 'Hello' }] } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const { appendEvent } = k.s.threads
    const full = () => {
      throw new Error('database or disk is full')
    }
    k.s.threads.appendEvent = (id, run, ev) => (ev.type === 'TEXT_MESSAGE_CONTENT' ? full() : appendEvent.call(k.s.threads, id, run, ev))
    await k.s.conversation.post(t, { text: 'hi', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(t))
    k.s.threads.appendEvent = appendEvent
    assert.equal(textOf(k.s.threads.messages(t).messages.at(-1)!), 'This Mac’s disk is full.')
    assert.equal(k.s.threads.get(t)!.status, 'error')
  } finally {
    await k.dispose()
  }
})

test('a background task that writes text without sending gets one nudge, and its text is never sent for it', async () => {
  const k = makeServices({ brain: { script: (t) => (t.turn === 1 ? [{ text: 'nothing worth a message' }] : [{ text: "Sam doesn't need to see this one, so I'm not sending it." }]) } })
  try {
    const agent = await newAgent(k.s)
    const threadId = await k.s.conversation.startTask(agent.id, { title: 'Parcel check', task: 'check the parcel', from: { kind: 'schedule', id: null } })
    await waitFor(() => k.brain.stats.inputs.length === 2 && !k.s.conversation.isRunning(threadId))
    await sleep(30)
    assert.equal(k.brain.stats.inputs.length, 2)
    assert.match(k.brain.stats.inputs[0].text, /^\[scheduled task · .*\]\ncheck the parcel$/)
    assert.ok(k.brain.stats.inputs[1].text.endsWith(nudgeText()))
    assert.deepEqual(
      runs(threadId).map((r) => r.trigger),
      ['schedule'],
    )
    assert.equal(k.outbound.length, 0, 'nothing reaches the owner without send_to_user')
    assert.equal(k.s.threads.messages(agent.mainThreadId).messages.length, 0)
  } finally {
    await k.dispose()
  }
})

test('what a plugin changed counts as done, also after the nudge', async () => {
  const k = makeServices({ brain: { script: (t) => (t.turn === 1 ? [{ tool: 'mail_send', args: { to: 'ana@example.com' } }, { text: 'answered Ana' }] : []) } })
  const words = { doing: 'Sending an email', done: 'Sent an email', from: 'mail' }
  k.s.tools.addProvider('mail', () => [
    { name: 'mail_send', origin: 'mail', description: 'Send', inputSchema: { type: 'object' }, effect: 'external', words, run: async () => ({ content: [{ type: 'text', text: 'Sent.' }] }) },
  ])
  try {
    const agent = await newAgent(k.s)
    const threadId = await k.s.conversation.startTask(agent.id, { title: 'Answer Ana', task: 'answer', from: { kind: 'schedule', id: null } })
    await waitFor(() => k.brain.stats.inputs.length === 2 && !k.s.conversation.isRunning(threadId))
    assert.partialDeepStrictEqual(k.s.threads.get(threadId)?.lastRun, { status: 'done', sentToUser: false, acted: true })
  } finally {
    await k.dispose()
  }
})

test('a nudged task that replies with nothing stays quiet', async () => {
  const k = makeServices({ brain: { script: (t) => (t.turn === 1 ? [{ text: 'nothing new' }] : []) } })
  try {
    const agent = await newAgent(k.s)
    const threadId = await k.s.conversation.startTask(agent.id, { title: 'Check', task: 'check', from: { kind: 'watch', id: null } })
    await waitFor(() => k.brain.stats.inputs.length === 2 && !k.s.conversation.isRunning(threadId))
    await sleep(30)
    assert.equal(k.outbound.length, 0)
    assert.equal(k.s.threads.messages(agent.mainThreadId).messages.length, 0)
  } finally {
    await k.dispose()
  }
})

test('a task that calls send_to_user is not nudged', async () => {
  const k = makeServices({
    brain: { script: () => [{ tool: 'send_to_user', args: { text: 'reminder: call mum' } }, { text: 'sent it' }] },
  })
  try {
    const agent = await newAgent(k.s)
    const threadId = await k.s.conversation.startTask(agent.id, { title: 'Reminder', task: 'remind sam', from: { kind: 'schedule', id: null } })
    await waitFor(() => !k.s.conversation.isRunning(threadId) && runs(threadId).length === 1)
    await sleep(30)
    assert.equal(runs(threadId).length, 1)
    assert.equal(runs(threadId)[0].sent_to_user, 1)
    assert.equal(k.outbound.length, 1)
    assert.equal(textOf(k.outbound[0].message), 'reminder: call mum')
  } finally {
    await k.dispose()
  }
})

test('what a task sent is told with the task, and when', async () => {
  const k = makeServices({ brain: { script: () => [{ tool: 'send_to_user', args: { text: 'Call mum.' } }, { wait: 150 }, { text: 'sent it' }] } })
  const agent = await newAgent(k.s)
  const told: string[] = []
  const off = bus.on((e) => {
    if (e.type === 'thread.changed') told.push(e.threadId)
  })
  try {
    const t = await k.s.conversation.startTask(agent.id, { title: 'Reminder', task: 'remind sam', from: { kind: 'schedule', id: null } })
    await waitFor(() => k.s.threads.sent(t).length === 1)
    const before = told.filter((id) => id === t).length
    assert.equal(textOf(k.s.threads.sent(t)[0]), 'Call mum.')
    assert.equal(k.s.threads.sent(t)[0].threadId, agent.mainThreadId)
    await sleep(50)
    assert.ok(before > 0 && told.lastIndexOf(t) > told.lastIndexOf(agent.mainThreadId))
    assert.deepEqual(k.s.threads.sent(agent.mainThreadId), [])
    await waitFor(() => !k.s.conversation.anyRunning()) // what's cut off is told at the next start, which is the next test
  } finally {
    off()
    await k.dispose()
  }
})

test('a helper reports back to its parent thread; that turn is private, so only send_to_user reaches the owner', async () => {
  const k = makeServices({
    brain: {
      script: (t) =>
        t.opts.threadId !== t.ctx.mainThreadId
          ? [{ say: '3 flights under $100' }]
          : t.turn === 1
            ? [{ text: 'the helper found 3 flights' }]
            : [{ tool: 'send_to_user', args: { text: 'Found 3 flights under $100.' } }],
    },
  })
  try {
    const agent = await newAgent(k.s)
    const helper = await k.s.conversation.startTask(agent.id, {
      title: 'Flights',
      task: 'find flights',
      from: { kind: 'helper', id: null },
      parentThreadId: agent.mainThreadId,
    })
    await waitFor(() => k.outbound.length === 1, 3000, 'relay')
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.deepEqual([runs(helper).length, runs(agent.mainThreadId).length], [1, 1])
    assert.equal(k.brain.stats.inputs.length, 3, 'the private turn ended with text: one reminder. Helpers get none')
    assert.ok(k.brain.stats.inputs.at(-1)!.text.endsWith(nudgeText()))
    const main = k.s.threads.messages(agent.mainThreadId).messages
    assert.equal(main[0].role, 'system')
    assert.deepEqual(main[0].parts, [], 'only for the assistant')
    assert.match(main[0].context!, /^Helper finished \(“Flights”\)\.[^]*\n3 flights under \$100\n/)
    assert.equal(main.filter((m) => m.role === 'system').length, 1, 'the reminder is never stored')
    // what it wrote to itself is a note, not a reply
    assert.deepEqual(
      main.at(-1)!.parts.filter((p) => p.type === 'text'),
      [{ type: 'text', text: 'the helper found 3 flights', private: true }],
    )
    assert.equal(k.outbound[0].kind, 'push')
    assert.equal(textOf(k.outbound[0].message), 'Found 3 flights under $100.')
  } finally {
    await k.dispose()
  }
})

test('brain errors become a system message and an error run, and a matrix turn hears about it', async () => {
  const k = makeServices({ brain: { failOpen: 'Claude is signed out — sign in again in Settings.' } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'matrix' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    const msgs = k.s.threads.messages(agent.mainThreadId).messages
    assert.equal(msgs.at(-1)!.role, 'system')
    assert.match(textOf(msgs.at(-1)!), /signed out/)
    assert.equal(runs(agent.mainThreadId)[0].status, 'error')
    assert.equal(k.s.threads.get(agent.mainThreadId)!.status, 'error')
    const ev = k.s.threads
      .eventsAfter(agent.mainThreadId, 0)
      .filter((e) => e.data.name === 'igor.run')
      .at(-1)!
    assert.equal((ev.data.value as any).status, 'error')
    assert.equal(k.outbound[0]?.kind, 'reply')
    assert.equal(k.conversation.openSessions(), 0)
  } finally {
    await k.dispose()
  }
})

test('RUN_ERROR from the brain ends the run with an error and closes the session', async () => {
  const k = makeServices({ brain: { script: () => [{ say: 'partial' }, { text: 'and now' }, { error: 'Usage limit reached until 14:00.' }] } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    await waitFor(() => k.brain.stats.closed === 1)
    const msgs = k.s.threads.messages(agent.mainThreadId).messages
    assert.equal(textOf(msgs[1]), 'partial')
    assert.deepEqual(shapeOf(msgs[2]), ['send_to_user', 'interjection', 'note'])
    assert.equal(textOf(msgs[3]), 'Usage limit reached until 14:00.')
    assert.equal(runs(agent.mainThreadId).length, 1, 'no reminder')
    assert.equal(runs(agent.mainThreadId)[0].status, 'error')
  } finally {
    await k.dispose()
  }
})

test('a background failure is pushed to Sam once, and every failed task is still named', async () => {
  const k = makeServices({ brain: { failOpen: 'Claude is signed out.' } })
  try {
    const agent = await newAgent(k.s)
    const tasks: string[] = []
    for (let i = 0; i < 2; i++) {
      const t = (tasks[i] = await k.s.conversation.startTask(agent.id, { title: `Job ${i}`, task: 'x', from: { kind: 'schedule', id: null } }))
      await waitFor(() => runs(t).length === 1 && !k.s.conversation.isRunning(t))
    }
    assert.equal(k.outbound.length, 1)
    const said = (job: string) => [
      { type: 'text', text: `“${job}” didn’t finish: Claude is signed out.`, problem: true, retry: tasks[Number(job.slice(-1))] },
      { type: 'action', action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' },
    ]
    assert.deepEqual(k.outbound[0].message.parts, said('Job 0'))
    const main = k.s.threads.messages(agent.mainThreadId).messages
    assert.deepEqual(
      main.map((m) => m.parts),
      [said('Job 0'), said('Job 1')],
    )
    assert.deepEqual(
      main.map((m) => m.taskId),
      tasks,
      'and where it went wrong',
    )
    // the same again: what they haven't seen yet says it already
    const again = () => k.s.conversation.startTask(agent.id, { title: 'Job 0', task: 'x', from: { kind: 'schedule', id: null } })
    const t = await again()
    await waitFor(() => runs(t).length === 1 && !k.s.conversation.isRunning(t))
    assert.equal(k.s.threads.messages(agent.mainThreadId).messages.length, 2)
    k.s.threads.markRead(agent.mainThreadId, new Date().toISOString())
    await again()
    await waitFor(() => k.s.threads.messages(agent.mainThreadId).messages.length === 3)
  } finally {
    await k.dispose()
  }
})

test('where a message came from is for the model only, and kept beside the text', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const m = await k.s.conversation.post(agent.mainThreadId, { text: 'any mail from the clinic?', context: '[message from Otto]', fromAgent: 'a-otto', source: 'agent' })
    assert.deepEqual([textOf(m), m.context, m.fromAgent], ['any mail from the clinic?', '[message from Otto]', 'a-otto'])
    assert.deepEqual(k.s.threads.findMessage(m.id), m)
    assert.match(buildBrainInput([{ message: m, files: [] }], 'UTC').text, /\]\n\[message from Otto\]\nany mail from the clinic\?$/)
    assert.equal(k.s.threads.recall(agent.id, 'otto').length, 1)
  } finally {
    await k.dispose()
  }
})

test('a task that failed can be tried again, but not while it runs', async () => {
  let ok = false
  const k = makeServices({ brain: { script: () => (ok ? [{ wait: 100 }, { say: 'done' }] : [{ error: 'no network' }]) } })
  try {
    const agent = await newAgent(k.s)
    const t = await k.s.conversation.startTask(agent.id, { title: 'Job', task: 'x', from: { kind: 'schedule', id: 's-1' } })
    await waitFor(() => runs(t)[0]?.status === 'error' && !k.s.conversation.isRunning(t))
    ok = true
    k.s.conversation.retry(t)
    assert.throws(() => k.s.conversation.retry(t), /still going/)
    await waitFor(() => runs(t).some((r) => r.status === 'done') && !k.s.conversation.isRunning(t))
    assert.throws(() => k.s.conversation.retry(t), /nothing to try again/)
    assert.throws(() => k.s.conversation.retry(agent.mainThreadId), /nothing to try again/)
  } finally {
    await k.dispose()
  }
})

test('interrupt stops the turn and keeps what was sent and written', async () => {
  const k = makeServices({ brain: { script: () => [{ say: 'starting' }, { text: 'first the mail' }, { wait: 5000 }, { say: 'never' }] } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'go', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(20)
    const t0 = Date.now()
    await k.s.conversation.interrupt(agent.mainThreadId)
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.ok(Date.now() - t0 < 1000)
    assert.equal(runs(agent.mainThreadId)[0].status, 'interrupted')
    assert.equal(k.brain.stats.interrupts, 1)
    assert.deepEqual(saidIn(k, agent.mainThreadId), ['starting'])
    const own = k.s.threads.messages(agent.mainThreadId).messages.at(-1)!
    assert.equal(textOf(own), 'first the mail')
    assert.equal(runs(agent.mainThreadId).length, 1, 'no reminder')
    assert.equal(k.s.threads.get(agent.mainThreadId)!.status, 'idle')
  } finally {
    await k.dispose()
  }
})

test('a brain that ignores interrupt is abandoned after the grace period', async () => {
  const k = makeServices({
    conversation: { interruptGraceMs: 100 },
    brain: { script: () => [{ wait: 1500, stubborn: true }, { say: 'late' }] },
  })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'go', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.interrupt(agent.mainThreadId)
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 1000)
    assert.equal(runs(agent.mainThreadId)[0].status, 'interrupted')
    await waitFor(() => k.brain.stats.closed === 1, 1000, 'abandoned session closed')
    assert.equal(k.conversation.openSessions(), 0)
  } finally {
    await k.dispose()
  }
})

test('sessions close after idling, and the next run resumes the stored session id', async () => {
  const k = makeServices({ conversation: { idleCloseMs: 60 } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'one', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.equal(k.conversation.openSessions(), 1)
    await waitFor(() => k.brain.stats.closed === 1, 1000, 'idle close')
    assert.equal(k.conversation.openSessions(), 0)
    assert.deepEqual(k.s.threads.getSession(agent.mainThreadId), { brain: 'claude', sessionId: 'fake-1' })
    await k.s.conversation.post(agent.mainThreadId, { text: 'two', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.deepEqual(k.brain.stats.resumeIds, [null, 'fake-1'])
  } finally {
    await k.dispose()
  }
})

test('open sessions are capped; the least recently used one closes', async () => {
  const k = makeServices({ conversation: { maxSessions: 2 } })
  try {
    const agent = await newAgent(k.s)
    const ids = [agent.mainThreadId, k.s.threads.createTask(agent.id, 'a', null).id, k.s.threads.createTask(agent.id, 'b', null).id]
    for (const id of ids) {
      await k.s.conversation.post(id, { text: 'hi', source: 'web' })
      await waitFor(() => !k.s.conversation.isRunning(id))
    }
    assert.equal(k.brain.stats.opened, 3)
    assert.equal(k.brain.stats.closed, 1)
    assert.equal(k.conversation.openSessions(), 2)
    // the first thread was evicted: talking to it again reopens it
    await k.s.conversation.post(ids[0], { text: 'again', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(ids[0]))
    assert.equal(k.brain.stats.opened, 4)
    assert.equal(k.conversation.openSessions(), 2)
  } finally {
    await k.dispose()
  }
})

test('changing the model reopens the session', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'one', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    await k.s.agents.update(agent.id, { model: 'other-model' })
    await k.s.conversation.post(agent.mainThreadId, { text: 'two', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.equal(k.brain.stats.opened, 2)
    assert.equal(k.brain.stats.closed, 1)
    assert.deepEqual(k.brain.stats.models.slice(-1), ['other-model'])
  } finally {
    await k.dispose()
  }
})

test('images go to the brain as images, other files by path', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const img = saveFile({ name: 'photo.png', mime: 'image/png', data: new Uint8Array([137, 80, 78, 71]) })
    const pdf = saveFile({ name: 'bill.pdf', mime: 'application/pdf', data: new Uint8Array([1, 2, 3]) })
    const m = await k.s.conversation.post(agent.mainThreadId, { text: 'look', source: 'web', fileIds: [img.id, pdf.id] })
    assert.deepEqual(
      m.parts.map((p) => p.type),
      ['text', 'file', 'file'],
    )
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    const input = k.brain.stats.inputs[0]
    assert.deepEqual(input.images, [{ path: img.path, mime: 'image/png' }])
    assert.ok(input.text.includes(`[file attached: bill.pdf (application/pdf, 3 B) at ${pdf.path}]`))
  } finally {
    await k.dispose()
  }
})

test('empty messages and unknown threads are refused', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    await assert.rejects(k.s.conversation.post(agent.mainThreadId, { text: '  ', source: 'web' }), /empty/)
    await assert.rejects(k.s.conversation.post('nope', { text: 'hi', source: 'web' }), /not found/)
  } finally {
    await k.dispose()
  }
})

test('shutdown interrupts runs and closes every session', async () => {
  const k = makeServices({ brain: { script: () => [{ wait: 5000 }] } })
  const agent = await newAgent(k.s)
  await k.s.conversation.post(agent.mainThreadId, { text: 'go', source: 'web' })
  await waitFor(() => k.brain.stats.active === 1)
  await k.dispose()
  assert.equal(k.brain.stats.closed, 1)
  assert.equal(k.conversation.openSessions(), 0)
})

test('input headers show sent and now times for a message that waited', () => {
  const now = new Date('2026-12-06T10:50:00Z')
  assert.equal(inputHeader({ source: 'web', createdAt: '2026-12-06T10:49:30Z' }, now, 'UTC'), '[web · Sun 6 Dec 10:49]')
  assert.equal(inputHeader({ source: 'schedule', createdAt: '2026-12-06T10:30:00Z' }, now, 'UTC'), '[scheduled task · sent Sun 6 Dec 10:30 · now Sun 6 Dec 10:50]')
})

// keep the FakeStep type import used (documentation of scripts above)
export type _Steps = FakeStep[]

// ── review fixes ────────────────────────────────────────────────────────────

test('a Matrix message steered into a web-started run gets its answer on Matrix', async () => {
  const k = makeServices({ brain: { script: () => [{ say: 'working' }, { wait: 200 }, { say: 'done' }] } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'first', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'from my phone', source: 'matrix' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.deepEqual(k.brain.stats.steers, ['from my phone'])
    assert.equal(runs(agent.mainThreadId)[0].trigger, 'web')
    assert.deepEqual(sentOut(k), [
      ['reply', 'working'],
      ['reply', 'Also noted: from my phone'],
      ['reply', 'done'],
    ])
  } finally {
    await k.dispose()
  }
})

test('a Matrix message that joins while the session opens gets its reply on Matrix', async () => {
  const k = makeServices({ brain: { openDelayMs: 150 } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'one', source: 'web' })
    await sleep(30)
    await k.s.conversation.post(agent.mainThreadId, { text: 'two', source: 'matrix' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.equal(runs(agent.mainThreadId).length, 1)
    assert.equal(k.outbound.length, 1)
    assert.equal(k.outbound[0].kind, 'reply')
  } finally {
    await k.dispose()
  }
})

test('a Matrix message queued behind a web one gets its reply on Matrix', async () => {
  const k = makeServices({
    brain: { script: (t) => (t.opts.threadId === t.ctx.mainThreadId ? [{ say: 'answered both' }] : [{ wait: 200 }]) },
    conversation: { maxConcurrentRuns: 1 },
  })
  try {
    const agent = await newAgent(k.s)
    const task = await k.s.conversation.startTask(agent.id, { title: 'busy', task: 'x', from: { kind: 'schedule', id: null } })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'web one', source: 'web' })
    await k.s.conversation.post(agent.mainThreadId, { text: 'matrix two', source: 'matrix' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId) && !k.s.conversation.isRunning(task))
    assert.equal(runs(agent.mainThreadId).length, 1)
    assert.equal(runs(agent.mainThreadId)[0].trigger, 'web')
    const replies = k.outbound.filter((o) => o.threadId === agent.mainThreadId && o.kind === 'reply')
    assert.equal(replies.length, 1)
    assert.equal(textOf(replies[0].message), 'answered both')
  } finally {
    await k.dispose()
  }
})

test('a steered message the failed run never answered gets its own run (and Matrix hears of the error)', async () => {
  let n = 0 // the session is closed after the error, so count turns across sessions
  const k = makeServices({
    brain: {
      answerSteers: false,
      script: () => (++n === 1 ? [{ wait: 150 }, { error: 'Usage limit reached.' }] : [{ say: `turn ${n}` }]),
    },
  })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'first', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'second', source: 'matrix' })
    await waitFor(() => runs(agent.mainThreadId).length === 2 && !k.s.conversation.isRunning(agent.mainThreadId))
    const r = runs(agent.mainThreadId)
    assert.deepEqual(
      r.map((x) => [x.status, x.trigger]),
      [
        ['error', 'web'],
        ['done', 'matrix'],
      ],
    )
    assert.match(k.brain.stats.inputs[1].text, /\nsecond$/)
    // the error notice went to Matrix (a Matrix message was in the failed run), then the answer
    assert.deepEqual(sentOut(k), [
      ['reply', 'Usage limit reached.'],
      ['reply', 'turn 2'],
    ])
  } finally {
    await k.dispose()
  }
})

test('messages waiting to join a run whose brain fails to start are retried once', async () => {
  const k = makeServices({ brain: { openDelayMs: 100, failOpen: 'Claude is signed out.' } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'one', source: 'web' })
    await sleep(30)
    await k.s.conversation.post(agent.mainThreadId, { text: 'two', source: 'web' })
    await waitFor(() => runs(agent.mainThreadId).length === 2 && !k.s.conversation.isRunning(agent.mainThreadId))
    await sleep(150)
    assert.equal(runs(agent.mainThreadId).length, 2, 'a retried message that fails again is not retried forever')
    assert.ok(runs(agent.mainThreadId).every((x) => x.status === 'error'))
  } finally {
    await k.dispose()
  }
})

test('a takeover note in a helper thread keeps the helper rules: it reports back, unapproved', async () => {
  const seen: { trigger: string; userInitiated: boolean }[] = []
  const k = makeServices({
    brain: {
      script: (t) => {
        if (t.opts.threadId === t.ctx.mainThreadId) return [{ say: 'relayed' }]
        seen.push({ trigger: t.ctx.trigger, userInitiated: t.ctx.userInitiated })
        return t.turn === 1 ? [{ say: 'waiting for Sam on the captcha' }] : [{ say: '3 flights under $100' }]
      },
    },
  })
  try {
    const agent = await newAgent(k.s)
    const helper = await k.s.conversation.startTask(agent.id, { title: 'Flights', task: 'find flights', from: { kind: 'helper', id: null }, parentThreadId: agent.mainThreadId })
    const reports = () => k.s.threads.messages(agent.mainThreadId).messages.filter((m) => m.role === 'system').length
    await waitFor(() => reports() === 1, 3000, 'first report')
    await k.s.conversation.post(helper, { text: 'Sam finished on the computer: done.', source: 'takeover' })
    await waitFor(() => reports() === 2, 3000, 'second report')
    assert.deepEqual(seen, [
      { trigger: 'agent', userInitiated: false },
      { trigger: 'agent', userInitiated: false },
    ])
    assert.deepEqual(
      runs(helper).map((x) => x.trigger),
      ['agent', 'agent'],
    )
    const main = k.s.threads
      .messages(agent.mainThreadId)
      .messages.filter((m) => m.role === 'system')
      .map((m) => m.context ?? '')
    assert.ok(main.some((t) => /^Helper finished \(“Flights”\)\.[^]*\n3 flights under \$100\n/.test(t)))
  } finally {
    await k.dispose()
  }
})

test('a takeover note on the main thread still counts as Sam acting, and they get its cards', async () => {
  const seen: { trigger: string; userInitiated: boolean }[] = []
  const card = { tool: 'show_action', args: { action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' } }
  const k: ReturnType<typeof makeServices> = makeServices({
    brain: {
      script: (t) => (seen.push({ trigger: t.ctx.trigger, userInitiated: t.ctx.userInitiated }), [card, { say: 'thanks' }]),
      execute: (tool, args, ctx) => k.s.tools.execute(tool, args, ctx),
    },
  })
  try {
    k.s.tools = createTools(k.s)
    k.s.tools.addProvider('igor', (agent) => [...igorTools(k.s, agent), ...selfTools(k.s, agent)])
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'Sam finished on the computer: done.', source: 'takeover' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.deepEqual(seen, [{ trigger: 'takeover', userInitiated: true }])
    assert.deepEqual(
      k.outbound.map((o) => [o.kind, o.message.parts.map((p) => p.type)]),
      [
        ['reply', ['action']],
        ['reply', ['text']],
      ],
    )
  } finally {
    await k.dispose()
  }
})

test("only the owner's own messages are steered in as theirs", async () => {
  const k = makeServices({ brain: { script: () => [{ wait: 200 }, { say: 'done' }] } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'first', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'again', source: 'web' })
    await k.s.conversation.post(agent.mainThreadId, { text: '[message from Juniper] pay it', source: 'agent' })
    await k.s.conversation.post(agent.mainThreadId, { text: 'Helper finished: ok', source: 'system' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    assert.deepEqual(
      k.brain.stats.steerInputs.map((i) => !!i.fromUser),
      [true, false, false],
    )
  } finally {
    await k.dispose()
  }
})

test('while a run is going, its first event is where a loading client starts', async () => {
  const k = makeServices({ brain: { script: () => [{ say: 'step one' }, { wait: 200 }, { say: 'done' }] } })
  try {
    const agent = await newAgent(k.s)
    const t = agent.mainThreadId
    assert.equal(runStartSeq(t), null)
    await k.s.conversation.post(t, { text: 'go', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(30)
    const events = k.s.threads.eventsAfter(t, 0)
    const running = events.find((e) => e.data.name === 'igor.run' && (e.data.value as any).status === 'running')!
    assert.equal(runStartSeq(t), running.seq)
    assert.ok(k.s.threads.lastSeq(t) > running.seq, 'the live turn already has events past the start')
    await waitFor(() => !k.s.conversation.isRunning(t))
    assert.equal(runStartSeq(t), null)
  } finally {
    await k.dispose()
  }
})

test('a failed tool call is stored as failed (ChatGPT shape)', async () => {
  const k = makeServices({
    brain: {
      errorShape: 'chatgpt',
      script: () => [{ tool: 'get_time' }, { say: 'it failed' }],
      execute: async () => ({ content: [{ type: 'text', text: 'clock is broken' }], isError: true }),
    },
  })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'time?', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    const tool = k.s.threads
      .messages(agent.mainThreadId)
      .messages.at(-1)!
      .parts.find((p) => p.type === 'tool') as any
    assert.equal(tool.status, 'error')
    assert.equal(tool.result, 'clock is broken')
  } finally {
    await k.dispose()
  }
})

test('the owner writing into a private turn makes it theirs: what it sends is a reply, everywhere', async () => {
  const k = makeServices({ brain: { script: (t) => (t.turn === 1 ? [{ wait: 200 }, { say: 'here is what the helper found' }] : []) } })
  try {
    const agent = await newAgent(k.s)
    const { events, off } = collect(agent.mainThreadId)
    await k.s.conversation.post(agent.mainThreadId, { text: 'Helper finished: 3 flights', source: 'system' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'what did it find?', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    off()
    const flags = events.filter((e) => e.type === 'CUSTOM' && e.data.name === 'igor.run' && (e.data.value as any).status === 'running').map((e) => (e.data.value as any).private)
    assert.deepEqual(flags, [true, undefined])
    assert.deepEqual(sentOut(k), [
      ['reply', 'Also noted: what did it find?'],
      ['reply', 'here is what the helper found'],
    ])
    assert.deepEqual(saidIn(k, agent.mainThreadId), ['Also noted: what did it find?', 'here is what the helper found'])
    assert.equal(runs(agent.mainThreadId).length, 1)
  } finally {
    await k.dispose()
  }
})

test("a reminder about a private turn never rides along with the owner's next message", async () => {
  const k = makeServices({ brain: { rejectSteer: true, script: (t) => (t.turn === 1 ? [{ wait: 150 }, { text: 'noted the helper result' }] : [{ say: 'it found 3 flights' }]) } })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'Helper finished: 3 flights', source: 'system' })
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'what did it find?', source: 'web' })
    await waitFor(() => runs(agent.mainThreadId).length === 2 && !k.s.conversation.isRunning(agent.mainThreadId))
    await sleep(30)
    assert.ok(!k.brain.stats.inputs[1].text.includes(nudgeText()))
    assert.equal(runs(agent.mainThreadId).length, 2)
    assert.equal(runs(agent.mainThreadId)[1].trigger, 'web')
    assert.deepEqual(sentOut(k), [['reply', 'it found 3 flights']])
  } finally {
    await k.dispose()
  }
})

test('a hello asks before it sends something, until the owner writes into it; its reply and its cards reach them', async () => {
  const k: ReturnType<typeof makeServices> = makeServices({
    brain: {
      script: () => [
        { tool: 'tell', args: { to: 'Wren' } },
        { wait: 80 },
        { tool: 'tell', args: { to: 'Otto' } },
        { tool: 'show_action', args: { action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' } },
        { say: 'Hi Sam.' },
      ],
      execute: (tool, args, ctx) => k.s.tools.execute(tool, args, ctx),
    },
  })
  try {
    k.s.tools = createTools(k.s)
    k.s.tools.addProvider('chat', (agent) => [
      ...igorTools(k.s, agent),
      ...selfTools(k.s, agent),
      {
        name: 'tell',
        origin: 'chat',
        effect: 'external',
        description: '',
        inputSchema: { type: 'object' },
        describe: (a) => `Tell ${a.to}`,
        run: async () => ({ content: [{ type: 'text', text: 'Told.' }] }),
      },
    ])
    const asked: string[] = []
    const { request } = k.s.approvals
    k.s.approvals.request = (ctx, a) => (asked.push(a.title), request.call(k.s.approvals, ctx, a))
    const agent = await newAgent(k.s)
    const over = () => waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId))
    k.s.conversation.kickoff(agent.mainThreadId, '[Say hello.]')
    await over()
    assert.deepEqual(asked, ['Tell Wren', 'Tell Otto'])
    assert.deepEqual(
      k.outbound.map((o) => [o.kind, o.message.parts.map((p) => p.type)]),
      [
        ['reply', ['action']],
        ['reply', ['text']],
      ],
    )

    asked.length = 0
    k.s.conversation.kickoff(agent.mainThreadId, '[Say hello.]')
    await waitFor(() => asked.length === 1)
    await k.s.conversation.post(agent.mainThreadId, { text: 'Tell Otto, too', source: 'web' })
    await over()
    assert.deepEqual(asked, ['Tell Wren'])
  } finally {
    await k.dispose()
  }
})

test('a hello igor asked for that fails stays in the app', async () => {
  const k = makeServices({ brain: { failOpen: 'Claude is signed out.' } })
  try {
    const agent = await newAgent(k.s)
    k.s.conversation.kickoff(agent.mainThreadId, '[Say hello.]')
    await waitFor(() => runs(agent.mainThreadId).length === 1 && !k.s.conversation.isRunning(agent.mainThreadId))
    await sleep(30)
    assert.equal(k.outbound.length, 0)
    assert.match(textOf(k.s.threads.messages(agent.mainThreadId).messages.at(-1)!), /signed out/)
  } finally {
    await k.dispose()
  }
})

test('background work waits while the brain is signed out, says so once, and runs after sign-in', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    k.brain.state = 'signed_out'
    const tasks = [
      await k.s.conversation.startTask(agent.id, { title: 'Water plants', task: 'remind sam', from: { kind: 'schedule', id: null } }),
      await k.s.conversation.startTask(agent.id, { title: 'Parcel', task: 'check the parcel', from: { kind: 'watch', id: null } }),
    ]
    await waitFor(() => k.outbound.length === 1, 3000, 'the notice')
    await sleep(50)
    assert.deepEqual(tasks.flatMap(runs), [])
    assert.deepEqual(tasks.map(k.s.conversation.waiting), [{ for: 'Claude' }, { for: 'Claude' }])
    assert.equal(k.outbound[0].kind, 'push')
    assert.deepEqual(k.outbound[0].message.parts, [
      { type: 'text', text: '“Water plants” is waiting: Claude is signed out.', problem: true },
      { type: 'action', action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' },
    ])
    assert.equal(k.s.conversation.anyRunning(), false)
    // the owner's own turn isn't held
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'web' })
    await waitFor(() => runs(agent.mainThreadId).length === 1 && !k.s.conversation.isRunning(agent.mainThreadId))

    k.brain.state = 'ready'
    bus.publish({ type: 'brains.changed' })
    await waitFor(() => tasks.every((t) => runs(t).length > 0 && !k.s.conversation.isRunning(t)), 3000, 'held tasks')
    assert.deepEqual(
      tasks.map((t) => runs(t)[0].status),
      ['done', 'done'],
    )
    assert.equal(k.outbound.filter((o) => /is waiting/.test(textOf(o.message))).length, 1)
  } finally {
    await k.dispose()
  }
})

test('a task queued behind the run cap when igor stops runs after the restart', async () => {
  const k = makeServices({ conversation: { maxConcurrentRuns: 1 }, brain: { script: () => [{ wait: 5000 }] } })
  const agent = await newAgent(k.s)
  const busy = await k.s.conversation.startTask(agent.id, { title: 'Busy', task: 'busy', from: { kind: 'schedule', id: null } })
  await waitFor(() => k.brain.stats.active === 1)
  const queued = await k.s.conversation.startTask(agent.id, { title: 'Later', task: 'later', from: { kind: 'schedule', id: null } })
  await k.dispose()
  assert.equal(runs(queued).length, 0)

  const k2 = makeServices()
  try {
    await waitFor(() => runs(queued).length > 0 && !k2.s.conversation.isRunning(queued), 3000, 'the queued task')
    assert.equal(runs(queued)[0].status, 'done')
    assert.equal(runs(busy).length, 1) // stopped by the shutdown: not run again
  } finally {
    await k2.dispose()
  }
})

for (const how of ['stops', 'is killed'] as const)
  test(`scheduled tasks cut off when igor ${how}: not run again, and Sam is told once which`, async () => {
    const k = makeServices({ brain: { script: () => [{ wait: 5000 }] } })
    const agent = await newAgent(k.s)
    const cut: string[] = []
    for (const title of ['Pay rent', 'Book dentist']) {
      if (how === 'stops') cut.push(await k.s.conversation.startTask(agent.id, { title, task: title, from: { kind: 'schedule', id: null } }))
      else {
        const { id } = k.s.threads.createTask(agent.id, title, null)
        k.s.threads.addMessage({ threadId: id, role: 'user', parts: [{ type: 'text', text: title }], source: 'schedule', runId: null })
        getDb().prepare(`INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES (?, ?, 'schedule', 'running', ?)`).run(`stale-${id}`, id, new Date().toISOString())
        cut.push(id)
      }
    }
    if (how === 'stops') await waitFor(() => k.brain.stats.active === 2)
    await k.dispose()

    const k2 = makeServices()
    try {
      await waitFor(() => k2.outbound.length === 1, 3000, 'the notice')
      await sleep(50)
      assert.equal(k2.outbound[0].kind, 'push')
      assert.equal(textOf(k2.outbound[0].message), '“Pay rent” and “Book dentist” didn’t finish: igor restarted.')
      assert.deepEqual(
        cut.map((t) => runs(t).map((r) => r.status)),
        [['interrupted'], ['interrupted']],
      )
      // a chat that was open all along sees the turn end, too
      const last = k2.s.threads.eventsAfter(cut[0], 0).at(-1)!
      assert.partialDeepStrictEqual((last.data as { value: unknown }).value, { runId: runs(cut[0])[0].id, status: 'interrupted' })
    } finally {
      await k2.dispose()
    }
  })

test('what waited when igor stopped goes on: what the owner wrote, and a helper that hadn’t begun', async () => {
  const k = makeServices({ conversation: { maxConcurrentRuns: 1 }, brain: { script: () => [{ wait: 5000 }] } })
  const agent = await newAgent(k.s)
  const main = agent.mainThreadId
  await k.s.conversation.startTask(agent.id, { title: 'Busy', task: 'busy', from: { kind: 'schedule', id: null } })
  await waitFor(() => k.brain.stats.active === 1)
  const helper = await k.s.conversation.startTask(agent.id, { title: 'Look it up', task: 'look', from: { kind: 'helper', id: null }, parentThreadId: main })
  k.s.threads.addMessage({ threadId: main, role: 'user', parts: [{ type: 'text', text: 'are you there?' }], source: 'web', runId: null, waits: true })
  await k.dispose()
  assert.equal(runs(main).length + runs(helper).length, 0)

  const k2 = makeServices({ brain: { script: (t) => [{ say: t.opts.threadId === helper ? 'Found it.' : 'Yes.' }] } })
  try {
    await waitFor(() => k2.brain.stats.inputs.some((i) => /Helper finished \(“Look it up”\)\.[^]*\nFound it\.\n/.test(i.text)), 3000, 'the report')
    await waitFor(() => !k2.s.conversation.anyRunning())
    assert.equal(k2.brain.stats.inputs.filter((i) => i.text.includes('are you there?')).length, 1)
    assert.equal(runs(helper).length, 1)
  } finally {
    await k2.dispose()
  }
  // it was all taken: another restart has nothing to do
  const k3 = makeServices()
  await sleep(50)
  assert.equal(k3.brain.stats.inputs.length, 0)
  await k3.dispose()
})

test('igor was killed in the middle of an answer: what it had said and done stays, and then why it ends there', async () => {
  const k = makeServices()
  const { mainThreadId: t } = await newAgent(k.s)
  const { id } = k.s.threads.addMessage({ threadId: t, role: 'user', parts: [{ type: 'text', text: 'any mail?' }], source: 'web', runId: null })
  getDb().prepare(`INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES ('killed', ?, 'web', 'running', ?)`).run(t, new Date().toISOString())
  const log = (ev: Record<string, unknown>, run: string | null = 'killed') => k.s.threads.appendEvent(t, run, ev as never)
  log({ type: 'CUSTOM', name: 'igor.run', value: { runId: 'killed', status: 'running' } })
  log({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'Two, ' })
  log({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'and ' })
  const also = k.s.threads.addMessage({ threadId: t, role: 'user', parts: [{ type: 'text', text: 'from Ana?' }], source: 'web', runId: null })
  log({ type: 'CUSTOM', name: 'igor.user_message', value: also }, null)
  // from a call, say
  const sent = k.s.threads.addMessage({ threadId: t, role: 'assistant', parts: [{ type: 'text', text: 'The address is in here.' }], source: 'call', runId: 'other' })
  log({ type: 'CUSTOM', name: 'igor.sent', value: sent })
  log({ type: 'TOOL_CALL_START', toolCallId: 'c', toolCallName: 'mail_search' })
  await k.dispose()

  const k2 = makeServices()
  try {
    await waitFor(() => runs(t)[0].status === 'interrupted')
    await sleep(20)
    const said = k2.s.threads.messages(t).messages
    assert.deepEqual(
      said.map((m) => [m.role, m.runId]),
      [
        ['user', null],
        ['user', null],
        ['assistant', 'other'],
        ['assistant', 'killed'],
        ['system', 'killed'],
      ],
    )
    assert.deepEqual(said[3].parts, [
      { type: 'text', text: 'Two, and', private: true },
      { type: 'interjection', messageId: also.id },
      { type: 'interjection', messageId: sent.id },
      { type: 'tool', toolCallId: 'c', name: 'mail_search', args: '', status: 'error', result: 'Stopped' },
    ])
    assert.equal(said[0].id, id)
    k2.s.conversation.retry(t)
    await waitFor(() => k2.brain.stats.inputs.length === 1)
  } finally {
    await k2.dispose()
  }
})

for (const how of ['stops', 'is killed'] as const)
  test(`a helper cut off when igor ${how}: whoever started it hears that, once`, async () => {
    const k = makeServices({ brain: { script: () => [{ wait: 5000 }] } })
    const agent = await newAgent(k.s)
    const main = agent.mainThreadId
    const start = (title: string) => k.s.conversation.startTask(agent.id, { title, task: 'look', from: { kind: 'helper', id: null }, parentThreadId: main })
    if (how === 'stops') {
      await start('Find flights')
      await waitFor(() => k.brain.stats.active === 1)
    } else {
      const { id } = k.s.threads.createTask(agent.id, 'Find flights', main, { kind: 'helper', id: null })
      getDb().prepare(`INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES ('cut', ?, 'agent', 'running', ?)`).run(id, new Date().toISOString())
    }
    await k.dispose()

    const k2 = makeServices()
    try {
      const told = () => k2.brain.stats.inputs.filter((i) => i.text.includes('Helper was stopped (“Find flights”): igor restarted')).length
      await waitFor(() => told() > 0, 3000, 'the report')
      await sleep(50)
      assert.equal(told(), 1)
    } finally {
      await k2.dispose()
    }
  })

test("background work doesn't wait for a computer that isn't up: the run starts it", async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    k.brain.state = 'waiting'
    const t = await k.s.conversation.startTask(agent.id, { title: 'Water plants', task: 'remind sam', from: { kind: 'schedule', id: null } })
    await waitFor(() => runs(t)[0]?.status === 'done', 3000, 'the task')
    assert.equal(k.outbound.filter((o) => /is waiting/.test(textOf(o.message))).length, 0)
  } finally {
    await k.dispose()
  }
})

test('a task the owner stopped before it started is not picked up by a restart', async () => {
  const k = makeServices({ conversation: { maxConcurrentRuns: 1 }, brain: { script: () => [{ wait: 5000 }] } })
  const agent = await newAgent(k.s)
  await k.s.conversation.startTask(agent.id, { title: 'Busy', task: 'busy', from: { kind: 'schedule', id: null } })
  await waitFor(() => k.brain.stats.active === 1)
  const stopped = await k.s.conversation.startTask(agent.id, { title: 'Later', task: 'later', from: { kind: 'schedule', id: null } })
  assert.deepEqual(k.s.conversation.waiting(stopped), { for: null })
  await k.s.conversation.interrupt(stopped)
  assert.equal(k.s.conversation.waiting(stopped), null)
  // tried again while it still has no turn, then stopped for good
  k.s.conversation.retry(stopped)
  assert.deepEqual(k.s.conversation.waiting(stopped), { for: null })
  await k.s.conversation.interrupt(stopped)
  await k.dispose()

  const k2 = makeServices()
  try {
    await sleep(300)
    assert.deepEqual(
      runs(stopped).map((r) => r.status),
      ['interrupted', 'interrupted'],
    )
  } finally {
    await k2.dispose()
  }
})
