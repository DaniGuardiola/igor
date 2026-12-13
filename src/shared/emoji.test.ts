import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asEmoji, isAnswer } from './emoji'

test('one emoji is one, however it is put together', () => {
  for (const e of ['👍', '👍🏽', '❤️', '❤️‍🔥', '🇪🇸', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '🏳️‍🌈', '👨‍👩‍👧‍👦', '🕵🏽‍♂️', '1️⃣', '✔️', '☠️', '🫠']) assert.equal(asEmoji(e), e, e)
  for (const x of ['', ' ', 'a', '1', '#', '👍👍', '👍 ok', '❤️👍', '🇪', ':)', '‍', '️']) assert.equal(asEmoji(x), null, JSON.stringify(x))
})

test('with or without U+FE0F it is the same one', () => {
  assert.equal(asEmoji('❤'), '❤️')
  assert.equal(asEmoji('👍️'), '👍')
  assert.equal(asEmoji('👩‍❤‍👨'), '👩‍❤️‍👨')
  assert.equal(asEmoji('🏳‍🌈'), '🏳️‍🌈')
  assert.equal(asEmoji('1⃣'), '1️⃣')
  assert.equal(asEmoji('☝🏽'), '☝🏽')
  assert.equal(asEmoji(' ✔ '), '✔️')
})

test('what answers a question', () => {
  for (const e of ['👍', '👍🏿', '👌🏻', '✅', '✔️', '☑️', '👎', '👎🏽', '❌', '🚫', '✖️', '❎']) assert.ok(isAnswer(e), e)
  for (const e of ['❤️', '😂', '🙏', '🎉']) assert.ok(!isAnswer(e), e)
})
