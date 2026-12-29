import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { Approval, Message, MessagePart, Takeover, Thread, ThreadEvent } from '@shared/types'
import { emptyThread, threadReducer, type ThreadState } from '@shared/thread-reducer'
import { toBlocks } from './blocks'
import { buildTimeline, doing, dayLabel, kept, nearest, newest } from './timeline'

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
  const items = buildTimeline(state({ messages: [{ ...msg('u1', 'user', 0), parts: [text('u1'), { type: 'reaction', emoji: '👍' }] }] }), { now })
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

  const live = run(state({ messages: [asked] }), ['RUN_STARTED', {}], says('x', 'Looking.'), custom('igor.user_message', into), says('y', 'Quiet it is.'), ['TEXT_MESSAGE_END', { messageId: 'y' }])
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

test('a message that isn’t here is no gap', () => {
  const stored: Message = { ...msg('a1', 'assistant', 3, 'r1'), parts: [text('One.'), { type: 'interjection', messageId: 'gone' }, text('Two.')] }
  assert.deepEqual(order(state({ messages: [stored] })), ['One.', 'Two.'])
})

test('what a turn sent on the way stands after the step that sent it', () => {
  const sent: Message = { ...msg('d1', 'assistant', 2, 'r1'), parts: [text('Here it is.')] }
  const end: Message = { ...msg('a1', 'assistant', 5, 'r1'), parts: [step('mail_search'), step('send_to_user'), { type: 'interjection', messageId: 'd1' }, step('memory_append'), text('Filed it.')] }
  assert.deepEqual(order(state({ messages: [msg('u1', 'user', 0), sent, end] })), ['> u1', '(mail_search)', '(send_to_user)', 'Here it is.', '(memory_append)', 'Filed it.'])
})

test('what other work sends into a turn keeps the OK that was given for it, while the turn goes on and after', () => {
  const sent: Message = { ...msg('d1', 'assistant', 2, 'task'), parts: [text('Mail sent.')] }
  const parts: MessagePart[] = [step('mail_search'), { type: 'interjection', messageId: 'd1' }, text('Found it.')]
  const o = { approvals: [approval('ap1', 'task', 1)] }
  const live = state({ ...o, messages: [msg('u1', 'user', 0), sent], running: true, live: { runId: 'r1', status: 'running', startedAt: at(0), parts, open: null } })
  const stored = state({ ...o, messages: [msg('u1', 'user', 0), sent, { ...msg('a1', 'assistant', 5, 'r1'), parts }] })
  for (const s of [live, stored]) {
    const items = buildTimeline(s, { now })
    assert.deepEqual(
      items.flatMap((i) => (i.kind === 'approval' ? [i.key] : i.kind === 'assistant' && i.approvals.length ? [i.message?.id] : [])),
      ['d1'],
    )
  }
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
  assert.deepEqual(kinds({}), ['day', 'hello'])
  assert.deepEqual(kinds({ messages: [{ ...msg('n1', 'system', 0), parts: [], context: 'Say hello.' }] }), ['day', 'hello'])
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
  const reacted = threadReducer(s, { type: 'react', messageId: 'a1', reactions: [{ type: 'reaction', emoji: '👍', part: 0 }] })
  assert.deepEqual(
    kept(one, buildTimeline(reacted, { now })).map((i) => one.includes(i)),
    [true, true, false],
  )
})

// ---- like texting: what's said, not how it got there -------------------------------------------------

const tool = (name: string, status: 'running' | 'done' = 'done'): MessagePart => ({ type: 'tool', toolCallId: name, name, args: '', status })
const thought: MessagePart = { type: 'thinking', text: 'Hm.' }
const came = (messageId: string): MessagePart => ({ type: 'interjection', messageId })
const said = (id: string, role: Message['role'], min: number, runId: string | null, ...parts: MessagePart[]): Message => ({ ...msg(id, role, min, runId), parts })
const texting = (s: ThreadState, over: Parameters<typeof buildTimeline>[1] = {}) => buildTimeline(s, { now, showsWork: false, ...over })
/** top to bottom: words, and … for the dots */
const look = (s: ThreadState, over?: Parameters<typeof buildTimeline>[1]) =>
  texting(s, over).flatMap((i) => {
    if (i.kind === 'day') return []
    if (i.kind !== 'user' && i.kind !== 'assistant') return [`[${i.kind}]`]
    const words = (i.kind === 'user' ? i.message.parts : i.parts).filter((p) => p.type !== 'interjection').map((p) => (p.type === 'text' ? p.text : `(${p.type})`))
    if (i.kind === 'user') return [`> ${words.join(' ')}`]
    return [...words, ...i.approvals.map(() => '(ok)'), ...(i.outcome ? ['(stopped)'] : []), ...(i.typing ? ['…'] : [])]
  })

test('texting: what other work sends into a turn doesn’t end its dots; what it sends itself does', () => {
  const dots = (runId: string) =>
    look(
      state({
        messages: [msg('u1', 'user', 0), said('d1', 'assistant', 1, runId, text('Bins out.'))],
        running: true,
        live: { runId: 'r1', status: 'running', startedAt: at(0), parts: [tool('bash', 'running'), came('d1')], open: null },
      }),
    ).includes('…')
  assert.deepEqual([dots('task'), dots('r1')], [true, false])
})

test('texting: an OK stands above what it led to, while the turn goes on and after', () => {
  const sent = said('d1', 'assistant', 3, null, text('Mail sent.'))
  const parts = [tool('mail_send'), came('d1')]
  const o = { approvals: [{ ...approval('ap1', 'r1', 1), resolvedAt: at(2) }] }
  const first = msg('u1', 'user', 0)
  const live = state({ ...o, messages: [first, sent], running: true, live: { runId: 'r1', status: 'running', startedAt: at(0), parts, open: null } })
  const stored = state({ ...o, messages: [first, sent, said('a1', 'assistant', 5, 'r1', ...parts)] })
  for (const s of [live, stored]) {
    const seen = look(s)
    assert.ok(seen.indexOf('(ok)') > 0 && seen.indexOf('(ok)') < seen.indexOf('Mail sent.'), seen.join(' | '))
  }
})

test('texting: steps, thoughts, notes to itself, helpers and other assistants aren’t there', () => {
  const note: MessagePart = { type: 'text', text: 'Nothing for Sam.', private: true }
  const file: MessagePart = { type: 'file', fileId: 'f', name: 'a.pdf', mime: 'application/pdf', size: 1 }
  const messages = [
    said('u1', 'user', 0, null, text('find a hotel')),
    said('a1', 'assistant', 1, 'r1', thought, tool('web_search'), text('This one.'), tool('mail_search'), text('Or that.')),
    { ...said('o1', 'user', 2, null, text('Is Friday free?')), fromAgent: 'otto' },
    said('p1', 'assistant', 3, 'r2', tool('ask_agent'), note),
    said('d1', 'assistant', 4, 'r3', text('Your parcel is here.'), file),
    { ...said('p2', 'assistant', 5, 'r3', tool('send_to_user'), came('d1'), note), source: 'schedule' as const },
  ]
  const helper = { id: 'h1', parentThreadId: 't1', createdAt: at(1), from: { kind: 'helper' } } as Thread
  const items = texting(state({ messages }), { tasks: [helper], threadId: 't1' })
  assert.deepEqual(look(state({ messages }), { tasks: [helper], threadId: 't1' }), ['> find a hotel', 'This one.', 'Or that.', 'Your parcel is here.', '(file)'])
  assert.deepEqual(
    items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [[i.key, i.showsTime, i.isClose, i.showsSource]] : [])),
    [
      ['u1', true, false, false],
      ['run-r1-0', false, false, false],
      ['run-r1-1', false, true, false],
      ['d1', true, true, false],
    ],
    'what’s hidden leaves no gap and no time of its own',
  )
})

test('texting: a day with nothing to see in it isn’t there', () => {
  const yesterday = { ...said('p1', 'assistant', 0, 'r1', tool('bash')), createdAt: new Date(Date.UTC(2026, 11, 5, 10)).toISOString() }
  const s = state({ messages: [yesterday, msg('u1', 'user', 0)] })
  assert.deepEqual(
    texting(s).map((i) => i.kind),
    ['day', 'user'],
  )
  assert.deepEqual(
    buildTimeline(s, { now }).map((i) => i.kind),
    ['day', 'assistant', 'day', 'user'],
  )
  assert.deepEqual(texting(state({ messages: [yesterday] })), [])
})

test('texting: what they have to know or answer stays', () => {
  const card: MessagePart = { type: 'action', action: 'open_connector', title: 'Connect your calendar' }
  const s = state({
    messages: [
      msg('u1', 'user', 0),
      said('a1', 'assistant', 1, 'r1', tool('mail_send')),
      said('a2', 'assistant', 2, 'r2', tool('show_action'), card),
      said('a3', 'assistant', 3, 'r3', tool('bash')),
      said('n1', 'system', 4, 'r4', { type: 'text', text: 'Claude is signed out.', problem: true }),
    ],
    approvals: [approval('ap1', 'r1', 1), { ...approval('ap2', 'bg', 5), status: 'pending' }],
    outcomes: { r3: { status: 'interrupted', error: null, at: at(3) } },
    takeovers: [takeover('active')],
  })
  assert.deepEqual(look(s), ['> u1', '(ok)', '(action)', '(stopped)', '[note]', '[takeover]', '[approval]'])
})

/** a turn of the owner's that goes, after "find a hotel" */
const going = (open: string | null, parts: MessagePart[], over: Partial<ThreadState> = {}, live: Partial<NonNullable<ThreadState['live']>> = {}) =>
  state({ messages: [said('u1', 'user', 0, null, text('find a hotel'))], running: true, live: { runId: 'r1', status: 'running', startedAt: at(1), parts, open, ...live }, ...over })

test('texting: the dots are where the next message comes, unless it’s coming in', () => {
  assert.deepEqual(look(going(null, [])), ['> find a hotel', '…'])
  assert.deepEqual(look(going('thinking t', [thought])), ['> find a hotel', '…'])
  assert.deepEqual(look(going(null, [thought, tool('web_search', 'running')])), ['> find a hotel', '…'])
  // what's being written comes when it's whole
  assert.deepEqual(look(going('text m', [tool('web_search'), text('I fou')])), ['> find a hotel', '…'])
  assert.deepEqual(look(going('text m', [tool('web_search'), text('I found two.\n\nThe fir')])), ['> find a hotel', 'I found two.', '…'])
  // a line that has only begun may still be part of what's before it: an item of the same list
  assert.deepEqual(look(going('text m', [text('Done.\n\n- a\n\n-')])), ['> find a hotel', 'Done.', '…'])
  assert.deepEqual(look(going('ended text m', [text('Done.\n\n- a\n\n- b')])), ['> find a hotel', 'Done.', '- a\n\n- b'])
  assert.deepEqual(look(going(null, [tool('web_search'), text('I found two.'), tool('bash', 'running')])), ['> find a hotel', 'I found two.', '…'])
  const only = (s: ThreadState) => texting(s).filter((i) => i.kind === 'assistant')
  assert.deepEqual(
    [going(null, []), going('text m', [text('I fou')]), going(null, [text('I found two.'), tool('bash', 'running')])].flatMap(only).map((i) => [i.key, i.live, i.typing]),
    [
      ['run-r1-0', false, true],
      ['run-r1-0', false, true],
      ['run-r1-0', false, false],
      ['run-r1-1', false, true],
    ],
    'one and the same thing, so the dots become the words, and the next ones are another',
  )
})

test('texting: what’s written into a turn has the dots under it', () => {
  const into = { messages: [said('u1', 'user', 0, null, text('find a hotel')), said('u2', 'user', 1, null, text('a quiet one'))] }
  // what it was writing, it still writes
  assert.deepEqual(look(going('text m', [text('Loo'), came('u2')], into)), ['> find a hotel', '> a quiet one', '…'])
  const then = going(null, [text('Looking.'), tool('bash'), came('u2'), text('Quiet it is.')], into)
  assert.deepEqual(look(then), ['> find a hotel', 'Looking.', '> a quiet one', 'Quiet it is.'])
  // another assistant's isn't there, and cuts nothing
  const others = { messages: [into.messages[0], { ...into.messages[1], fromAgent: 'otto' }] }
  assert.deepEqual(look(going(null, [text('Looking.'), came('u2')], others)), ['> find a hotel', 'Looking.', '…'])
})

test('texting: no dots while it waits for them, or in a turn that isn’t theirs', () => {
  const asks = { ...approval('ap1', 'r1', 1), status: 'pending' as const }
  assert.deepEqual(look(going(null, [tool('mail_send', 'running')], { approvals: [asks] })), ['> find a hotel', '[approval]'])
  assert.deepEqual(look(going(null, [tool('mail_send', 'running')], { approvals: [{ ...asks, runId: 'bg' }] })), ['> find a hotel', '…', '[approval]'], 'that’s of other work')
  assert.deepEqual(look(going(null, [tool('computer_request_human', 'running')], { takeovers: [takeover('requested')] })), ['> find a hotel', '[takeover]'])
  assert.deepEqual(look(going('text m', [tool('bash'), text('Nothing new.')], {}, { private: true })), ['> find a hotel'])
  assert.deepEqual(look(going(null, [], {}, { status: 'done' })), ['> find a hotel'])
})

test('texting: a turn keeps its things when it ends', () => {
  const parts = [thought, tool('web_search'), text('Looking.'), came('u2'), tool('bash'), text('Quiet it is.')]
  const messages = [said('u1', 'user', 0, null, text('find a hotel')), said('u2', 'user', 1, null, text('a quiet one'))]
  const live = texting(going(null, parts, { messages }))
  const stored = texting(state({ messages: [...messages, said('a1', 'assistant', 3, 'r1', ...parts)] }))
  const keys = (items: typeof live) => items.map((i) => [i.key, i.kind === 'assistant' && i.parts])
  assert.deepEqual(keys(stored), keys(live))
  // what it sends and then says nothing: its step is hidden, and so is the turn
  const sent = said('d1', 'assistant', 2, 'r1', text('Here.'))
  assert.deepEqual(look(going(null, [tool('send_to_user'), came('d1')], { messages: [...messages, sent] })), ['> find a hotel', '> a quiet one', 'Here.'])
  assert.deepEqual(
    look(going(null, [tool('send_to_user'), came('d1'), tool('bash', 'running')], { messages: [...messages, sent] })),
    ['> find a hotel', '> a quiet one', 'Here.', '…'],
    'it goes on with something',
  )
  // one it sent that says two things is two messages, and what it answers is over the first
  const two = { ...said('d2', 'assistant', 2, 'r1', { type: 'reply', messageId: 'u2', text: 'a quiet one', mine: true } as MessagePart, text('Booked it.'), text('Want a reminder?')) }
  const items = texting(going(null, [tool('send_to_user'), came('d2')], { messages: [...messages, two] })).flatMap((i) =>
    i.kind === 'assistant' && i.message?.id === 'd2' ? [[i.key, i.part, i.parts.map((p) => p.type)]] : [],
  )
  assert.deepEqual(items, [
    ['d2', 1, ['reply', 'text']],
    ['d2-1', 2, ['text']],
  ])
  assert.deepEqual(look(state({ messages: [...messages, sent, said('a1', 'assistant', 3, 'r1', tool('send_to_user'), came('d1'))] })), ['> find a hotel', '> a quiet one', 'Here.'])
})

test('a group: close to each other, and the last one says when and points to who wrote it', () => {
  const look = (s: ThreadState, o = {}) =>
    texting(s, o).flatMap((i) =>
      i.kind === 'user' || i.kind === 'assistant' || i.kind === 'pending' ? [[i.key, i.isClose ? 'close' : '', i.isLast ? 'last' : '', i.showsTime ? 'time' : ''].join(' ').trim()] : [],
    )
  const messages = [msg('u1', 'user', 0), msg('u2', 'user', 1), msg('a1', 'assistant', 2), msg('a2', 'assistant', 3), msg('a3', 'assistant', 30)].map((m) => ({ ...m, runId: null }))
  assert.deepEqual(look(state({ messages })), ['u1', 'u2 close last time', 'a1-0', 'a2-0 close last time', 'a3-0  last time'])
  // what's being sent is in it already, so nothing moves when it's there
  const pending = [{ id: 'p1', text: 'and', files: [], reply: null, status: 'sending' as const, createdAt: at(2) }]
  assert.deepEqual(look(state({ messages: messages.slice(0, 2) }), { pending }), ['u1', 'u2 close', 'p1 close last time'])
})

test('a turn that goes has the room for its time, and then says it', () => {
  const time = (s: ThreadState, showsWork: boolean) => buildTimeline(s, { now, showsWork }).flatMap((i) => (i.kind === 'assistant' ? [i.showsTime] : []))
  for (const showsWork of [false, true]) {
    assert.deepEqual(time(going('text m', [tool('bash'), text('Boo')]), showsWork), [true])
    assert.deepEqual(time(state({ messages: [msg('u1', 'user', 0), said('a1', 'assistant', 1, 'r1', tool('bash'), text('Boo'))] }), showsWork), [true])
  }
  // the line about what it does stands there
  assert.deepEqual(time(going(null, [text('Boo')], { activity: 'Looking' }), true), [false])
})

test('what it is doing, under its name', () => {
  assert.deepEqual(
    [doing({ activity: 'Reading…' }, true), doing({ activity: 'Reading' }, true), doing({ activity: null }, true), doing({ activity: 'Reading' }, false)],
    ['Reading…', 'Reading…', 'Working…', 'Typing…'],
  )
})

test('a turn a reaction started shows nothing while it’s quiet', () => {
  for (const showsWork of [false, true]) {
    const kinds = (s: ThreadState) => buildTimeline(s, { now, showsWork }).map((i) => i.kind)
    assert.deepEqual(kinds(going(null, [], {}, { quiet: true })), ['day', 'user'])
    assert.deepEqual(kinds(going('thinking t', [thought], {}, { quiet: true })), ['day', 'user'])
    assert.deepEqual(kinds(going(null, [thought, tool('bash', 'running')])), ['day', 'user', 'assistant'])
  }
})

test('texting: the first turn is a hello until there are words', () => {
  const first = (open: string | null, ...parts: MessagePart[]) => look(going(open, parts, { messages: [] }))
  assert.deepEqual(first(null), ['[hello]'])
  assert.deepEqual(first(null, thought, tool('recall', 'running')), ['[hello]'])
  assert.deepEqual(first('text m', thought, text('Hi')), ['[hello]'])
  assert.deepEqual(first(null, thought, text('Hi')), ['Hi'])
})

test('texting: while it’s read, only pages that are there', () => {
  const s = state({ messages: [said('p1', 'assistant', 0, 'r1', tool('bash')), msg('u1', 'user', 1)], hasMore: true, hasNewer: true })
  assert.deepEqual(look(s), ['> u1'])
})

test('a turn that says several things: each is a message, with its own reactions, to be found on its own', () => {
  const on = (part: number, emoji: string): MessagePart => ({ type: 'reaction', emoji, part })
  const parts = [text('Looking.'), came('u2'), tool('bash'), text('Done.'), text('The other, too.'), tool('bash'), on(0, '😮'), on(3, '👍')]
  const s = state({ messages: [msg('u1', 'user', 0), msg('u2', 'user', 1), said('a1', 'assistant', 3, 'r1', ...parts), msg('u3', 'user', 5)] })
  for (const showsWork of [false, true]) {
    const items = buildTimeline(s, { now, showsWork })
    assert.deepEqual(
      items.flatMap((i) => (i.kind === 'assistant' ? [[i.key, i.part, i.reactions]] : [])),
      [
        ['run-r1-0', 0, ['😮']],
        ['run-r1-1', 3, ['👍']],
        ['run-r1-2', 4, []],
      ],
    )
    assert.deepEqual(
      [undefined, 0, 3, 4].map((part) => nearest(items, s.messages, { id: 'a1', part })!.key),
      ['run-r1-0', 'run-r1-0', 'run-r1-1', 'run-r1-2'],
    )
  }
})

test('what’s new at the end: not the dots, nor what nobody sees', () => {
  const is = (s: ThreadState) => newest(texting(s))
  const before = is(state({ messages: [said('u1', 'user', 0, null, text('find a hotel'))] }))
  assert.equal(is(going(null, [])), before)
  assert.equal(is(going(null, [tool('bash'), text('Nothing new.')], {}, { private: true })), before)
  assert.equal(is(going('text m', [text('I fou')])), before, 'it isn’t shown before it’s whole')
  const spoke = is(going(null, [text('I found it.')]))
  assert.notEqual(spoke, before)
  assert.equal(is(going(null, [text('I found two.'), tool('bash', 'running')])), spoke)
})

test('what is looked for and isn’t shown: what’s next to it', () => {
  const s = state({ messages: [msg('u1', 'user', 0), { ...msg('o1', 'user', 1), fromAgent: 'otto' }, msg('a1', 'assistant', 2, 'r1'), said('p1', 'assistant', 3, 'r2', tool('bash'))] })
  const to = (id: string, showsWork = false) => nearest(buildTimeline(s, { now, showsWork }), s.messages, { id })
  assert.deepEqual(to('u1'), { key: 'u1', isIt: true })
  assert.deepEqual([to('o1'), to('p1')], Array(2).fill({ key: 'run-r1-0', isIt: false }))
  assert.equal(to('gone'), null)
  assert.deepEqual(to('o1', true), { key: 'o1', isIt: true })
})

test('a call is one thing in the chat, whatever the chat shows', () => {
  const part = { type: 'call' as const, threadId: 'c1', ms: 60_000, did: ['Book a table'] }
  const entry = { ...msg('n1', 'system', 1), parts: [{ type: 'text' as const, text: 'Voice chat · 1 min' }, part] }
  const heard = { ...msg('a1', 'assistant', 2, 'r1'), source: 'call' as const, parts: [{ type: 'text' as const, text: 'It is booked.', private: true as const }] }
  for (const showsWork of [true, false]) {
    const items = buildTimeline(state({ messages: [msg('u1', 'user', 0), entry, heard] }), { now, showsWork })
    const call = items[2]
    assert.ok(call.kind === 'call' && call.part === part)
    assert.equal(items.length, showsWork ? 4 : 3, 'what was heard in the call is only a note')
  }
})

test('what they didn’t hear of an answer in a call stays one text, with where they stopped hearing it', () => {
  assert.deepEqual(toBlocks([{ type: 'text', text: 'It’s booked. Bring your passport.', heard: 13 }]), [{ kind: 'text', text: 'It’s booked. Bring your passport.', heard: 13, key: 't0' }])
})
