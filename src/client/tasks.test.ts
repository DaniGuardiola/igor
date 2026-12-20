import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BrainStatus, Message, MessagePart, TaskRun, Thread } from '@shared/types'
import { formatClock } from './format'
import { groupTasks, lasted, outcomeLine, taskStory, type Asks } from './tasks'

const now = new Date(2026, 11, 13, 15, 30).getTime()
const ago = (min: number) => new Date(now - min * 60_000).toISOString()
const DONE: TaskRun = { status: 'done', waitingFor: null, error: null, sentToUser: true, acted: false, startedAt: ago(401), endedAt: ago(400) }

const task = (id: string, run: Partial<TaskRun> = {}, from: Thread['from'] = { kind: 'schedule', id: id.split('.')[0] }, min = 400): Thread => ({
  id,
  agentId: 'a',
  kind: 'task',
  title: id,
  parentThreadId: null,
  status: 'idle',
  unread: 0,
  working: 0,
  quiet: false,
  last: null,
  from,
  lastRun: { ...DONE, ...run },
  createdAt: ago(min),
  updatedAt: ago(min),
})
const none: Asks = { approvals: [], takeover: null, brains: [] }
const claude = (state: BrainStatus['state']) => ({ id: 'claude', name: 'Claude', state }) as BrainStatus

test('what came of it, in words', () => {
  const at = formatClock(ago(400))
  const said = (run: Partial<TaskRun>, asks = none, from?: Thread['from']) => outcomeLine(task('x', run, from), asks, now).text
  assert.equal(said({}), `Wrote to you · ${at}`)
  assert.equal(said({ sentToUser: false }), `Nothing to say · ${at}`)
  assert.equal(said({ sentToUser: false, acted: true }), `Done · ${at}`)
  assert.equal(said({ sentToUser: false }, none, { kind: 'helper', id: null }), `Done · ${at}`)
  assert.equal(said({ status: 'stopped' }), `Stopped · ${at}`)
  assert.equal(said({ status: 'error', error: 'Claude is signed out.' }), `Claude is signed out · ${at}`)
  assert.equal(said({ status: 'running', startedAt: ago(3), endedAt: null }), 'Working · 3 min')
  const waits = { status: 'waiting', waitingFor: 'Claude', startedAt: null, endedAt: null } as const
  assert.equal(said(waits), 'Waiting for Claude')
  assert.equal(said(waits, { ...none, brains: [claude('rate_limited')] }), 'Waiting for Claude')
  assert.equal(said(waits, { ...none, brains: [claude('signed_out')] }), 'Claude is signed out · waiting')
  assert.equal(said({ ...waits, waitingFor: null }), 'Waiting its turn')
})

test('how long it took', () => {
  assert.deepEqual([0, 40_000, 190_000, 3_600_000, 3_900_000].map(lasted), ['0 s', '40 s', '3 min', '1 h', '1 h 5 min'])
})

test('one row for a schedule, however often it ran', () => {
  const going = { status: 'running', endedAt: null } as const
  const helper = { kind: 'helper', id: null } as const
  const tasks = [
    task('s1.9', {}, undefined, 10),
    task('s1.8', {}, undefined, 20),
    task('s2.2', {}, undefined, 30),
    task('s2.1', going, undefined, 40),
    task('h1', going, helper, 50),
    task('h2', {}, helper, 60),
  ]
  const ids = (asks: Asks) => Object.values(groupTasks(tasks, asks)).map((l) => l.map((t: Thread) => t.id))
  assert.deepEqual(ids(none), [[], ['s2.1', 'h1'], ['s1.9', 'h2']])
  const approval = { id: 'ap', threadId: 's1.8', title: 'Send an email' } as Asks['approvals'][number]
  assert.deepEqual(ids({ ...none, approvals: [approval] }), [['s1.8'], ['s2.1', 'h1'], ['h2']])
})

const says = (text: string): MessagePart => ({ type: 'text', text })
const calls = (name: string, args: unknown, status: 'done' | 'denied' = 'done'): MessagePart => ({ type: 'tool', toolCallId: name, name, args: JSON.stringify(args), status })
const message = (role: Message['role'], parts: MessagePart[], runId: string | null = null): Message => ({
  id: `${role}${runId}`,
  threadId: 't',
  role,
  parts,
  source: 'schedule',
  runId,
  taskId: null,
  fromAgent: null,
  context: null,
  createdAt: ago(1),
})
const told = (...messages: Message[]) => ({ messages, live: null, hasMore: false, approvals: [], outcomes: {} })
const sent = (runId: string, ...parts: MessagePart[]) => ({ ...message('assistant', parts, runId), threadId: 'main' })

test('a task’s page starts with what it wrote to the owner', () => {
  const look = calls('mail_query', { query: 'is:unread' })
  const brief = message('user', [says('Look at the mail.')])
  // no was the answer, and that's what stands there
  const no = calls('send_to_user', { text: 'x' }, 'denied')
  const ticket = { type: 'file', fileId: 'f1', name: 'ticket.pdf', mime: 'application/pdf', size: 1 } as const
  const ok = { id: 'ap1', runId: 'r1', status: 'approved' } as Asks['approvals'][number]
  const s = taskStory(
    {
      ...told(brief, message('assistant', [look, calls('mcp__igor__send_to_user', { text: 'Two mails.' }), no, says('Sent.')], 'r1')),
      approvals: [ok, { ...ok, id: 'ap2', status: 'pending' }, { ...ok, id: 'ap0', runId: 'r0' }],
    },
    [sent('r0', says('An earlier try.')), sent('r1', says('Two mails.')), sent('r1', ticket), sent('r1', { type: 'action', action: 'take_over', title: 'I need you' })],
    false,
  )
  assert.deepEqual(s, {
    result: [
      { text: 'Two mails.', files: [] },
      { text: '', files: [ticket] },
    ],
    fix: null,
    steps: [look, { ...says('Sent.'), private: true }],
    answered: [ok],
    asked: 'Look at the mail.',
  })
})

test('a helper’s report is its result, and the last try counts', () => {
  const brief = message('user', [says('Find a hotel.')])
  const failed = message('system', [says('Claude is signed out.'), { type: 'action', action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' }], 'r1')
  assert.equal(taskStory(told(brief, failed), [], true).fix?.action, 'sign_in_brain')
  const s = taskStory(told(brief, failed, message('assistant', [says('Casa do Jardim.')], 'r2')), [], true)
  assert.deepEqual(s, { result: [{ text: 'Casa do Jardim.', files: [] }], fix: null, steps: [], answered: [], asked: 'Find a hotel.' })
  // all its paragraphs
  const search = calls('web_search', { query: 'hotels' })
  const three = taskStory(told(brief, message('assistant', [search, says('Found three.'), says('The Ritz is cheapest.')], 'r2')), [], true)
  assert.deepEqual([three.result, three.steps], [[{ text: 'Found three.\n\nThe Ritz is cheapest.', files: [] }], [search]])
})

test('a try goes on through a reminder and a takeover, and starts over after a failure', () => {
  const mail = calls('mail_send', { to: 'ana@example.com' })
  const ok = { id: 'ap1', runId: 'r1', status: 'approved' } as Asks['approvals'][number]
  const brief = message('user', [says('Answer Ana.')])
  const hands = { ...message('user', [says('Done.')]), source: 'takeover' as const }
  const runs = [message('assistant', [mail], 'r1'), hands, message('assistant', [says('Nothing to add.')], 'r2')]
  const s = taskStory({ ...told(brief, ...runs), approvals: [ok] }, [], false)
  assert.deepEqual([s.steps, s.answered], [[mail, { ...says('Nothing to add.'), private: true }], [ok]])

  const stopped = { status: 'interrupted' as const, error: null, at: ago(1) }
  const again = { ...told(brief, message('assistant', [mail], 'r1'), message('assistant', [says('Second.')], 'r2')), outcomes: { r1: stopped, r2: stopped } }
  assert.deepEqual(taskStory(again, [], true).result, [{ text: 'Second.', files: [] }])
})
