// What the owner hasn't seen, the last thing said, and what their apps tell them about.
import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessagePart } from '@shared/types'
import { bus } from '../bus'
import { createTakeovers } from '../computer/takeover'
import { computerTools } from '../computer/tools'
import { getDb } from '../db'
import { news } from '../http/news'
import { ownerTimezone } from '../owner'
import { schedulerStore } from '../scheduler/scheduler'
import { plain } from './visible'

type Kit = ReturnType<typeof makeServices>
const idle = (k: Kit, threadId: string) => waitFor(() => !k.s.conversation.isRunning(threadId))
const later = () => new Date(Date.now() + 60_000).toISOString()
const write = (k: Kit, threadId: string, parts: MessagePart[] | string, role: 'assistant' | 'user' | 'system' = 'assistant') =>
  k.s.threads.addMessage({ threadId, role, parts: typeof parts === 'string' ? [{ type: 'text', text: parts }] : parts, source: role === 'user' ? 'web' : 'schedule', runId: null })
/** how often the app is told about this chat while `what` happens */
async function changes(threadId: string, what: () => unknown) {
  let n = 0
  const off = bus.on((e) => void (e.type === 'thread.changed' && e.threadId === threadId && n++))
  await what()
  off()
  return n
}

test('unread: what an assistant said that can be seen, since the owner last looked', async () => {
  const k = makeServices()
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const unread = () => k.s.threads.get(t)!.unread
    assert.equal(unread(), 0)
    write(k, t, 'Hello.')
    write(k, t, [{ type: 'file', fileId: 'f', name: 'ticket.pdf', mime: 'application/pdf', size: 1 }])
    write(k, t, [{ type: 'action', action: 'open_settings', title: 'Settings' }])
    assert.equal(unread(), 3, 'all of it since the chat began')
    // nothing to see
    write(k, t, [{ type: 'text', text: 'a note to myself', private: true }])
    write(k, t, [{ type: 'thinking', text: 'hm' }])
    write(k, t, [{ type: 'text', text: '  ' }])
    write(k, t, 'igor restarted.', 'system')
    write(k, t, 'mine', 'user')
    assert.equal(unread(), 3)

    const [, second] = k.s.threads.messages(t).messages
    assert.equal(await changes(t, () => k.s.threads.markRead(t, second.createdAt)), 1)
    assert.equal(unread(), 1)
    // seen twice, from another device with an older page, and what has nothing new in it: not a word
    assert.equal(await changes(t, () => k.s.threads.markRead(t, second.createdAt)), 0)
    assert.equal(await changes(t, () => k.s.threads.markRead(t, k.s.threads.messages(t).messages[0].createdAt)), 0)
    assert.equal(unread(), 1)
    assert.equal(await changes(t, () => k.s.threads.markRead(t, later())), 1)
    assert.equal(await changes(t, () => k.s.threads.markRead(t, later())), 0)
    assert.equal(unread(), 0)
    // what comes after a clock that's ahead still counts
    write(k, t, 'One more thing.')
    assert.equal(unread(), 1)
  } finally {
    await k.dispose()
  }
})

test("a private turn isn't unread, what it sends is, and writing from anywhere reads it", async () => {
  const k = makeServices({
    brain: {
      script: (t) =>
        /water/.test(t.input.text)
          ? [{ tool: 'send_to_user', args: { text: 'Water the plants.' } }, { text: 'sent' }]
          : /thanks/.test(t.input.text)
            ? [{ text: 'they are glad' }, { say: 'You’re welcome.' }]
            : [{ text: 'just thinking' }],
    },
  })
  try {
    const agent = await newAgent(k.s)
    const t = agent.mainThreadId
    const unread = () => k.s.threads.get(t)!.unread
    await k.s.conversation.post(t, { text: 'psst', source: 'agent' })
    await idle(k, t)
    assert.equal(unread(), 0)

    const remind = () => k.s.conversation.startTask(agent.id, { title: 'Plants', task: 'water', from: { kind: 'schedule', id: 's' } })
    await remind()
    await waitFor(() => unread() === 1)
    const [sent] = k.s.threads.messages(t).messages.slice(-1)
    assert.ok(sent.taskId, 'and where it is from')

    for (const source of ['matrix', 'web'] as const) {
      await k.s.conversation.post(t, { text: 'thanks', source })
      assert.equal(unread(), 0, source)
      await idle(k, t)
      assert.equal(unread(), 1, 'its answer')
    }
    // not the owner's
    await k.s.conversation.post(t, { text: 'me again', source: 'agent' })
    await k.s.conversation.post(t, { text: '', context: 'They finished on the computer.', source: 'takeover' })
    assert.equal(unread(), 1)
  } finally {
    await k.dispose()
  }
})

test('what goes wrong is unread unless it was their own turn', async () => {
  const k = makeServices({ brain: { script: () => [{ error: 'Claude is signed out.' }] } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    for (const [source, unread] of [
      ['web', 0],
      ['agent', 1],
    ] as const) {
      await k.s.conversation.post(t, { text: 'psst', source })
      await idle(k, t)
      assert.equal(k.s.threads.get(t)!.unread, unread, source)
    }
  } finally {
    await k.dispose()
  }
})

test('last: the newest thing either side said, in one line', async () => {
  const k = makeServices()
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const last = () => k.s.threads.get(t)!.last
    assert.equal(last(), null)
    const { createdAt } = write(
      k,
      t,
      '## Friday\n\n- **Dinner** at [Corner Bistro](https://example.com)\n- [ ] call them\n\n| Place | Time |\n|---|---:|\n| Bistro | 21:00 |\n\n```sh\nopen -a "my_file_name"\n```',
    )
    assert.deepEqual(last(), { text: 'Friday Dinner at Corner Bistro call them Place Time Bistro 21:00 open -a "my_file_name"', at: createdAt, role: 'assistant' })
    write(k, t, 'Great', 'user')
    assert.equal(last()!.role, 'user')
    // not said to anybody, or by igor
    write(k, t, [{ type: 'text', text: 'hm', private: true }])
    write(k, t, 'igor restarted.', 'system')
    k.s.threads.addMessage({ threadId: t, role: 'user', parts: [{ type: 'text', text: 'from Otto' }], source: 'agent', runId: null })
    assert.equal(last()!.text, 'Great')
    write(k, t, [{ type: 'file', fileId: 'f', name: 'ticket.pdf', mime: 'application/pdf', size: 1 }])
    assert.equal(last()!.text, 'ticket.pdf')
    write(k, t, `${'x'.repeat(138)}🎉🎉`)
    assert.equal(last()!.text, `${'x'.repeat(138)}…`, 'never half an emoji')
  } finally {
    await k.dispose()
  }
})

test('plain words of a Markdown text', () => {
  assert.equal(plain('a **b** _c_ *d* ~~e~~ `f` 2 * 3 * 4 snake_case_name __init__'), 'a b c d e f 2 * 3 * 4 snake_case_name init')
  assert.equal(plain('> quoted\n> - [x] done\n1. first'), 'quoted done 1. first')
})

test('each message is later than the one before it, however fast they come', async () => {
  const k = makeServices()
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const at = Array.from({ length: 50 }, (_, i) => write(k, t, `${i}`).createdAt)
    assert.equal(new Set(at).size, 50)
    assert.deepEqual(at, at.toSorted())
  } finally {
    await k.dispose()
  }
})

test('a chat of 10,000 messages: both are still one quick question', async () => {
  const k = makeServices()
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const note = JSON.stringify([
      { type: 'text', text: 'a note', private: true },
      { type: 'tool', toolCallId: 'c', name: 'x', args: '{}', result: 'r'.repeat(300), status: 'done' },
    ])
    const add = getDb().prepare(`INSERT INTO message (id, thread_id, role, parts, source, created_at) VALUES (?, ?, 'assistant', ?, 'schedule', ?)`)
    const start = Date.now() - 10_000
    getDb().exec('BEGIN')
    for (let i = 0; i < 10_000; i++) add.run(`big-${i}`, t, i < 9_000 ? JSON.stringify([{ type: 'text', text: `message ${i}` }]) : note, new Date(start + i).toISOString())
    getDb().exec('COMMIT')
    // the chat was looked at a while ago, and its last thousand messages are notes
    k.s.threads.markRead(t, new Date(start + 8_900).toISOString())
    const time = () => {
      const from = performance.now()
      const { unread, last } = k.s.threads.get(t)!
      assert.deepEqual([unread, last?.text], [99, 'message 8999'])
      return performance.now() - from
    }
    const ms = Array.from({ length: 20 }, time).toSorted((a, b) => a - b)[10]
    console.log(`unread and last among 10,000 messages: ${ms.toFixed(2)} ms`)
    assert.ok(ms < 25, `${ms} ms`)
  } finally {
    await k.dispose()
  }
})

test('the news are what is unread and nobody asked for, the same after a restart, and gone once read', async () => {
  let failing = false
  const k = makeServices({
    brain: {
      script: (t) => (failing ? [{ error: 'Claude is signed out.' }] : /water/.test(t.input.text) ? [{ tool: 'send_to_user', args: { text: 'Water the plants.' } }] : [{ say: 'Sure.' }]),
    },
  })
  getDb().exec("UPDATE thread SET read_at = '2999-01-01' WHERE kind = 'main'")
  const texts = () => news(k.s).map((n) => n.text)
  const agent = await newAgent(k.s, 'Juniper')
  const t = agent.mainThreadId
  // the answer to the owner's own turn isn't: they wait for it
  await k.s.conversation.post(t, { text: 'hi', source: 'web' })
  await idle(k, t)
  assert.equal(k.s.threads.get(t)!.unread, 1)
  assert.deepEqual(texts(), [])

  const run = async (title: string, task: string) => {
    const id = await k.s.conversation.startTask(agent.id, { title, task, from: { kind: 'schedule', id: title } })
    await idle(k, id)
  }
  await run('Plants', 'water')
  failing = true
  for (const job of ['Mail', 'Parcel', 'News']) await run(job, 'x')
  // ten that fail for one reason are one notice
  const all = news(k.s)
  assert.deepEqual(
    all.map((n) => n.text),
    ['Water the plants.', '“Mail” didn’t finish: Claude is signed out.'],
  )
  assert.equal(k.s.threads.get(t)!.unread, 5, 'and so is the chat: the answer, the plants and three that failed')
  assert.equal(k.s.threads.get(t)!.last!.text, '“News” didn’t finish: Claude is signed out.')
  assert.deepEqual([all[0].from, all[0].path], ['Juniper', `/a/${agent.slug}?m=${all[0].id}`])
  await k.dispose()

  const k2 = makeServices()
  try {
    assert.deepEqual(news(k2.s), all)
    k2.s.threads.markRead(t, later())
    assert.deepEqual(news(k2.s), [])
  } finally {
    await k2.dispose()
  }
})

test('the owner wrote into a turn that began without them: its answer is theirs, what it sent before is news', async () => {
  const k = makeServices({ brain: { script: () => [{ tool: 'send_to_user', args: { text: 'The parcel is here.' } }, { wait: 150 }, { say: 'Yes, at the door.' }], answerSteers: false } })
  getDb().exec("UPDATE thread SET read_at = '2999-01-01' WHERE kind = 'main'")
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: '', context: 'Helper finished: the parcel came', source: 'system' })
    await waitFor(() => k.s.threads.get(t)!.unread === 1)
    assert.deepEqual(
      news(k.s).map((n) => n.text),
      ['The parcel is here.'],
    )
    await sleep(20)
    await k.s.conversation.post(t, { text: 'at the door?', source: 'matrix' })
    await idle(k, t)
    assert.equal(k.s.threads.get(t)!.unread, 1)
    assert.equal(k.s.threads.get(t)!.last!.text, 'Yes, at the door.')
    assert.deepEqual(news(k.s), [])
  } finally {
    await k.dispose()
  }
})

test('a hand needed on the computer: one card, news until it had one, and not from “another assistant”', async () => {
  const k = makeServices()
  getDb().exec("UPDATE thread SET read_at = '2999-01-01' WHERE kind = 'main'")
  try {
    const agent = await newAgent(k.s)
    const t = agent.mainThreadId
    const takeovers = createTakeovers(k.s)
    const [tool] = computerTools(k.s, agent, { requestTakeover: (o) => takeovers.request(o) })
    const run = (id: string) => (getDb().prepare("INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES (?, ?, 'web', 'running', ?)").run(id, t, new Date().toISOString()), id)
    const ctx = { agentId: agent.id, threadId: t, mainThreadId: t, runId: run('r-hand'), trigger: 'web' } as any
    await tool.run({ reason: 'Solve the captcha' }, ctx)
    await tool.run({ reason: 'Solve the captcha' }, ctx)
    const cards = k.s.threads.messages(t).messages
    assert.equal(cards.length, 1)
    const [card] = cards
    const token = card.parts[0].type === 'action' ? card.parts[0].target! : ''
    assert.deepEqual(
      [card.source, card.role, card.parts],
      ['web', 'assistant', [{ type: 'action', action: 'take_over', target: token, title: 'I need you on the computer', note: 'Solve the captcha' }]],
    )
    assert.deepEqual(
      news(k.s).map((n) => n.text),
      ['I need you on the computer: Solve the captcha'],
    )
    await takeovers.finish(token, 'done')
    assert.deepEqual(news(k.s), [])
    const [note] = k.s.threads.messages(t).messages.slice(-1)
    assert.deepEqual([note.role, note.parts], ['system', []], 'for the assistant only')
    await idle(k, t)
  } finally {
    getDb().exec("DELETE FROM run WHERE id = 'r-hand'")
    await k.dispose()
  }
})

test('a todo whose time has come is news until it is done, and the main chat counts the tasks that go', async () => {
  const k = makeServices({ brain: { script: () => [{ wait: 150 }, { say: 'Done.' }] } })
  try {
    const agent = await newAgent(k.s, 'Juniper')
    k.s.threads.markRead(agent.mainThreadId, later())
    const due = (ms: number) => new Date(Date.now() + ms).toLocaleString('sv', { timeZone: ownerTimezone() }).slice(0, 16).replace(' ', 'T')
    const { id } = schedulerStore.addTodo(agent.id, { text: 'Parcel', due: due(-120_000) })
    for (const [text, at] of [
      ['Later', due(3600_000)],
      ['Long ago', due(-3 * 86_400_000)],
      ['Any time today', due(0).slice(0, 10)],
    ])
      schedulerStore.addTodo(agent.id, { text, due: at })
    assert.deepEqual(
      news(k.s).map((n) => [n.from, n.text, n.path]),
      [['Juniper', 'Parcel', `/a/${agent.slug}?panel=todos`]],
    )
    schedulerStore.updateTodo(id, { done: true })
    assert.deepEqual(news(k.s), [])

    const task = await k.s.conversation.startTask(agent.id, { title: 'Flights', task: 'x', from: { kind: 'schedule', id: 'f' } })
    await waitFor(() => k.s.threads.get(agent.mainThreadId)!.working === 1)
    await idle(k, task)
    assert.equal(k.s.threads.get(agent.mainThreadId)!.working, 0)
  } finally {
    await k.dispose()
  }
})
