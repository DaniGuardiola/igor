import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinWords, replyTo, wordsOf } from './reply'

test('only what a person sees of a message is copied or answered', () => {
  const file = { type: 'file', fileId: 'f', name: 'bill.pdf', mime: 'application/pdf', size: 1 } as const
  assert.equal(wordsOf([{ type: 'thinking', text: 'hm' }, { type: 'text', text: 'note', private: true }, file, { type: 'text', text: 'Here. ' }]), 'Here.')
  assert.equal(wordsOf([file]), 'bill.pdf')
  assert.deepEqual(
    replyTo(
      'a1',
      false,
      [
        { type: 'reply', messageId: 'u1', mine: true, text: 'Where?' },
        { type: 'text', text: 'Here. '.repeat(200) },
      ],
      1,
    ),
    {
      type: 'reply',
      messageId: 'a1',
      part: 1,
      mine: false,
      text: 'Here. '.repeat(200).slice(0, 500),
    },
  )
})

test('words go after the others', () => {
  assert.equal(joinWords('Tell Sam ', 'I’m late'), 'Tell Sam I’m late')
  assert.equal(joinWords('', 'I’m late'), 'I’m late')
})
