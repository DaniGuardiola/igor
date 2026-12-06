import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectorEvent } from '../services'
import { matches, validateMatch } from './match'

const mail = (data: Record<string, unknown>): ConnectorEvent => ({ source: 'mail', kind: 'email-received', summary: 's', data })
const chat = (data: Record<string, unknown>): ConnectorEvent => ({ source: 'beeper', kind: 'message-received', summary: 's', data })

const invoice = mail({
  fromAddress: 'zoe@example.com',
  fromName: 'Zoë Müller',
  from: 'Zoë Müller <zoe@example.com>',
  to: ['Sam <hi@sam.example>'],
  subject: 'Invoice for November',
  references: ['<abc@mail.example>'],
  inReplyTo: '<abc@mail.example>',
})

test('mail matchers: from, subject, thread', () => {
  assert.ok(matches({ from: 'zoe@' }, invoice))
  assert.ok(matches({ from: 'zoe muller' }, invoice), 'accent-insensitive names')
  assert.ok(matches({ from: 'zoe@', subjectContains: 'invoice' }, invoice))
  assert.ok(!matches({ from: 'zoe@', subjectContains: 'receipt' }, invoice), 'all keys must match')
  assert.ok(matches({ subject: ['receipt', 'INVOICE'] }, invoice), 'a list matches any')
  assert.ok(matches({ thread: '<abc@mail.example>' }, invoice))
  assert.ok(!matches({ thread: '<abc@mail' }, invoice), 'thread is exact')
  assert.ok(!matches({ from: 'bob@' }, invoice))
  assert.ok(!matches({ chat: 'Mum' }, invoice), 'keys of another source never match')
})

test('beeper matchers: chat, sender, text', () => {
  const m = chat({ chatId: '!room:example.org', chatName: 'Zoë', senderName: 'Zoë', senderId: '@zoe', text: 'Are you coming on Friday?' })
  assert.ok(matches({ chat: 'zoe' }, m), 'accent-insensitive chat names')
  assert.ok(matches({ chatId: '!room:example.org' }, m))
  assert.ok(!matches({ chatId: '!room' }, m))
  assert.ok(matches({ chat: 'Zoë', text: 'friday' }, m))
  assert.ok(!matches({ chat: 'Zoë', text: 'saturday' }, m))
  const group = chat({ chatId: '!g', chatName: 'Family', senderName: 'Pablo', text: 'ok' })
  assert.ok(matches({ chat: 'family', sender: 'pablo' }, group))
  assert.ok(!matches({ chat: 'family', sender: 'zoe' }, group))
})

test('validateMatch explains bad matchers', () => {
  assert.deepEqual(validateMatch('mail', { from: ' zoe@ ' }), { from: 'zoe@' })
  assert.throws(() => validateMatch('sms', { from: 'x' }), /Unknown watch source/)
  assert.throws(() => validateMatch('mail', { chat: 'Mum' }), /isn't a mail match key/)
  assert.throws(() => validateMatch('mail', {}), /at least one match key/)
  assert.throws(() => validateMatch('mail', { from: '' }), /at least one match key/)
  assert.throws(() => validateMatch('beeper', 'Mum'), /must be an object/)
  assert.deepEqual(validateMatch('beeper', { chat: ['Mum', 'Dad'] }), { chat: ['Mum', 'Dad'] })
})
