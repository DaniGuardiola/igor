import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Approval, Message } from '@shared/types'
import { emptyThread, type ThreadState } from '@shared/thread-reducer'
import { buildTimeline, dayLabel } from './timeline'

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
  status: 'approved',
  createdAt: at(min),
  resolvedAt: at(min + 1),
  resolvedVia: 'web',
})
const state = (over: Partial<ThreadState>): ThreadState => ({ ...emptyThread, loaded: true, ...over })
const now = new Date(Date.UTC(2026, 11, 6, 12, 0))

test('an approval with a stored reply rides on that reply', () => {
  const items = buildTimeline(state({ messages: [msg('u1', 'user', 0), msg('a1', 'assistant', 5, 'r1')], approvals: [approval('ap1', 'r1', 2)] }), now)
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
    now,
  )
  assert.deepEqual(
    items.map((i) => i.key),
    ['day-' + new Date(at(0)).toDateString(), 'u1', 'a1', 'ap-ap1', 'u2'],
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
      outcomes: { r1: { status: 'error', error: 'x' } },
    }),
    now,
  )
  const assistants = items.filter((i) => i.kind === 'assistant')
  assert.deepEqual(
    assistants.map((i) => [i.key, i.approvals.length, !!i.outcome]),
    [
      ['d1', 0, false],
      ['a1', 1, true],
    ],
  )
})

test('user items carry their reactions', () => {
  const items = buildTimeline(state({ messages: [msg('u1', 'user', 0)], reactions: { u1: ['👍'] } }), now)
  const user = items.find((i) => i.kind === 'user')
  assert.ok(user?.kind === 'user')
  assert.deepEqual(user.reactions, ['👍'])
})

test("a failed turn's error shows once: the stored note, not the outcome too", () => {
  const note: Message = { ...msg('n1', 'system', 1, 'r1'), parts: [{ type: 'text', text: 'Claude is signed out.' }] }
  const kinds = (error: string) => buildTimeline(state({ messages: [msg('u1', 'user', 0), note], outcomes: { r1: { status: 'error', error } } }), now).map((i) => i.kind)
  assert.deepEqual(kinds('Claude is signed out.'), ['day', 'user', 'system'])
  assert.deepEqual(kinds('Something else.'), ['day', 'user', 'system', 'outcome'])
})

test('a note only the assistant reads is not in the chat', () => {
  const note = { ...msg('n1', 'system', 1), parts: [], context: 'Helper finished.' }
  assert.deepEqual(
    buildTimeline(state({ messages: [msg('u1', 'user', 0), note, msg('a1', 'assistant', 2)] }), now).map((i) => i.kind),
    ['day', 'user', 'assistant'],
  )
})
