import { makeServices, newAgent } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDb } from '../db'
import { compactEvent, ftsQuery } from './threads'
import { cleanToolName } from '@shared/fold'
import { resultText } from '@shared/tool-result'
import { RunFold } from './fold'
import { problem } from './problem'

test('event seq increases per thread and survives pruning and a restart', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const t = agent.mainThreadId
    const other = k.s.threads.createTask(agent.id, 'other', null).id
    assert.equal(k.s.threads.lastSeq(t), 0)
    for (let i = 0; i < 3; i++) k.s.threads.appendEvent(t, null, { type: 'CUSTOM', name: 'x', value: i })
    k.s.threads.appendEvent(other, null, { type: 'CUSTOM', name: 'y', value: 0 })
    assert.equal(k.s.threads.lastSeq(t), 3)
    assert.equal(k.s.threads.lastSeq(other), 1)
    assert.deepEqual(
      k.s.threads.eventsAfter(t, 1).map((e) => e.seq),
      [2, 3],
    )
    // age every event, then prune: the newest row per thread stays so seq keeps going up
    getDb().prepare(`UPDATE event SET created_at = '2000-01-01T00:00:00.000Z' WHERE thread_id = ?`).run(t)
    const pruned = (k.s.threads as any).pruneEvents()
    assert.equal(pruned, 2)
    assert.deepEqual(
      k.s.threads.eventsAfter(t, 0).map((e) => e.seq),
      [3],
    )
    const ev = k.s.threads.appendEvent(t, 'r1', { type: 'CUSTOM', name: 'x', value: 4 })
    assert.equal(ev.seq, 4)
    assert.equal(ev.runId, 'r1')
  } finally {
    await k.dispose()
  }
})

test('stored events drop raw payloads and cap long strings', () => {
  const ev = compactEvent({
    type: 'TOOL_CALL_RESULT',
    rawEvent: { huge: true },
    content: 'x'.repeat(30_000),
    parts: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
  })
  assert.equal('rawEvent' in ev, false)
  assert.ok((ev.content as string).length < 20_100)
  assert.deepEqual(ev.parts, [{ type: 'image', data: '(image omitted)', mimeType: 'image/png' }])
})

test('messages page from newest, return oldest→newest, and are searchable', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const t = agent.mainThreadId
    for (let i = 0; i < 5; i++) {
      k.s.threads.addMessage({ threadId: t, role: 'user', parts: [{ type: 'text', text: `note ${i} about the dentist` }], source: 'web', runId: null })
    }
    k.s.threads.addMessage({ threadId: t, role: 'assistant', parts: [{ type: 'text', text: 'booked "Southside Clinic" (Tue)' }], source: 'web', runId: null, externalId: 'ext-1' })
    const page = k.s.threads.messages(t, { limit: 4 })
    assert.equal(page.hasMore, true)
    assert.equal(page.messages.length, 4)
    assert.match((page.messages[3].parts[0] as any).text, /booked/)
    const older = k.s.threads.messages(t, { limit: 4, before: page.messages[0].createdAt })
    assert.ok(older.messages.every((m) => m.createdAt < page.messages[0].createdAt))
    assert.equal(k.s.threads.findByExternalId('ext-1')!.role, 'assistant')
    const hits = k.s.threads.recall(agent.id, 'dentist note')
    assert.equal(hits.length, 5)
    assert.match(hits[0].snippet, /\[dentist\]/)
    assert.equal(k.s.threads.recall(agent.id, 'Southside "Clinic" (Tue').length, 1, 'punctuation does not break the query')
    const other = await newAgent(k.s)
    assert.equal(k.s.threads.recall(other.id, 'dentist').length, 0, 'search is per agent')
  } finally {
    await k.dispose()
  }
})

test('recall: every word, else any of them, and not the same schedule task or notice again', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const t = agent.mainThreadId
    const task = k.s.threads.createTask(agent.id, 'Sweep', null).id
    const say = (threadId: string, role: 'user' | 'assistant' | 'system', source: string, parts: any[]) => k.s.threads.addMessage({ threadId, role, parts, source: source as any, runId: null })
    say(task, 'user', 'schedule', [{ type: 'text', text: 'Look for new otter mail' }])
    say(task, 'system', 'system', problem('The otter sweep didn’t finish'))
    say(t, 'assistant', 'schedule', [{ type: 'text', text: 'An otter wrote to you' }])
    assert.deepEqual(
      k.s.threads.recall(agent.id, 'otter').map((h) => h.snippet),
      ['An [otter] wrote to you'],
    )
    assert.equal(k.s.threads.recall(agent.id, 'otter wrote').length, 1)
    assert.equal(k.s.threads.recall(agent.id, 'otter badger').length, 1, 'any of the words when not all of them')
    assert.equal(k.s.threads.recall(agent.id, 'badger').length, 0)
  } finally {
    await k.dispose()
  }
})

test('task threads list newest first; sessions are stored per thread', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const a = k.s.threads.createTask(agent.id, '  First   task ', null)
    assert.equal(a.title, 'First task')
    const b = k.s.threads.createTask(agent.id, 'Second', agent.mainThreadId)
    getDb().prepare(`UPDATE thread SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(a.id)
    assert.deepEqual(
      k.s.threads.listTasks(agent.id).map((t) => t.id),
      [b.id, a.id],
    )
    assert.equal(k.s.threads.get(b.id)!.parentThreadId, agent.mainThreadId)
    assert.equal(b.from, null)
    assert.deepEqual(k.s.threads.createTask(agent.id, 'Third', null, { kind: 'schedule', id: 's-1' }).from, { kind: 'schedule', id: 's-1' })
    k.s.threads.setSession(a.id, 'chatgpt', 'sess-1')
    assert.deepEqual(k.s.threads.getSession(a.id), { brain: 'chatgpt', sessionId: 'sess-1' })
  } finally {
    await k.dispose()
  }
})

test('what the owner has seen only goes forward', async () => {
  const k = makeServices()
  try {
    const { mainThreadId } = await newAgent(k.s)
    const readAt = () => (getDb().prepare('SELECT read_at FROM thread WHERE id = ?').get(mainThreadId) as { read_at: string | null }).read_at
    assert.equal(readAt(), null)
    const { createdAt } = k.s.threads.addMessage({ threadId: mainThreadId, role: 'assistant', parts: [{ type: 'text', text: 'hi' }], source: 'web', runId: null })
    k.s.threads.markRead(mainThreadId, '2026-12-10T10:00:00.000Z')
    k.s.threads.markRead(mainThreadId, '2026-12-09T10:00:00.000Z')
    assert.equal(readAt(), '2026-12-10T10:00:00.000Z')
    // a clock that's ahead
    k.s.threads.markRead(mainThreadId, '2999-01-01T00:00:00Z')
    assert.equal(readAt(), createdAt, 'the newest there is')
  } finally {
    await k.dispose()
  }
})

test('ftsQuery quotes words and ignores empty input', () => {
  assert.equal(ftsQuery('  '), null)
  assert.equal(ftsQuery('a "b" c*'), '"a" "b" "c*"')
})

test('the fold builds ordered parts and finds the final text', () => {
  const f = new RunFold()
  const evs: any[] = [
    { type: 'RUN_STARTED' },
    { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r', delta: 'hmm' },
    { type: 'TEXT_MESSAGE_START', messageId: 'u', role: 'user' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'u', delta: 'echoed user text' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'let me ' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'look' },
    { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'mcp__proton_mail__search' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '{"q":' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '"ana"}' },
    { type: 'TOOL_CALL_END', toolCallId: 'c1' },
    { type: 'TOOL_CALL_START', toolCallId: 'sub', toolCallName: 'x', subagentRunId: 'h1' },
    { type: 'TOOL_CALL_RESULT', toolCallId: 'c1', content: JSON.stringify({ content: [{ type: 'text', text: '2 emails' }] }) },
    { type: 'TOOL_CALL_START', toolCallId: 'c2', toolCallName: 'mcp__igor__pay' },
    { type: 'TOOL_CALL_END', toolCallId: 'c2', input: { amount: 5 } },
    { type: 'TOOL_CALL_RESULT', toolCallId: 'c2', content: 'Denied by Sam' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'found ' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '2' },
    { type: 'TOOL_CALL_START', toolCallId: 'c3', toolCallName: 'react' },
  ]
  for (const e of evs) f.add(e)
  const parts = f.result()
  assert.deepEqual(parts, [
    { type: 'thinking', text: 'hmm' },
    { type: 'text', text: 'let me look' },
    { type: 'tool', toolCallId: 'c1', name: 'search', args: '{"q":"ana"}', status: 'done', result: '2 emails' },
    { type: 'tool', toolCallId: 'c2', name: 'pay', args: '{"amount":5}', status: 'denied', result: 'Denied by Sam' },
    { type: 'text', text: 'found 2' },
    { type: 'tool', toolCallId: 'c3', name: 'react', args: '', status: 'done' },
  ])
  assert.equal(f.finalText(), '', 'nothing written after the last tool call')
  f.add({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm9', delta: 'all set' })
  assert.equal(f.finalText(), 'all set')
  assert.equal((f.result({ interrupted: true })[5] as any).status, 'error')
})

test('tool names and results are cleaned for display', () => {
  assert.equal(cleanToolName('mcp__igor__send_to_user'), 'send_to_user')
  assert.equal(cleanToolName('mcp__proton_mail__search'), 'search')
  assert.equal(cleanToolName('WebSearch'), 'WebSearch')
  assert.equal(resultText([{ type: 'text', text: 'a' }, { type: 'image' }]), 'a\n[image]')
  assert.equal(resultText('one\n  two\n'), 'one\n  two', 'its lines stay')
  assert.ok(resultText('x'.repeat(50_000)).length < 5000)
})

test('streamed text and args keep only their delta, not the running total', () => {
  const text = compactEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'lo', content: 'hello' })
  assert.deepEqual(text, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'lo' })
  const chunk = compactEvent({ type: 'TEXT_MESSAGE_CHUNK', messageId: 'm', delta: 'lo', content: 'hello' })
  assert.equal('content' in chunk, false)
  const args = compactEvent({ type: 'TOOL_CALL_ARGS', toolCallId: 'c', delta: '{"a":1}', args: '{"a":1}' })
  assert.deepEqual(args, { type: 'TOOL_CALL_ARGS', toolCallId: 'c', delta: '{"a":1}' })
  // without a delta the field is the payload: kept
  assert.equal(compactEvent({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', content: 'hi' }).content, 'hi')
  assert.equal(compactEvent({ type: 'TOOL_CALL_RESULT', toolCallId: 'c', content: 'ok' }).content, 'ok')
})

test('message events keep their full text; other long strings are still capped', () => {
  const long = 'x'.repeat(25_000)
  const message = {
    id: 'm1',
    role: 'assistant',
    parts: [
      { type: 'text', text: long },
      { type: 'image', data: 'AAAA' },
    ],
  }
  for (const name of ['igor.message', 'igor.user_message']) {
    const v = compactEvent({ type: 'CUSTOM', name, value: message }).value as any
    assert.equal(v.parts[0].text, long)
    assert.equal(v.parts[1].data, '(image omitted)')
  }
  const other = compactEvent({ type: 'CUSTOM', name: 'igor.activity', value: { text: long } }).value as any
  assert.match(other.text, /… \(truncated\)$/)
  const result = compactEvent({ type: 'TOOL_CALL_RESULT', toolCallId: 'c', content: long })
  assert.ok((result.content as string).length < 21_000)
})

test('failed and denied tool calls are recorded as such for both brains', () => {
  const run = (result: Record<string, unknown>) => {
    const f = new RunFold()
    f.add({ type: 'TOOL_CALL_START', toolCallId: 'c', toolCallName: 'mcp__igor__mail_send' })
    f.add({ type: 'TOOL_CALL_RESULT', toolCallId: 'c', ...result })
    return f.result()[0] as any
  }
  const denial = "Not approved: Sam declined this (or didn't answer in time), so it was not done. Don't retry unless they ask."
  // Claude (translateSdkStream): top-level state
  assert.equal(run({ content: 'SMTP refused', state: 'output-error' }).status, 'error')
  const claudeDenied = run({ content: denial, state: 'output-error' })
  assert.equal(claudeDenied.status, 'denied')
  assert.equal(claudeDenied.result, denial)
  // ChatGPT (TanStack chat): {"error":…} content + metadata.tanstack.state
  const gptErr = run({ content: JSON.stringify({ error: 'SMTP refused' }), metadata: { tanstack: { state: 'output-error' } } })
  assert.equal(gptErr.status, 'error')
  assert.equal(gptErr.result, 'SMTP refused')
  assert.equal(run({ content: JSON.stringify({ error: denial }), metadata: { tanstack: { state: 'output-error' } } }).status, 'denied')
  // a CLI-wrapped error still counts
  assert.equal(run({ content: `<tool_use_error>${denial}</tool_use_error>`, state: 'output-error' }).status, 'denied')
  // success stays done
  assert.equal(run({ content: 'sent' }).status, 'done')
  assert.equal(run({ content: JSON.stringify({ ok: true, error: null }) }).status, 'done')
})
