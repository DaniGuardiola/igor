import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectorEvent } from '../services'
import { matches, validateMatch } from './match'

type WatchSpec = Parameters<typeof matches>[0]
const MAIL: WatchSpec = {
  what: 'new email',
  match: {
    from: { in: ['fromAddress', 'fromName', 'from'], help: 'sender name or address part' },
    to: { in: ['to', 'cc'], help: 'recipient address part' },
    subject: { in: ['subject'], help: 'words in the subject' },
    subjectContains: { in: ['subject'], help: 'same as subject' },
    thread: { in: ['references', 'inReplyTo'], exact: true, help: 'Message-ID of a sent email' },
  },
  example: { from: 'ana@' },
}
const CHAT: WatchSpec = {
  what: 'new chat message',
  match: {
    chat: { in: ['chatName', 'chatId'], help: 'chat name (or chat id)' },
    chatId: { in: ['chatId'], exact: true, help: 'exact chat id' },
    sender: { in: ['senderName', 'senderId'], help: 'sender name' },
    text: { in: ['text'], help: 'words in the message' },
  },
  example: { chat: 'Mum' },
}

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
  assert.ok(matches(MAIL, { from: 'zoe@' }, invoice))
  assert.ok(matches(MAIL, { from: 'zoe muller' }, invoice), 'accent-insensitive names')
  assert.ok(matches(MAIL, { from: 'zoe@', subjectContains: 'invoice' }, invoice))
  assert.ok(!matches(MAIL, { from: 'zoe@', subjectContains: 'receipt' }, invoice), 'all keys must match')
  assert.ok(matches(MAIL, { subject: ['receipt', 'INVOICE'] }, invoice), 'a list matches any')
  assert.ok(matches(MAIL, { thread: '<abc@mail.example>' }, invoice))
  assert.ok(!matches(MAIL, { thread: '<abc@mail' }, invoice), 'thread is exact')
  assert.ok(!matches(MAIL, { from: 'bob@' }, invoice))
  assert.ok(!matches(MAIL, { chat: 'Mum' }, invoice), 'keys of another source never match')
})

test('beeper matchers: chat, sender, text', () => {
  const m = chat({ chatId: '!room:example.org', chatName: 'Zoë', senderName: 'Zoë', senderId: '@zoe', text: 'Are you coming on Friday?' })
  assert.ok(matches(CHAT, { chat: 'zoe' }, m), 'accent-insensitive chat names')
  assert.ok(matches(CHAT, { chatId: '!room:example.org' }, m))
  assert.ok(!matches(CHAT, { chatId: '!room' }, m))
  assert.ok(matches(CHAT, { chat: 'Zoë', text: 'friday' }, m))
  assert.ok(!matches(CHAT, { chat: 'Zoë', text: 'saturday' }, m))
  const group = chat({ chatId: '!g', chatName: 'Family', senderName: 'Pablo', text: 'ok' })
  assert.ok(matches(CHAT, { chat: 'family', sender: 'pablo' }, group))
  assert.ok(!matches(CHAT, { chat: 'family', sender: 'zoe' }, group))
})

test('validateMatch explains bad matchers', () => {
  assert.deepEqual(validateMatch('mail', MAIL, { from: ' zoe@ ' }), { from: 'zoe@' })
  assert.throws(() => validateMatch('mail', MAIL, { chat: 'Mum' }), /isn't a mail match key/)
  assert.throws(() => validateMatch('mail', MAIL, { constructor: 'x' }), /isn't a mail match key.*from \(sender name/)
  assert.throws(() => validateMatch('mail', MAIL, {}), /at least one match key/)
  assert.throws(() => validateMatch('mail', MAIL, { from: '' }), /at least one match key/)
  assert.throws(() => validateMatch('beeper', CHAT, 'Mum'), /must be an object, e\.g\. \{"chat":"Mum"\}/)
  assert.deepEqual(validateMatch('beeper', CHAT, { chat: ['Mum', 'Dad'] }), { chat: ['Mum', 'Dad'] })
})
