import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MessagesPage } from '@shared/api'
import type { Approval, Message, MessagePart, ThreadEvent } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { reactionsOf } from './reactions'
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
  readAt: null,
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
  // a model may end a block of a message and go on with it: still one text
  s = apply(s, ev('TEXT_MESSAGE_START', { messageId: 'a1', role: 'assistant' }), ev('TEXT_MESSAGE_CONTENT', { messageId: 'a1', delta: ' Both paid.' }), ev('TEXT_MESSAGE_END', { messageId: 'a1' }))
  assert.deepEqual(s.live?.parts.slice(2), [{ type: 'text', text: 'You have two. Both paid.' }])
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
  assert.deepEqual(s.live?.parts.at(-1), { type: 'interjection', messageId: 'steer' })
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
  assert.equal(threadActivity(s, true), 'working')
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
  assert.equal(threadActivity(s, true), 'approval')
  s = apply(s, custom('igor.approval', { ...approval, status: 'approved', resolvedVia: 'matrix' }))
  assert.equal(s.approvals.length, 1)
  assert.equal(s.approvals[0].status, 'approved')
  assert.equal(threadActivity(s, true), 'working')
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

// --- what a turn sends meanwhile (send_to_user, computer_request_human) -------------------------

test('a message sent mid-run stands where it was sent, and the run goes on, also after a reload', () => {
  const sent = msg({ role: 'assistant', runId: 'r1', parts: [{ type: 'file', fileId: 'f1', name: 'a.pdf', mime: 'application/pdf', size: 1 }], createdAt: '2026-12-06T08:00:00.000Z' })
  const did = () => [
    ev('RUN_STARTED'),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'Sending it.' }),
    ev('TOOL_CALL_START', { toolCallId: 'c1', toolCallName: 'send_to_user' }),
    custom('igor.sent', sent),
    ev('TOOL_CALL_RESULT', { toolCallId: 'c1', content: 'sent' }),
    ev('TEXT_MESSAGE_CONTENT', { messageId: 'b', delta: 'Done.' }),
  ]
  const parts: MessagePart[] = [
    { type: 'text', text: 'Sending it.' },
    { type: 'tool', toolCallId: 'c1', name: 'send_to_user', args: '', status: 'done', result: 'sent' },
    { type: 'interjection', messageId: sent.id },
    { type: 'text', text: 'Done.' },
  ]
  for (const start of [loaded(), loaded([sent], true)]) {
    seq = 100
    let s = apply(start, ...did())
    assert.equal(s.live?.status, 'running')
    assert.deepEqual(s.live?.parts, parts)
    const final = msg({ role: 'assistant', runId: 'r1', parts })
    s = apply(s, ev('RUN_FINISHED'), custom('igor.message', final), custom('igor.run', { runId: 'r1', status: 'done' }))
    assert.equal(s.live, null)
    assert.deepEqual(
      s.messages.map((m) => m.id),
      [sent.id, final.id],
    )
  }
})

test('what a background task sends to the chat doesn’t touch the turn that goes on there', () => {
  const s = apply(loaded(), ev('RUN_STARTED'), ev('TEXT_MESSAGE_CONTENT', { messageId: 'a', delta: 'Looking' }), custom('igor.message', msg({ role: 'assistant', runId: 'task' }), 'task'))
  assert.equal(s.live?.runId, 'r1')
  assert.equal(s.messages.length, 1)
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

test('igor.reaction says all that a message has now, on its parts', () => {
  const u1 = msg({ id: 'u1', createdAt: '2026-12-06T08:00:00.000Z' })
  const a1 = msg({ id: 'a1', role: 'assistant', createdAt: '2026-12-06T09:00:00.000Z' })
  const react = (messageId: string, emojis: string[]) => custom('igor.reaction', { messageId, reactions: emojis.map((emoji) => ({ type: 'reaction', emoji })) })
  const of = (s: ThreadState) => s.messages.map((m) => reactionsOf(m.parts).map((r) => r.emoji))
  let s = apply(loaded([u1, a1]), react('a1', ['👍']), react('a1', ['👍', '🎉']), react('a1', ['👍', '🎉']), react('gone', ['👍']))
  assert.deepEqual(of(s), [[], ['👍', '🎉']])
  assert.equal(s.messages[0], u1, 'the others are the same')
  s = apply(s, react('a1', ['🎉']), react('u1', ['❤️']), custom('igor.reaction', { messageId: 'a1', emoji: '👀', runId: 'r1' }))
  assert.deepEqual(of(s), [['❤️'], ['🎉']])
  s = threadReducer(s, { type: 'react', messageId: 'a1', reactions: [] })
  assert.deepEqual(s.messages[1].parts, a1.parts)
})

test('a turn a reaction started is quiet until igor says it isn’t; one that isn’t theirs, while its work is hidden', () => {
  const start = apply(loaded(), custom('igor.run', { runId: 'r1', status: 'running', quiet: true }), ev('RUN_STARTED', { runId: 'r1' }))
  const activity = (s: ThreadState) => [false, true].map((showsWork) => threadActivity(s, showsWork))
  assert.deepEqual([start.running, ...activity(start)], [true, 'idle', 'idle'])
  const loud = apply(start, custom('igor.run', { runId: 'r1', status: 'running' }))
  assert.deepEqual(activity(loud), ['working', 'working'])
  const ended = apply(start, custom('igor.run', { runId: 'r1', status: 'done' }))
  assert.deepEqual([ended.running, ended.live], [false, null])
  const theirs = apply(loaded(), custom('igor.run', { runId: 'r1', status: 'running', private: true }))
  assert.deepEqual(activity(theirs), ['idle', 'working'])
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
