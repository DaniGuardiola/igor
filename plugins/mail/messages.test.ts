import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupIds, mailEvent, parseId } from './box'

test('mail ids parse and group by folder', () => {
  assert.deepEqual(parseId('INBOX:12'), { folder: 'INBOX', uid: 12 })
  assert.deepEqual(parseId('Folders/a:b:7'), { folder: 'Folders/a:b', uid: 7 })
  assert.throws(() => parseId('12'), /message id/)
  assert.throws(() => parseId('INBOX:x'), /message id/)
  assert.throws(() => parseId(undefined), /message id/)
  const g = groupIds(['INBOX:1', 'INBOX:2', 'Archive:3'])
  assert.deepEqual(
    [...g.entries()],
    [
      ['INBOX', [1, 2]],
      ['Archive', [3]],
    ],
  )
  assert.throws(() => groupIds([]), /at least one/)
})

test('mailEvent summarises new mail and ignores own address', () => {
  const headers = Buffer.from('References: <a@x>\r\n <b@x>\r\nIn-Reply-To: <b@x>\r\n')
  const ev = mailEvent(
    'mail',
    {
      uid: 9,
      envelope: { from: [{ name: 'Zoë Müller', address: 'Zoe@Example.com' }], to: [{ address: 'me@example.com' }], subject: 'Friday dinner', messageId: '<m@x>' },
      internalDate: new Date('2026-12-06T10:00:00Z'),
      headers,
    },
    'All Mail',
    'me@example.com',
  )!
  assert.equal(ev.kind, 'email-received')
  assert.equal(ev.summary, 'Email from Zoë Müller: Friday dinner')
  assert.equal(ev.data.id, 'All Mail:9')
  assert.equal(ev.data.fromAddress, 'zoe@example.com')
  assert.deepEqual(ev.data.references, ['<a@x>', '<b@x>'])
  assert.equal(mailEvent('mail', { uid: 10, envelope: { from: [{ address: 'ME@example.com' }], subject: 'x' } }, 'All Mail', 'me@example.com'), null)
  assert.equal(mailEvent('mail', { uid: 11, envelope: {} }, 'All Mail', 'me@example.com'), null)
})
