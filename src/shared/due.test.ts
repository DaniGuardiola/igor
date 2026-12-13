import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daysUntil, dueState, parseDue } from './due'

const DAY = '2026-12-13'
// 00:10 and 23:50 on that day, there
const ZONES = {
  'America/Los_Angeles': ['2026-12-13T08:10Z', '2026-12-14T07:50Z'],
  'Europe/Madrid': ['2026-12-12T23:10Z', '2026-12-13T22:50Z'],
  'Pacific/Auckland': ['2026-12-12T11:10Z', '2026-12-13T10:50Z'],
}

for (const [zone, [early, late]] of Object.entries(ZONES))
  test(`a day without a time lasts all of it: ${zone}`, () => {
    for (const at of [early, late]) {
      assert.equal(dueState(DAY, zone, new Date(at)), 'today', at)
      assert.equal(dueState('2026-12-12', zone, new Date(at)), 'late', at)
      assert.equal(dueState('2026-12-14', zone, new Date(at)), 'next', at)
      assert.equal(daysUntil({ day: '2026-12-14', time: null }, zone, new Date(at)), 1)
    }
    assert.equal(dueState(`${DAY}T18:00`, zone, new Date(early)), 'today')
    assert.equal(dueState(`${DAY}T18:00`, zone, new Date(late)), 'late')
  })

test('the days the clock changes', () => {
  // Madrid goes from 02:00 to 03:00 on 29 March, and from 03:00 back to 02:00 on 25 October
  const at = (iso: string) => new Date(iso)
  assert.equal(dueState('2026-03-29', 'Europe/Madrid', at('2026-03-28T23:10Z')), 'today')
  assert.equal(dueState('2026-03-29', 'Europe/Madrid', at('2026-03-29T21:50Z')), 'today')
  assert.equal(dueState('2026-03-29', 'Europe/Madrid', at('2026-03-29T22:10Z')), 'late')
  assert.equal(dueState('2026-03-29T09:00', 'Europe/Madrid', at('2026-03-29T06:59Z')), 'today')
  assert.equal(dueState('2026-03-29T09:00', 'Europe/Madrid', at('2026-03-29T07:01Z')), 'late')
  assert.equal(dueState('2026-10-25', 'Europe/Madrid', at('2026-10-25T22:50Z')), 'today')
  assert.equal(daysUntil({ day: '2026-10-26', time: null }, 'Europe/Madrid', at('2026-10-24T22:10Z')), 1)
})

test('what a due can be', () => {
  const zone = 'Europe/Madrid'
  assert.deepEqual(parseDue('2026-12-13', zone), { day: DAY, time: null })
  assert.deepEqual(parseDue('2026-12-13T18:00', zone), { day: DAY, time: '18:00' })
  assert.deepEqual(parseDue('2026-12-13 18:00:30', zone), { day: DAY, time: '18:00' })
  assert.deepEqual(parseDue('2026-12-13T23:30Z', zone), { day: '2026-12-14', time: '00:30' })
  assert.equal(parseDue('soon', zone), null)
  assert.equal(dueState(null, zone), 'none')
  assert.equal(dueState('soon', zone), 'none')
})
