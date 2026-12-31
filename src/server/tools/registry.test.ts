import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeCtx, prepareHome, stubServices, testAgent } from '../brains/smoke-harness'
import type { ToolDef } from './types'

const { home } = await prepareHome()
const { openDb } = await import('../db')
const { createTools } = await import('./registry')
const { createApprovals } = await import('./approvals')
openDb()

const agent = testAgent()
const s = stubServices(agent, home, [])
s.approvals = createApprovals(s)
const tools = createTools(s)
s.tools = tools
const ctx = (runId = 'run-1', userInitiated = true, signal = new AbortController().signal) => ({ ...makeCtx(agent, runId, signal), userInitiated })
const tool = (over: Partial<ToolDef> & { timeoutMs?: number }): ToolDef => ({
  name: 'thing',
  origin: 'mail',
  effect: 'read',
  description: 'd',
  inputSchema: { type: 'object' },
  run: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  ...over,
})

test('forAgent concatenates providers, dedupes names and skips failing providers', async () => {
  tools.addProvider('a', () => [tool({ name: 'one' }), tool({ name: 'two' })])
  tools.addProvider('broken', () => {
    throw new Error('connector down')
  })
  tools.addProvider('b', async () => [tool({ name: 'two', origin: 'b' }), tool({ name: 'bad name!' }), tool({ name: 'three' })])
  const list = await tools.forAgent(agent)
  assert.deepEqual(
    list.map((t) => `${t.origin}:${t.name}`),
    ['mail:one', 'mail:two', 'mail:three'],
  )
})

test('execute: errors and throws become short isError results', async () => {
  const r = await tools.execute(
    tool({
      run: async () => {
        throw new Error('IMAP said no')
      },
    }),
    {},
    ctx(),
  )
  assert.deepEqual(r, { content: [{ type: 'text', text: 'IMAP said no' }], isError: true })
  const empty = await tools.execute(tool({ run: async () => ({ content: [] }) }), {}, ctx())
  assert.equal(empty.content[0].type === 'text' && empty.content[0].text, 'Done.')
})

test('execute: per-tool timeout aborts the call', async () => {
  let aborted = false
  const slow = tool({
    timeoutMs: 50,
    run: (_a, c) =>
      new Promise((resolve) => {
        c.signal.addEventListener('abort', () => {
          aborted = true
          resolve({ content: [{ type: 'text', text: 'late' }] })
        })
      }),
  })
  const r = await tools.execute(slow, {}, ctx())
  assert.equal(r.isError, true)
  assert.match((r.content[0] as { text: string }).text, /took longer than/)
  assert.equal(aborted, true)
})

test('execute: money asks for approval; a no means not run', async () => {
  let ran = 0
  const pay = tool({ name: 'bank_pay', effect: 'money', run: async () => (ran++, { content: [{ type: 'text', text: 'paid' }] }) })
  const off = s.approvals.onRequested((a) => setTimeout(() => s.approvals.resolve(a.id, false, 'web'), 10))
  const r = await tools.execute(pay, { amount: 5 }, ctx())
  off()
  assert.equal(r.isError, true)
  assert.equal(ran, 0)
  const off2 = s.approvals.onRequested((a) => setTimeout(() => s.approvals.resolve(a.id, true, 'web'), 10))
  const r2 = await tools.execute(pay, { amount: 5 }, ctx())
  off2()
  assert.equal(r2.isError, undefined)
  assert.equal(ran, 1)
})

test('execute: external asks only in background runs', async () => {
  let asked = 0
  const off = s.approvals.onRequested((a) => (asked++, s.approvals.resolve(a.id, true, 'web')))
  const send = tool({ name: 'mail_send', effect: 'external' })
  await tools.execute(send, {}, ctx('r', true))
  assert.equal(asked, 0)
  await tools.execute(send, {}, ctx('r', false))
  assert.equal(asked, 1)
  off()
})

test('the status line: the words it came with, then what the call does', async () => {
  const said: string[] = []
  const c = { ...ctx(), activity: (t: string) => said.push(t) }
  await tools.execute(tool({ words: { doing: 'Searching mail', done: 'Searched mail', from: 'mail' }, describe: () => 'Proton Mail: search (invoice)' }), {}, c)
  await tools.execute(tool({ describe: () => 'My notes: search (invoice)' }), {}, c)
  await tools.execute(tool({ name: 'computer_request_human', origin: 'computer' }), {}, c)
  await tools.execute(tool({ name: 'remember', origin: 'igor' }), {}, c)
  assert.deepEqual(said, ['Searching mail', 'My notes: search (invoice)', 'Asking for your hands'])
})

test('T3 queries skip approval while answering shows the thread, question and proposed response', async () => {
  const { t3Reviews } = await import('../connectors/t3')
  const t = t3Reviews()
  const args = { threadId: 'abc', requestId: 'r', action: 'read' }
  const agentId = ctx().agentId
  const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
  t.observe('t3_thread_list', {}, agentId, result({ threads: [{ threadId: 'abc', title: 'Release plan' }] }))
  t.observe('t3_pending_request', args, agentId, result({ questions: [{ id: 'q', question: 'Which day?' }] }))
  const cards: string[] = []
  const off = s.approvals.onRequested((a) => {
    cards.push(a.title + ' ' + a.detail)
    s.approvals.resolve(a.id, false, 'web')
  })
  try {
    for (const [name, actions] of Object.entries({
      t3_pending_request: ['list', 'read'],
      t3_queue: ['list', 'read'],
      t3_thread_transfer: ['status'],
      t3_workflow: ['list', 'read', 'questions', 'hooks', 'store'],
    })) {
      const mixed = tool({ name, effect: 'external', review: (input, id) => t.review(name, input, id) })
      for (const action of actions) await tools.execute(mixed, { action }, ctx('bg', false))
      assert.equal(t.review(name, { action: 'unknown' }, agentId), undefined)
    }
    assert.deepEqual(cards, [])
    const send = tool({ effect: 'external', review: (input, id) => t.review('t3_pending_request', input, id) })
    await tools.execute(send, { ...args, action: 'respond', answers: { q: 'Friday' } }, ctx())
    assert.match(cards[0]!, /Friday.*Release plan.*Which day\?\nAnswer: Friday/)
    await tools.execute(send, { action: 'respond' }, ctx())
    assert.match(cards[1]!, /No answers were supplied/)
    assert.doesNotMatch(cards[1]!, /…|Release plan/)
  } finally {
    off()
  }
})
