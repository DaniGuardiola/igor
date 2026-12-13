import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHORE_IDLE_MS, CHROME_IDLE_MS, emptyChores, imagesToPrune, nextChore, parseFreed, WEEK } from './chores'

const now = Date.parse('2026-12-06T12:00:00Z')
const ago = (ms: number) => new Date(now - ms).toISOString()
const fresh = { ...emptyChores(), lastTidyAt: ago(1000) }
const base = { now, state: fresh, busy: null, takeover: false, idleMs: 2 * CHORE_IDLE_MS, chromeRssBytes: 1e9 }

test('nothing happens while busy or during a takeover', () => {
  const due = { ...base, state: emptyChores(), chromeRssBytes: 5e9 }
  assert.equal(nextChore({ ...due, busy: 'an assistant is working' }), null)
  assert.equal(nextChore({ ...due, takeover: true }), null)
  assert.equal(nextChore(base), null)
})

test('Chrome is recycled above 2 GB after 10 idle minutes, at most hourly', () => {
  const big = { ...base, chromeRssBytes: 3.5 * 1024 ** 3 }
  assert.equal(nextChore({ ...big, idleMs: CHROME_IDLE_MS - 1 }), null)
  assert.equal(nextChore({ ...big, idleMs: CHROME_IDLE_MS }), 'recycle-chrome')
  assert.equal(nextChore({ ...big, state: { ...fresh, lastChromeRecycleAt: ago(30 * 60_000) } }), null)
  assert.equal(nextChore({ ...base, chromeRssBytes: 1.9 * 1024 ** 3 }), null)
})

test('a weekly tidy after 30 quiet minutes; a failure waits a day', () => {
  const due = { ...base, state: { ...emptyChores(), lastTidyAt: ago(WEEK + 1) } }
  assert.equal(nextChore({ ...due, idleMs: CHORE_IDLE_MS - 1 }), null)
  assert.equal(nextChore(due), 'tidy')
  assert.equal(nextChore({ ...due, state: { ...due.state, tidyTriedAt: ago(3600_000) } }), null)
  assert.equal(nextChore({ ...due, state: { ...due.state, tidyTriedAt: ago(25 * 3600_000) } }), 'tidy')
})

test("images: all tags of igor's repo but the current one and :previous", () => {
  const lines = 'igor-computer:aaa\nigor-computer:bbb\nigor-computer:previous\nigor-computer:<none>\nother:aaa\n'
  assert.deepEqual(imagesToPrune(lines, ['igor-computer:bbb', 'igor-computer:previous'], 'igor-computer'), ['igor-computer:aaa'])
  assert.deepEqual(imagesToPrune(lines, ['', 'igor-computer:previous'], 'igor-computer'), ['igor-computer:aaa', 'igor-computer:bbb'])
})

test('small parsers', () => {
  assert.equal(parseFreed('freed 12345\n'), 12345)
  assert.equal(parseFreed('nothing'), 0)
})
