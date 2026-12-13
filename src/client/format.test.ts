import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatAgo, formatClock, formatDue, formatRelative, formatWhen, hueOf } from './format'

// Sunday, on this computer's clock
const now = new Date(2026, 11, 13, 15, 30).getTime()
const at = (day: number, hour: number, min = 0) => new Date(2026, 11, day, hour, min).toISOString()
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

test('how long ago, and until when', () => {
  const clock = formatClock(at(13, 9))
  assert.match(clock, /^9:00/)
  const said = [at(13, 15, 30), at(13, 15, 5), at(13, 15, 50), at(13, 9), at(12, 9), at(14, 9), at(18, 9), at(8, 9)].map((iso) => formatRelative(iso, now))
  assert.deepEqual(said, ['just now', '25 min ago', 'in 20 min', clock, `yesterday ${clock}`, `tomorrow ${clock}`, `Friday ${clock}`, `Tuesday ${clock}`])
  for (const iso of [at(20, 9), at(6, 9)]) assert.doesNotMatch(formatRelative(iso, now), /Sunday|:/)
  assert.equal(formatRelative('soon', now), '')
  assert.deepEqual(
    [at(13, 15, 50), at(13, 15, 5), null].map((iso) => formatAgo(iso, now)),
    ['just now', '25 min ago', ''],
  )
})

test('when something was said, in a word', () => {
  assert.deepEqual(
    [at(13, 9), at(12, 23), at(8, 9)].map((iso) => formatWhen(iso, now)),
    [formatClock(at(13, 9)), 'Yesterday', 'Tue'],
  )
  assert.doesNotMatch(formatWhen(at(6, 9), now), /Sun|:/)
  assert.equal(formatWhen('soon', now), '')
})

test('when a todo is due', () => {
  const said = ['2026-12-13', '2026-12-13T18:00', '2026-12-14', '2026-12-12', '2026-12-18', 'soon', '2026-12-11'].map((due) => formatDue(due, zone, now))
  assert.doesNotMatch(said.pop()!, /Friday/)
  assert.deepEqual(said, ['Today', `Today ${formatClock(at(13, 18))}`, 'Tomorrow', 'Yesterday', 'Friday', 'soon'])
})

test('an assistant keeps the colour of the name they were made with', () => {
  assert.equal(hueOf('wren'), hueOf('Wren'))
  assert.equal(hueOf('otto-the-second'), hueOf('Otto the Second'))
  assert.notEqual(hueOf('Wren'), hueOf('Otto'))
})
