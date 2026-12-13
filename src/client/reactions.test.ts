import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asEmoji } from '@shared/emoji'
import { MORE, QUICK } from './reactions'

test('each one is an emoji as igor keeps it, with a name, and there once', () => {
  const all = [...QUICK, ...MORE.flat()]
  for (const { emoji, name } of all) assert.ok(asEmoji(emoji) === emoji && name, `${emoji} ${name}`)
  assert.equal(new Set(all.map((e) => e.emoji)).size, all.length)
  assert.equal(new Set(all.map((e) => e.name)).size, all.length)
})
