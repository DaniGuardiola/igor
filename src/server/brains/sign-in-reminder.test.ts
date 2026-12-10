import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Agent, BrainStatus } from '@shared/types'
import { reminderFor, whoSays } from './sign-in-reminder'

const DAY = 86_400_000
const ENDS = Date.parse('2027-01-07T01:49:18.216Z')
const claude = (endsAt: string | null = new Date(ENDS).toISOString()) =>
  ({ id: 'claude', name: 'Claude', state: 'ready', account: { kind: 'subscription', label: 'x', plan: 'Max', endsAt } }) as unknown as BrainStatus
const o = { url: 'https://igor.example.com', timeZone: 'Europe/Madrid' }

test('a sign-in that ends is said a week before and the day before, once each', () => {
  assert.equal(reminderFor(claude(), ENDS - 8 * DAY, [], o), null)
  const week = reminderFor(claude(), ENDS - 6 * DAY, [], o)!
  assert.equal(week.text, 'Claude’s sign-in ends on Thursday 7 January. Sign in again here: https://igor.example.com/settings#brains')
  assert.equal(reminderFor(claude(), ENDS - 5 * DAY, [week.key], o), null, 'said already')
  const day = reminderFor(claude(), ENDS - 2 * 3_600_000, [week.key], o)!
  assert.match(day.text, /ends within a day/)
  assert.notEqual(day.key, week.key)
  assert.equal(reminderFor(claude(), ENDS + 1, [], o), null, 'over: Settings says so')
})

test('igor was off for the week before: only the day before is said', () => {
  const day = reminderFor(claude(), ENDS - DAY / 2, [], o)!
  assert.match(day.text, /within a day/)
})

test('a new sign-in is a new end: said again', () => {
  const later = new Date(ENDS + 30 * DAY).toISOString()
  const first = reminderFor(claude(), ENDS - 3 * DAY, [], o)!
  assert.ok(reminderFor(claude(later), ENDS + 27 * DAY, [first.key], o))
})

test('nothing without an end: a key, or ChatGPT', () => {
  assert.equal(reminderFor(claude(null), ENDS - DAY, [], o), null)
  assert.equal(reminderFor({ id: 'claude', name: 'Claude', account: { kind: 'key', label: 'k', plan: null, endsAt: null } } as unknown as BrainStatus, 0, [], o), null)
})

test('the assistant on Matrix says it, else any that thinks with it', () => {
  const a = (id: string, brain: string, setup = false) => ({ id, brain, setup }) as unknown as Agent
  const list = [a('draft', 'claude', true), a('gpt', 'chatgpt'), a('one', 'claude'), a('two', 'claude')]
  assert.equal(whoSays(list, 'claude', (x) => x.id === 'two')?.id, 'two')
  assert.equal(whoSays(list, 'claude', () => false)?.id, 'one')
  assert.equal(whoSays(list, 'claude', () => false)?.id !== 'draft', true)
  assert.equal(
    whoSays([a('gpt', 'chatgpt')], 'claude', () => true),
    null,
  )
})
