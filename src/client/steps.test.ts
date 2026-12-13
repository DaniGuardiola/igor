import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MessagePart } from '@shared/types'
import { toBlocks } from './blocks'
import { formatDue } from './format'
import { inWords, stepOf, type ToolPart } from './steps'

const call = (name: string, args: unknown, more: Partial<ToolPart> = {}): ToolPart => ({ type: 'tool', toolCallId: name, name, args: JSON.stringify(args), status: 'done', ...more })

test('what the chat says in another way, or never happened, isn’t a step', () => {
  const look = call('mail_search', { query: 'invoice' })
  const parts: MessagePart[] = [
    { type: 'interjection', messageId: 'm1' },
    look,
    call('show_action', {}),
    call('react', { emoji: '👍' }),
    call('mcp__igor__send_to_user', { text: 'Hi' }),
    call('delegate', { task: 'x' }),
    call('mail_send', { to: 'ana@example.com' }, { status: 'denied' }),
    { type: 'text', text: ' ' },
  ]
  assert.deepEqual(toBlocks(parts), [{ kind: 'steps', parts: [look], key: 's1' }])
  // while it goes on, and when it went wrong, it's a step
  for (const status of ['running', 'error'] as const) assert.equal(toBlocks([call('send_to_user', {}, { status })]).length, 1)
})

test('a step that planned something says when, and leads there', () => {
  const now = new Date(2026, 11, 13, 10).getTime()
  const at = formatDue('2026-12-14T18:00', 'UTC', now)
  const once = call('schedule', { title: 'Call the dentist', task: 'Remind Sam.', when: '2026-12-14T18:00' }, { result: 'Scheduled s-1a2b3c: runs Mon 14 Dec 18:00 (Europe/Lisbon).' })
  assert.partialDeepStrictEqual(stepOf(once, now), { label: 'Scheduled', detail: `Call the dentist · ${at}`, open: 'panel=later&open=s-1a2b3c' })
  assert.match(stepOf(call('schedule', { title: 'Morning briefing', when: '0 8 * * 1-5' }), now).detail!, /^Morning briefing · weekdays at /)
  const watch = call('watch', { source: 'mail', description: 'Ana’s reply', task: 'Tell Sam.' }, { result: 'Watching (w-9f8e7d) for mail.' })
  assert.partialDeepStrictEqual(stepOf(watch), { detail: 'Ana’s reply', open: 'panel=later&open=w-9f8e7d' })
  assert.partialDeepStrictEqual(stepOf(call('todo_add', { text: 'Buy milk' })), { detail: 'Buy milk', open: 'panel=todos' })
  assert.equal(stepOf({ ...once, status: 'error' }).open, null)
})

test('a plugin’s call without what only a program can read', () => {
  const id = '<6595e3b5-1234-4abc-8def-0123456789ab@example.com>'
  const reply = call('mail_reply', { uid: 'dCUfPoTU2XJ0KF4xRgZ6EGrBYmhaxP04', cc: ['sam@example.com'], body: 'Friday works.' }, { result: `Sent.\nMessage-ID ${id}` })
  assert.deepEqual(inWords(reply), {
    args: [
      ['cc', 'sam@example.com'],
      ['body', 'Friday works.'],
    ],
    result: 'Sent.',
  })
})
