import assert from 'node:assert/strict'
import { test } from 'node:test'
import { awakeTimeout } from './timeout'

test('time asleep does not count toward a limit', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  let isUp = false
  awakeTimeout(() => (isUp = true), 2 * 3600_000)
  // the lid closes for ten hours; the computer wakes for a moment
  t.mock.timers.setTime(Date.now() + 10 * 3600_000)
  t.mock.timers.tick(60_000)
  assert.equal(isUp, false)
  // awake, a minute at a time
  for (let i = 0; i < 117; i++) t.mock.timers.tick(60_000)
  assert.equal(isUp, false)
  t.mock.timers.tick(60_000)
  assert.equal(isUp, true)
})
