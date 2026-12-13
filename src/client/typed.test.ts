import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError } from './api'
import { both, theirsIn } from './typed'

test('keeping both loses no line of either', () => {
  const was = '# Travel\n\n- Aisle seat\n- No red-eyes\n'
  const theirs = '# Travel\n\n- Aisle seat\n- No red-eyes\n- Quiet hotels\n'
  const mine = '# Travel\n\n- Window seat\n- No red-eyes\n\nAlways one bag.\n'
  assert.equal(both(was, theirs, mine), '# Travel\n\n- Aisle seat\n- No red-eyes\n- Quiet hotels\n\n- Window seat\n\nAlways one bag.')
  // it was deleted meanwhile
  assert.equal(both(was, '', mine), mine.trimEnd())
  // both wrote the same, or I only took something out
  assert.equal(both(was, theirs, theirs), theirs.trimEnd())
  assert.equal(both(was, theirs, '# Travel\n\n- Aisle seat\n'), theirs.trimEnd())
})

test('what they wrote is in a 409 only', () => {
  assert.equal(theirsIn(new ApiError('Changed', 409, { error: 'Changed', content: 'theirs' })), 'theirs')
  assert.equal(theirsIn(new ApiError('In use', 409, { error: 'In use' })), null)
  assert.equal(theirsIn(new ApiError('Bad', 400, { content: 'x' })), null)
})
