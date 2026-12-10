import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asMatrixId, MATRIX_ID } from './matrix-id'

test('a Matrix ID is made of what was typed', () => {
  for (const [typed, id] of [
    ['jimmy.clawbot', '@jimmy.clawbot:matrix.org'],
    ['@jimmy.clawbot', '@jimmy.clawbot:matrix.org'],
    ['  Jimmy ', '@jimmy:matrix.org'],
    ['@sam:beeper.com', '@sam:beeper.com'],
    ['sam:beeper.com', '@sam:beeper.com'],
    ['sam@example.org', '@sam:example.org'],
    ['@sam@example.org', '@sam:example.org'],
    ['https://matrix.to/#/@sam:example.org', '@sam:example.org'],
    ['@sam:example.org:8448', '@sam:example.org:8448'],
  ])
    assert.equal(asMatrixId(typed), id, typed)
  assert.equal(asMatrixId('   '), '')
})

test('what it makes is a Matrix ID, or plainly not one', () => {
  for (const typed of ['jimmy', 'sam@example.org', '@a:b.c']) assert.match(asMatrixId(typed), MATRIX_ID)
  for (const typed of ['@a:b:c:d', 'a@b@c']) assert.doesNotMatch(asMatrixId(typed), MATRIX_ID)
})
