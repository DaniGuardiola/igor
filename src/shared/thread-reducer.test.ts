import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MessagesPage } from '@shared/api'
import type { Approval, Message, ThreadEvent } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { emptyThread, isHiddenTool, LIVE_PREFIX, threadActivity, threadReducer, type ThreadState } from './thread-reducer'

let seq = 0
const ev = (type: string, data: Record<string, unknown> = {}, runId: string | null = 'r1'): ThreadEvent => ({
  seq: ++seq,
  runId,
  type,
  data: { type, ...data },
})
const custom = (name: string, value: unknown, runId: string | null = 'r1') => ev('CUSTOM', { name, value }, runId)

const msg = (over: Partial<Message>): Message => ({
  id: 'm' + Math.random().toString(36).slice(2),
  threadId: 't1',
  role: 'user',
  parts: [{ type: 'text', text: 'hi' }],
  source: 'web',
  runId: null,
  taskId: null,
  fromAgent: null,
  context: null,
  createdAt: new Date().toISOString(),
  ...over,
})

const page = (messages: Message[], over: Partial<MessagesPage> = {}): MessagesPage => ({
  messages,
  approvals: [],
  outcomes: {},
  hasMore: false,
  hasNewer: false,
  running: false,
  lastSeq: 100,
  ...over,
})

function loaded(messages: Message[] = [], running = false): ThreadState {
  seq = 100
  return threadReducer(emptyThread, { type: 'reset', page: page(messages, { running }) })
}

const apply = (s: ThreadState, ...events: ThreadEvent[]) => threadReducer(s, { type: 'events', events })

test('streams text, reasoning and tool steps into one live turn', () => {
  let s = loaded()
  s = apply(
    s,
    ev('RUN_STARTED', { runId: 'r1' }),
    ev('REASONING_MESSAGE_START', { messageId: 'th1' }),
    ev('REASONING_MESSAGE_CONTENT', { messageId: 'th1', delta: 'Let me ' }),
    ev('REASONING_MESSAGE_CONTENT', { messageId: 'th1', delta: 'look.' }),
    ev('REASONING_MESSAGE_END', { messageId: 'th1' }),
    ev('TOOL_CALL_START', { toolCallId: 'c1', toolCallName: 'mail_query' }),
    ev('TOOL_CALL_ARGS', { toolCallId: 'c1', delta: '{"query":' }),
    ev('TOOL_CALL_ARGS', { toolCallId: 'c1', delta: '"invoice"}' }),
    ev('TOOL_CALL_END', { toolCallId: 'c1' }),
  )
  assert.equal(s.running, true)
  assert.equal(s.live?.parts.length, 2)
  assert.deepEqual(s.live?.parts[0], { type: 'thinking', text: 'Let me look.' })
  const tool = s.live?.parts[1]
  assert.equal(tool?.type, 'tool')
  if (tool?.type === 'tool') {
    assert.equal(tool.args, '{"query":"invoice"}')
    assert.equal(tool.status, 'running')
  }
  s = apply(
    s,
    ev('TOOL_CALL_RESULT', { toolCallId: 'c1', content: 'Found 2 mails' }),
    ev('TEXT_MESSAGE_START', { messageId: 'a1', role: 'assistant' }),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a1', delta: 'You have ' }),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a1', delta: 'two.' }),
    ev('TEXT_MESSAGE_END', { messageId: 'a1' }),
  )
  assert.equal(s.live?.parts.length, 3)
  const t = s.live?.parts[1]
  if (t?.type === 'tool') assert.equal(t.status, 'done')
  assert.deepEqual(s.live?.parts[2], { type: 'text', text: 'You have two.' })
  assert.equal(s.lastSeq, seq)
})

test('igor.message replaces the live turn with the stored message', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'draft' }))
  const final = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'text', text: 'final' }] })
  s = apply(s, custom('igor.message', final), ev('RUN_FINISHED', { outcome: { type: 'success' } }))
  assert.equal(s.live, null)
  assert.equal(s.running, false)
  assert.equal(s.messages.length, 1)
  assert.equal(s.messages[0].id, final.id)
})

test('RUN_FINISHED before igor.message keeps the live text until the stored one arrives', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'hello' }), ev('RUN_FINISHED'))
  assert.equal(s.running, false)
  assert.equal(s.live?.status, 'done')
  assert.equal(s.live?.parts.length, 1)
  const final = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'text', text: 'hello' }] })
  s = apply(s, custom('igor.message', final))
  assert.equal(s.live, null)
  assert.deepEqual(
    s.messages.map((m) => m.id),
    [final.id],
  )
})

test('ignores duplicate and old events by seq', () => {
  let s = loaded()
  const start = ev('RUN_STARTED')
  const e = ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'x' })
  s = apply(s, start, e, e)
  assert.deepEqual(s.live?.parts, [{ type: 'text', text: 'x' }])
  const old: ThreadEvent = { seq: 5, runId: 'r1', type: 'TEXT_MESSAGE_CONTENT', data: { messageId: 'a', delta: 'old' } }
  s = apply(s, old)
  assert.deepEqual(s.live?.parts, [{ type: 'text', text: 'x' }])
})

test('user messages from Matrix append, and dedupe against the page', () => {
  const existing = msg({ id: 'u1', createdAt: '2026-12-06T08:00:00.000Z' })
  let s = loaded([existing])
  s = apply(s, custom('igor.user_message', existing, null))
  assert.equal(s.messages.length, 1)
  const fromMatrix = msg({ id: 'u2', source: 'matrix', createdAt: '2026-12-06T08:01:00.000Z' })
  s = apply(s, custom('igor.user_message', fromMatrix, null))
  assert.deepEqual(
    s.messages.map((m) => m.id),
    ['u1', 'u2'],
  )
})

test('a message sent during a run shows inside the live turn, then lands in the list', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TOOL_CALL_START', { toolCallId: 'c', toolCallName: 'calendar_search' }))
  const steer = msg({ id: 'steer', createdAt: new Date(Date.now() + 1000).toISOString() })
  s = apply(s, custom('igor.user_message', steer))
  assert.equal(s.messages.length, 0)
  assert.equal(s.live?.interjections.length, 1)
  assert.equal(s.live?.interjections[0].at, 1)
  const final = msg({ role: 'assistant', runId: 'r1', createdAt: new Date(Date.now() + 5000).toISOString() })
  s = apply(s, custom('igor.message', final), ev('RUN_FINISHED'))
  assert.deepEqual(
    s.messages.map((m) => m.id),
    ['steer', final.id],
  )
})

test('approvals and takeovers upsert by id and drive the activity', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'))
  assert.equal(threadActivity(s), 'working')
  const approval = {
    id: 'ap1',
    agentId: 'a',
    threadId: 't1',
    runId: 'r1',
    toolName: 'mail_send',
    title: 'Send an email to Ana',
    detail: '...',
    effect: 'external' as const,
    status: 'pending' as const,
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolvedVia: null,
  }
  s = apply(s, custom('igor.approval', approval))
  assert.equal(threadActivity(s), 'approval')
  s = apply(s, custom('igor.approval', { ...approval, status: 'approved', resolvedVia: 'matrix' }))
  assert.equal(s.approvals.length, 1)
  assert.equal(s.approvals[0].status, 'approved')
  assert.equal(threadActivity(s), 'working')
})

test('activity line updates in place and clears when the run ends', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), custom('igor.activity', 'Browsing booking.com'))
  assert.equal(s.activity, 'Browsing booking.com')
  s = apply(s, custom('igor.activity', { text: 'Filling the form' }))
  assert.equal(s.activity, 'Filling the form')
  s = apply(s, ev('RUN_FINISHED'))
  assert.equal(s.activity, null)
})

test('errors and stops are remembered per run; empty runs leave nothing behind', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('RUN_ERROR', { message: 'Claude is signed out' }))
  assert.equal(s.live, null)
  assert.partialDeepStrictEqual(s.outcomes.r1, { status: 'error', error: 'Claude is signed out' })
  s = apply(s, ev('RUN_STARTED', {}, 'r2'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'half' }, 'r2'))
  s = apply(s, custom('igor.run', { runId: 'r2', status: 'interrupted', at: '2026-12-06T08:00:00.000Z' }, 'r2'))
  assert.deepEqual(s.outcomes.r2, { status: 'interrupted', error: null, at: '2026-12-06T08:00:00.000Z' })
  assert.equal(s.live?.status, 'interrupted')
})

test('a new run retires an unfinished live turn as a temporary message', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'one' }), ev('RUN_ERROR', { message: 'x' }))
  s = apply(s, ev('RUN_STARTED', {}, 'r2'))
  assert.equal(s.messages.length, 1)
  assert.equal(s.messages[0].id, LIVE_PREFIX + 'r1')
  assert.equal(s.live?.runId, 'r2')
  // its stored version later replaces the temporary copy
  const final = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'text', text: 'one' }] })
  s = apply(s, custom('igor.message', final, 'r1'))
  assert.equal(s.messages.filter((m) => m.runId === 'r1').length, 1)
  assert.equal(s.live?.runId, 'r2')
})

test('content events for a run already stored are ignored (replay after reconnect)', () => {
  const stored = msg({ role: 'assistant', runId: 'r1' })
  let s = loaded([stored])
  s = apply(s, ev('RUN_STARTED'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'dup' }))
  assert.equal(s.live, null)
})

test('a content event without RUN_STARTED (joined mid-run) starts a live turn', () => {
  let s = loaded([], true)
  s = apply(s, ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'mid' }))
  assert.equal(s.live?.runId, 'r1')
  assert.equal(s.running, true)
})

test('tool results are clipped to keep memory bounded', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TOOL_CALL_START', { toolCallId: 'c', toolCallName: 'computer_shell' }), ev('TOOL_CALL_RESULT', { toolCallId: 'c', content: 'x'.repeat(50_000) }))
  const p = s.live?.parts[0]
  assert.ok(p?.type === 'tool' && p.result && p.result.length < 5000)
})

test('what was answered and what was stopped comes with the messages, and an asking told again doesn’t undo the answer', () => {
  const ok = { id: 'ap1', runId: 'r0', status: 'approved', always: true } as Approval
  const stopped = { status: 'interrupted', error: null, at: '2026-12-06T08:00:00.000Z' } as const
  let s = threadReducer(emptyThread, { type: 'reset', page: page([msg({})], { approvals: [ok], outcomes: { r0: stopped } }) })
  s = apply(s, { ...custom(IgorEvent.approval, { ...ok, status: 'pending', always: false }, 'r0'), seq: 101 })
  assert.deepEqual([s.approvals, s.outcomes], [[ok], { r0: stopped }])
  const older = { ...ok, id: 'ap0' }
  s = threadReducer(s, { type: 'prepend', page: page([], { approvals: [older], outcomes: { r: stopped } }) })
  assert.deepEqual(
    [s.approvals.map((a) => a.id), Object.keys(s.outcomes)],
    [
      ['ap1', 'ap0'],
      ['r0', 'r'],
    ],
  )
})

test('prepend adds older messages without duplicates', () => {
  const a = msg({ id: 'a', createdAt: '2026-12-06T08:00:00.000Z' })
  const b = msg({ id: 'b', createdAt: '2026-12-06T09:00:00.000Z' })
  let s = loaded([b])
  s = threadReducer(s, { type: 'prepend', page: page([a, b]) })
  assert.deepEqual(
    s.messages.map((m) => m.id),
    ['a', 'b'],
  )
})

// --- tool deliveries mid-run (send_file, send_to_user, computer_request_human) ----------------

test('a message a tool delivers mid-run shows inside the live turn and the run keeps streaming', () => {
  let s = loaded()
  s = apply(
    s,
    ev('RUN_STARTED'),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'Sending it.' }),
    ev('TEXT_MESSAGE_END', { messageId: 'a' }),
    ev('TOOL_CALL_START', { toolCallId: 'c1', toolCallName: 'send_file' }),
    ev('TOOL_CALL_END', { toolCallId: 'c1' }),
  )
  const delivered = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'file', fileId: 'f1', name: 'a.pdf', mime: 'application/pdf', size: 1 }] })
  s = apply(s, custom('igor.message', delivered))
  // the live turn is still there, with the delivery where it happened
  assert.equal(s.live?.status, 'running')
  assert.equal(s.live?.parts.length, 2)
  assert.deepEqual(
    s.live?.interjections.map((i) => [i.at, i.message.id]),
    [[2, delivered.id]],
  )
  // later events of the same run still stream
  s = apply(s, ev('TOOL_CALL_RESULT', { toolCallId: 'c1', content: 'sent' }), ev('TEXT_MESSAGE_CONTENT', { messageId: 'b', delta: 'Done.' }))
  assert.equal(s.live?.parts.length, 3)
  assert.equal(s.live?.pendingFold, null)
  // RUN_FINISHED, then the folded message (with the tool step), then igor.run
  const final = msg({
    role: 'assistant',
    runId: 'r1',
    parts: [
      { type: 'text', text: 'Sending it.' },
      { type: 'tool', toolCallId: 'c1', name: 'send_file', args: '', status: 'done', result: 'sent' },
      { type: 'text', text: 'Done.' },
    ],
  })
  s = apply(s, ev('RUN_FINISHED'), custom('igor.message', final), custom('igor.run', { runId: 'r1', status: 'done' }))
  assert.equal(s.live, null)
  assert.deepEqual(
    s.messages.map((m) => m.id),
    [delivered.id, final.id],
  )
  // replayed content of the finished run is ignored
  s = apply(s, ev('TEXT_MESSAGE_CONTENT', { messageId: 'z', delta: 'late' }))
  assert.equal(s.live, null)
})

test('a tool-less final message before RUN_FINISHED still replaces the live turn when the run ends', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'hi' }))
  const final = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'text', text: 'hi' }] })
  s = apply(s, custom('igor.message', final), custom('igor.run', { runId: 'r1', status: 'error', error: 'boom' }))
  assert.equal(s.live, null)
  assert.deepEqual(
    s.messages.map((m) => m.id),
    [final.id],
  )
  assert.equal(s.outcomes.r1?.status, 'error')
})

test('a final message carrying the run tool steps replaces the live turn even before RUN_FINISHED', () => {
  let s = loaded()
  s = apply(s, ev('RUN_STARTED'), ev('TOOL_CALL_START', { toolCallId: 'c1', toolCallName: 'mail_query' }))
  const final = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'tool', toolCallId: 'c1', name: 'mail_query', args: '', status: 'done' }] })
  s = apply(s, custom('igor.message', final))
  assert.equal(s.live, null)
  assert.equal(s.messages.length, 1)
})

test('after a reload mid-run, a delivered message in the page does not close the run', () => {
  const delivered = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'text', text: 'Here is the link' }] })
  let s = loaded([delivered], true)
  s = apply(s, ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'more' }))
  assert.equal(s.live?.runId, 'r1')
  assert.equal(s.live?.parts.length, 1)
})

test('a run finished in the page (thread idle) ignores replayed content', () => {
  const stored = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'text', text: 'Here is the link' }] })
  let s = loaded([stored], false)
  s = apply(s, ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'dup' }))
  assert.equal(s.live, null)
})

test('text uses TEXT_MESSAGE_CONTENT deltas only, never accumulated content', () => {
  let s = loaded()
  s = apply(
    s,
    ev('RUN_STARTED'),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'Hel', content: 'Hel' }),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'lo', content: 'Hello' }),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', content: 'Hello!!' }),
  )
  assert.deepEqual(s.live?.parts, [{ type: 'text', text: 'Hello' }])
})

// --- reactions ---------------------------------------------------------------------------------

test('igor.reaction puts an emoji on the referenced message, once per emoji', () => {
  const u1 = msg({ id: 'u1', createdAt: '2026-12-06T08:00:00.000Z' })
  const u2 = msg({ id: 'u2', createdAt: '2026-12-06T09:00:00.000Z' })
  let s = loaded([u1, u2])
  s = apply(
    s,
    custom('igor.reaction', { messageId: 'u1', emoji: '👍' }),
    custom('igor.reaction', { messageId: 'u1', emoji: '👍' }),
    custom('igor.reaction', { messageId: 'u1', emoji: '🎉' }),
    custom('igor.reaction', { messageId: 'u1', emoji: '' }),
  )
  assert.deepEqual(s.reactions, { u1: ['👍', '🎉'] })
  // without a messageId (older server): the latest user message
  s = apply(s, custom('igor.reaction', { emoji: '👀', runId: 'r1' }))
  assert.deepEqual(s.reactions.u2, ['👀'])
  // kept across a reset (the page has no reactions)
  s = threadReducer(s, { type: 'reset', page: page([u1, u2], { lastSeq: 500 }) })
  assert.deepEqual(s.reactions.u1, ['👍', '🎉'])
})

test('an action card streams into the live turn once, then the stored message replaces it', () => {
  let s = loaded()
  const part = { type: 'action', action: 'open_connector', target: 'calendar', title: 'Connect your calendar' } as const
  s = apply(
    s,
    ev('RUN_STARTED', { runId: 'r1' }),
    ev('TOOL_CALL_START', { toolCallId: 'tc1', toolCallName: 'show_action' }),
    custom(IgorEvent.action, { runId: 'r1', toolCallId: 'tc1', part }),
    // a repeated event (replay after a reconnect) adds nothing
    custom(IgorEvent.action, { runId: 'r1', toolCallId: 'tc1', part }),
    ev('TOOL_CALL_RESULT', { toolCallId: 'tc1', content: 'Shown' }),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'One tap.' }),
  )
  const actions = s.live!.parts.filter((p) => p.type === 'action')
  assert.deepEqual(actions, [part])
  assert.deepEqual(
    s.live!.parts.map((p) => p.type),
    ['tool', 'action', 'text'],
  )
  const final = msg({ role: 'assistant', runId: 'r1', parts: s.live!.parts })
  s = apply(s, custom('igor.message', final), ev('RUN_FINISHED', { runId: 'r1' }))
  assert.equal(s.live, null)
  assert.equal(s.messages.at(-1)!.parts.filter((p) => p.type === 'action').length, 1)
})

test('malformed action events are ignored', () => {
  let s = loaded()
  s = apply(
    s,
    ev('RUN_STARTED', { runId: 'r1' }),
    custom(IgorEvent.action, { runId: 'r1', toolCallId: 'tc1', part: { type: 'action', action: 'format_disk', title: 'Nope' } }),
    custom(IgorEvent.action, { runId: 'r1', toolCallId: 'tc2', part: { type: 'action', action: 'open_settings', title: '  ' } }),
  )
  assert.equal(s.live?.parts.length ?? 0, 0)
  assert.ok(isHiddenTool('show_action'))
  assert.ok(isHiddenTool('mcp__igor__show_action'))
  assert.ok(isHiddenTool('ToolSearch'))
  assert.ok(!isHiddenTool('update_profile'))
})

test("a turn the owner didn't start is private while it runs, until they write into it", () => {
  let s = loaded()
  s = apply(s, custom(IgorEvent.run, { runId: 'r1', status: 'running', private: true }))
  assert.equal(s.live?.private, true)
  s = apply(s, custom(IgorEvent.run, { runId: 'r1', status: 'running', private: false }))
  assert.equal(s.live?.private, false)
  assert.equal(s.running, true)
})

test("a connector's call keeps the words it started with", () => {
  const words = { doing: 'Searching mail', done: 'Searched mail', from: 'mail' }
  const s = apply(
    loaded(),
    ev('RUN_STARTED', { runId: 'r1' }),
    ev('TOOL_CALL_START', { toolCallId: 'c1', toolCallName: 'mail_search', words }),
    ev('TOOL_CALL_RESULT', { toolCallId: 'c1', content: 'Found 2 mails' }),
  )
  assert.deepEqual(s.live?.parts, [{ type: 'tool', toolCallId: 'c1', name: 'mail_search', words, args: '', status: 'done', result: 'Found 2 mails' }])
})
