import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { Approval, Message, MessagePart, Takeover, Thread, ThreadEvent } from '@shared/types'
import { emptyThread, threadReducer, type ThreadState } from '@shared/thread-reducer'
import { buildTimeline, dayLabel, kept } from './timeline'

const at = (min: number) => new Date(Date.UTC(2026, 11, 6, 10, min)).toISOString()
const msg = (id: string, role: Message['role'], min: number, runId: string | null = null): Message => ({
  id,
  threadId: 't1',
  role,
  parts: [{ type: 'text', text: id }],
  source: 'web',
  runId,
  taskId: null,
  fromAgent: null,
  context: null,
  createdAt: at(min),
})
const approval = (id: string, runId: string | null, min: number): Approval => ({
  id,
  agentId: 'a1',
  threadId: 't1',
  runId,
  toolName: 'mail_send',
  title: 'Send an email',
  detail: '',
  effect: 'external',
  canAlways: false,
  words: null,
  status: 'approved',
  always: false,
  createdAt: at(min),
  resolvedAt: at(min + 1),
  resolvedVia: 'web',
})
const state = (over: Partial<ThreadState>): ThreadState => ({ ...emptyThread, loaded: true, ...over })
const now = new Date(Date.UTC(2026, 11, 6, 12, 0))

test('an approval with a stored reply rides on that reply', () => {
  const items = buildTimeline(state({ messages: [msg('u1', 'user', 0), msg('a1', 'assistant', 5, 'r1')], approvals: [approval('ap1', 'r1', 2)] }), { now })
  assert.deepEqual(
    items.map((i) => i.kind),
    ['day', 'user', 'assistant'],
  )
  const reply = items[2]
  assert.ok(reply.kind === 'assistant' && reply.approvals.length === 1)
})

test('a loose approval stays before the next thing you said, not before the reply', () => {
  const items = buildTimeline(
    state({
      messages: [msg('u1', 'user', 0), msg('a1', 'assistant', 5), msg('u2', 'user', 9)],
      approvals: [approval('ap1', null, 2)],
    }),
    { now },
  )
  assert.deepEqual(
    items.map((i) => i.key),
    ['day-' + new Date(at(0)).toDateString(), 'u1', 'a1-0', 'ap-ap1', 'u2'],
  )
})

test('day labels read like a person would say them', () => {
  assert.equal(dayLabel(at(0), now), 'Today')
  assert.equal(dayLabel(new Date(now.getTime() - 86_400_000).toISOString(), now), 'Yesterday')
})

test('a run with a mid-run delivery and a final message carries its approvals once, on the final one', () => {
  const items = buildTimeline(
    state({
      messages: [msg('u1', 'user', 0), msg('d1', 'assistant', 2, 'r1'), msg('a1', 'assistant', 5, 'r1')],
      approvals: [approval('ap1', 'r1', 1)],
      outcomes: { r1: { status: 'error', error: 'x', at: at(5) } },
    }),
    { now },
  )
  const assistants = items.filter((i) => i.kind === 'assistant')
  assert.deepEqual(
    assistants.map((i) => [i.key, i.approvals.length, !!i.outcome]),
    [
      ['d1-0', 0, false],
      ['run-r1-0', 1, true],
    ],
  )
})

test('user items carry their reactions', () => {
  const items = buildTimeline(state({ messages: [msg('u1', 'user', 0)], reactions: { u1: ['👍'] } }), { now })
  const user = items.find((i) => i.kind === 'user')
  assert.ok(user?.kind === 'user')
  assert.deepEqual(user.reactions, ['👍'])
})

test("a failed turn's error shows once: the stored note, not the outcome too", () => {
  const note: Message = { ...msg('n1', 'system', 1, 'r1'), parts: [{ type: 'text', text: 'Claude is signed out.' }] }
  const items = buildTimeline(state({ messages: [msg('u1', 'user', 0), note], outcomes: { r1: { status: 'error', error: 'signed out', at: at(1) } } }), { now })
  assert.deepEqual(
    items.map((i) => i.kind),
    ['day', 'user', 'note'],
  )
})

test('what went wrong can be tried again until something comes after it', () => {
  const isNow = (over: Partial<ThreadState>) => buildTimeline(state({ messages: [msg('u1', 'user', 0), msg('n1', 'system', 1, 'r1')], ...over }), { now }).find((i) => i.kind === 'note')!.isNow
  assert.equal(isNow({}), true)
  assert.equal(isNow({ running: true }), false)
  assert.equal(isNow({ messages: [msg('n1', 'system', 1), msg('u1', 'user', 2)] }), false)
})

test('a turn that was stopped before it said anything keeps its place, and so does each other one', () => {
  const stopped = (min: number) => ({ status: 'interrupted' as const, error: null, at: at(min) })
  const s = state({
    messages: [msg('u1', 'user', 0), msg('u2', 'user', 2), msg('a2', 'assistant', 6, 'r3')],
    outcomes: { r1: stopped(1), r2: stopped(3) },
  })
  const keys = (s: ThreadState) =>
    buildTimeline(s, { now })
      .slice(1)
      .map((i) => i.key)
  assert.deepEqual(keys(s), ['u1', 'oc-r1', 'u2', 'oc-r2', 'run-r3-0'])
  assert.deepEqual(keys({ ...s, messages: s.messages.slice(1), hasMore: true }), ['u2', 'oc-r2', 'run-r3-0'], 'not before what is shown')
})

test('a message the turn didn’t take any more stands under it, and the turn still says when it ended', () => {
  const stored: Message = { ...msg('a1', 'assistant', 3, 'r1'), parts: [text('Done.'), { type: 'interjection', messageId: 'u2' }] }
  const s = state({ messages: [msg('u1', 'user', 0), msg('u2', 'user', 1), stored, msg('a2', 'assistant', 5, 'r2')] })
  assert.deepEqual(order(s), ['> u1', 'Done.', '> u2', 'a2'])
  assert.deepEqual(
    buildTimeline(s, { now }).flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [i.showsTime] : [])),
    [true, true, true, true],
  )
})

test('a note only the assistant reads is not in the chat', () => {
  const note = { ...msg('n1', 'system', 1), parts: [], context: 'Helper finished.' }
  assert.deepEqual(
    buildTimeline(state({ messages: [msg('u1', 'user', 0), note, msg('a1', 'assistant', 2)] }), { now }).map((i) => i.kind),
    ['day', 'user', 'assistant'],
  )
})

// ---- what came into a turn ---------------------------------------------------------------------------

const text = (t: string): MessagePart => ({ type: 'text', text: t })
const step = (name: string): MessagePart => ({ type: 'tool', toolCallId: name, name, args: '', status: 'done' })
/** what's there, top to bottom: words and steps, and whose they are */
const order = (s: ThreadState) =>
  buildTimeline(s, { now }).flatMap((i) =>
    i.kind === 'user'
      ? [`> ${i.message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')}`]
      : i.kind === 'assistant'
        ? i.parts.flatMap((p) => (p.type === 'text' ? [p.text] : p.type === 'tool' ? [`(${p.name})`] : []))
        : i.kind === 'day'
          ? []
          : [`[${i.kind}]`],
  )

test('a call that still runs shows that, also above what was said meanwhile', () => {
  const parts: MessagePart[] = [
    { type: 'tool', toolCallId: 't', name: 'bash', args: '', status: 'running' },
    { type: 'interjection', messageId: 'u1' },
  ]
  const live = { runId: 'r1', status: 'running' as const, startedAt: at(0), parts, open: null }
  assert.deepEqual(
    buildTimeline(state({ messages: [msg('u1', 'user', 1)], running: true, live }), { now }).flatMap((i) => (i.kind === 'assistant' ? [i.live] : [])),
    [true],
  )
})

test('what was said into a turn stands where it came, while it runs, when it ended, and after a reload', () => {
  mock.timers.enable({ apis: ['Date'], now })
  let seq = 0
  const run = (s: ThreadState, ...events: [string, Record<string, unknown>][]) =>
    events.reduce((s, [type, data]) => threadReducer(s, { type: 'events', events: [{ seq: ++seq, runId: 'r1', type, data: { type, ...data } } as ThreadEvent] }), s)
  const custom = (name: string, value: unknown): [string, Record<string, unknown>] => ['CUSTOM', { name, value }]
  const says = (id: string, delta: string): [string, Record<string, unknown>] => ['TEXT_MESSAGE_CONTENT', { messageId: id, delta }]
  const asked = { ...msg('u1', 'user', 0), parts: [text('find a hotel')] }
  const into = { ...msg('u2', 'user', 1), parts: [text('a quiet one')] }

  const live = run(state({ messages: [asked] }), ['RUN_STARTED', {}], says('x', 'Looking.'), custom('igor.user_message', into), says('y', 'Quiet it is.'))
  const there = ['> find a hotel', 'Looking.', '> a quiet one', 'Quiet it is.']
  assert.deepEqual(order(live), there)
  const keys = buildTimeline(live, { now }).map((i) => i.key)

  const stored: Message = { ...msg('a1', 'assistant', 3, 'r1'), parts: [text('Looking.'), { type: 'interjection', messageId: 'u2' }, text('Quiet it is.')] }
  const ended = run(live, custom('igor.message', stored), ['RUN_FINISHED', {}])
  assert.deepEqual(order(ended), there)
  assert.deepEqual(
    buildTimeline(ended, { now }).map((i) => i.key),
    keys,
    'the same things, so nothing is drawn anew',
  )
  assert.deepEqual(order(state({ messages: [asked, into, stored] })), there)
  // the next turn starts before this one is stored
  assert.deepEqual(order(run(live, ['RUN_FINISHED', {}])), there)
  mock.timers.reset()
})

test('a message that isn’t here is no gap: the turn stays in one piece', () => {
  const stored: Message = { ...msg('a1', 'assistant', 3, 'r1'), parts: [text('One.'), { type: 'interjection', messageId: 'gone' }, text('Two.')] }
  const items = buildTimeline(state({ messages: [stored] }), { now })
  assert.deepEqual(
    items.map((i) => i.kind),
    ['day', 'assistant'],
  )
  assert.deepEqual(order(state({ messages: [stored] })), ['One.', 'Two.'])
})

test('what a turn sent on the way stands after the step that sent it', () => {
  const sent: Message = { ...msg('d1', 'assistant', 2, 'r1'), parts: [text('Here it is.')] }
  const end: Message = { ...msg('a1', 'assistant', 5, 'r1'), parts: [step('mail_search'), step('send_to_user'), { type: 'interjection', messageId: 'd1' }, step('memory_append'), text('Filed it.')] }
  assert.deepEqual(order(state({ messages: [msg('u1', 'user', 0), sent, end] })), ['> u1', '(mail_search)', '(send_to_user)', 'Here it is.', '(memory_append)', 'Filed it.'])
})

// ---- times -------------------------------------------------------------------------------------------

test('only the last of a group says when: the same side, within five minutes', () => {
  const times = (...messages: Message[]) => buildTimeline(state({ messages }), { now }).flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [i.showsTime] : []))
  assert.deepEqual(times(msg('u1', 'user', 0), msg('u2', 'user', 1), msg('a1', 'assistant', 2), msg('u3', 'user', 3)), [false, true, true, true])
  assert.deepEqual(times(msg('u1', 'user', 0), msg('u2', 'user', 5)), [true, true])
  // another assistant's words are on the other side
  assert.deepEqual(times(msg('u1', 'user', 0), { ...msg('u2', 'user', 1), fromAgent: 'otto' }), [true, true])
})

// ---- what waits for the person -----------------------------------------------------------------------

const takeover = (status: Takeover['status']): Takeover => ({ id: 'k1', agentId: 'a1', threadId: 't1', reason: 'A code', status, url: '/takeover/abc', createdAt: at(1) }) as Takeover
const hands: MessagePart = { type: 'action', action: 'take_over', target: 'abc', title: 'Needs your hands' }

test('OKs and an open takeover stand last, each once', () => {
  const waits = { ...approval('ap1', 'bg', 0), status: 'pending' as const, threadId: 'task' }
  const asks: Message = { ...msg('a1', 'assistant', 1), parts: [hands] }
  const s = { messages: [msg('u1', 'user', 0), asks, msg('u2', 'user', 4)], approvals: [waits] }
  assert.deepEqual(
    buildTimeline(state({ ...s, takeovers: [takeover('active')] }), { now }).map((i) => i.kind),
    ['day', 'user', 'user', 'takeover', 'approval'],
  )
  // over: its place in the chat says that it was
  assert.deepEqual(
    buildTimeline(state({ ...s, takeovers: [takeover('done')] }), { now }).map((i) => i.kind),
    ['day', 'user', 'assistant', 'user', 'approval'],
  )
})

test('a helper is where it was started, only in the chat that did', () => {
  const helper = { id: 'h1', parentThreadId: 't1', createdAt: at(1), from: { kind: 'helper' } } as Thread
  const tasks = [helper, { ...helper, id: 'h2', parentThreadId: 'other' }, { ...helper, id: 's1', from: { kind: 'schedule' } } as Thread]
  const messages = [msg('u1', 'user', 0), msg('a1', 'assistant', 2, 'r1'), msg('u2', 'user', 4)]
  const keys = (s: Partial<ThreadState>) =>
    buildTimeline(state(s), { tasks, threadId: 't1', now })
      .slice(1)
      .map((i) => i.key)
  assert.deepEqual(keys({ messages }), ['u1', 'run-r1-0', 'he-h1', 'u2'])
  assert.deepEqual(keys({ messages: messages.slice(2), hasMore: true }), ['u2'], 'before what is shown')
})

test('the first turn of a chat with nothing in it is a hello', () => {
  const kinds = (s: Partial<ThreadState>) => buildTimeline(state({ running: true, ...s }), { now }).map((i) => i.kind)
  assert.deepEqual(kinds({}), ['hello'])
  assert.deepEqual(kinds({ messages: [{ ...msg('n1', 'system', 0), parts: [], context: 'Say hello.' }] }), ['hello'])
  assert.deepEqual(kinds({ messages: [msg('u1', 'user', 0)] }), ['day', 'user', 'working'])
})

test('what hasn’t changed is the same object', () => {
  const s = state({ messages: [msg('u1', 'user', 0), msg('a1', 'assistant', 2, 'r1')] })
  const one = buildTimeline(s, { now })
  const two = kept(one, buildTimeline({ ...s, messages: [...s.messages, msg('u2', 'user', 4)] }, { now }))
  assert.deepEqual(
    two.map((i) => one.includes(i)),
    [true, true, true, false],
  )
  assert.notEqual(kept(one, buildTimeline({ ...s, reactions: { u1: ['👍'] } }, { now }))[1], one[1])
})
