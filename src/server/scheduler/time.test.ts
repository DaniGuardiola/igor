import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeWhen } from '@shared/rhythm'
import { cleanDue, formatLocal, localParts, looksLikeCron, nextCronRun, parseLocalTime, parseWhen, tzOffsetMs, validateCron } from './time'

const TZ = 'Europe/Paris'

test('tzOffsetMs knows Paris winter and summer time', () => {
  assert.equal(tzOffsetMs(Date.parse('2026-12-06T12:00:00Z'), TZ), 3600_000)
  assert.equal(tzOffsetMs(Date.parse('2026-07-06T12:00:00Z'), TZ), 7200_000)
  assert.equal(tzOffsetMs(Date.parse('2026-07-06T12:00:00Z'), 'UTC'), 0)
})

test('parseLocalTime reads wall-clock time in the owner timezone', () => {
  assert.equal(parseLocalTime('2026-12-07T09:00', TZ)?.toISOString(), '2026-12-07T08:00:00.000Z')
  assert.equal(parseLocalTime('2026-07-07 09:30', TZ)?.toISOString(), '2026-07-07T07:30:00.000Z')
  assert.equal(parseLocalTime('2026-12-07', TZ)?.toISOString(), '2026-12-07T08:00:00.000Z', 'date alone = 09:00')
  assert.equal(parseLocalTime('2026-12-07T09:00:00Z', TZ)?.toISOString(), '2026-12-07T09:00:00.000Z', 'explicit Z wins')
  assert.equal(parseLocalTime('2026-12-07T09:00+05:00', TZ)?.toISOString(), '2026-12-07T04:00:00.000Z')
  assert.equal(parseLocalTime('2026-02-30T09:00', TZ), null)
  assert.equal(parseLocalTime('tomorrow 9am', TZ), null)
  assert.equal(parseLocalTime('2026-12-07T25:00', TZ), null)
})

test('parseLocalTime handles DST edges', () => {
  // 2026-03-29 02:30 doesn't exist in Paris (clocks jump 02:00 → 03:00); lands right after the gap
  const gap = parseLocalTime('2026-03-29T02:30', TZ)!
  assert.ok(gap.toISOString() === '2026-03-29T01:30:00.000Z' || gap.toISOString() === '2026-03-29T00:30:00.000Z')
  assert.equal(parseLocalTime('2026-03-29T03:30', TZ)?.toISOString(), '2026-03-29T01:30:00.000Z')
  assert.equal(parseLocalTime('2026-10-25T12:00', TZ)?.toISOString(), '2026-10-25T11:00:00.000Z')
})

test('cron runs in the owner timezone', () => {
  const after = new Date('2026-12-06T10:00:00Z')
  assert.equal(nextCronRun('0 9 * * *', TZ, after)?.toISOString(), '2026-12-07T08:00:00.000Z')
  assert.equal(nextCronRun('0 9 * * 1-5', TZ, new Date('2026-12-05T10:00:00Z'))?.toISOString(), '2026-12-07T08:00:00.000Z', 'Saturday → Monday')
  assert.equal(nextCronRun('30 19 * * *', TZ, new Date('2026-07-01T00:00:00Z'))?.toISOString(), '2026-07-01T17:30:00.000Z')
})

test('validateCron enforces 5 fields and a 15 minute minimum interval', () => {
  assert.throws(() => validateCron('*/5 * * * *', TZ), /every 15 minutes/)
  assert.throws(() => validateCron('0,10 9 * * *', TZ), /every 15 minutes/)
  assert.throws(() => validateCron('0 0 9 * * *', TZ), /5-field/)
  assert.throws(() => validateCron('61 9 * * *', TZ), /valid cron/)
  assert.ok(validateCron('*/15 * * * *', TZ))
  assert.ok(validateCron('0 9 * * 1', TZ))
  assert.ok(validateCron('@daily', TZ))
})

test('parseWhen infers one-off vs recurring and rejects the past', () => {
  const now = new Date('2026-12-06T10:00:00Z')
  const once = parseWhen('2026-12-06T18:00', undefined, TZ, now)
  assert.equal(once.kind, 'once')
  assert.equal(once.kind === 'once' && once.at.toISOString(), '2026-12-06T17:00:00.000Z')
  const rec = parseWhen('0 9 * * *', undefined, TZ, now)
  assert.equal(rec.kind, 'cron')
  assert.equal(rec.kind === 'cron' && rec.next.toISOString(), '2026-12-07T08:00:00.000Z')
  assert.throws(() => parseWhen('2026-12-06T10:00', undefined, TZ, now), /already passed/)
  assert.throws(() => parseWhen('2026-12-07T09:00', true, TZ, now), /cron expression/)
  assert.throws(() => parseWhen('next week', false, TZ, now), /isn't a time/)
  assert.throws(() => parseWhen('', undefined, TZ, now), /Say when/)
  assert.doesNotThrow(() => parseWhen('2026-12-06T10:59:30', false, TZ, now), 'a few seconds ago is still fine')
})

test('formatLocal and looksLikeCron', () => {
  const now = new Date('2026-12-06T10:00:00Z')
  assert.equal(formatLocal(new Date('2026-12-07T08:00:00Z'), TZ, now), 'Mon 7 Dec 09:00')
  assert.equal(formatLocal(new Date('2027-01-04T08:00:00Z'), TZ, now), 'Mon 4 Jan 2027 09:00')
  assert.equal(formatLocal(new Date('2026-09-04T22:05:00Z'), TZ, now), 'Sat 5 Sep 00:05')
  assert.equal(localParts(new Date('2026-09-04T22:05:00Z'), TZ).date, '2026-09-05')
  assert.ok(looksLikeCron('0 9 * * 1-5'))
  assert.ok(!looksLikeCron('2026-12-07T09:00'))
})

test('a rhythm in words, and only “Repeats” for the odd ones', () => {
  const words: Record<string, string> = {
    '0 8 * * 1-5': 'Weekdays at 8:00',
    '0 8 * * MON-FRI': 'Weekdays at 8:00',
    '30 21 * * *': 'Every day at 21:30',
    '5 08,20 * * *': 'Every day at 8:05 and 20:05',
    '0 9 * * 0-6': 'Every day at 9:00',
    '0 9 * * 4,1': 'Mondays and Thursdays at 9:00',
    '0 9 * * mon,wed,fri': 'Mondays, Wednesdays and Fridays at 9:00',
    '0 19 * * 0': 'Sundays at 19:00',
    '0 19 * * 7': 'Sundays at 19:00',
    '0 10 * * 6,0': 'Weekends at 10:00',
    '0 10 1 * *': 'The 1st of each month at 10:00',
    '0 10 22,2,13 * *': 'The 2nd, 13th and 22nd of each month at 10:00',
    '*/15 * * * *': 'Repeats',
    '0 */2 * * *': 'Repeats',
    '0 9-17 * * 1-5': 'Repeats',
    '0 9 1 1 *': 'Repeats',
    '0 9 1 * 1': 'Repeats',
    '0 9 L * *': 'Repeats',
    '0 9 * * 5#2': 'Repeats',
    '0 9 * * 1-5/2': 'Repeats',
    '@daily': 'Repeats',
  }
  for (const [pattern, said] of Object.entries(words)) {
    assert.doesNotThrow(() => validateCron(pattern, TZ), pattern)
    assert.equal(describeWhen(pattern), said, pattern)
  }
})

test('a todo’s due is a day, or a day and a time, in the owner’s zone', () => {
  assert.equal(cleanDue('2026-12-13', TZ), '2026-12-13')
  assert.equal(cleanDue('2026-12-13T18:00', TZ), '2026-12-13T18:00')
  assert.equal(cleanDue('2026-12-13 18:00:00', TZ), '2026-12-13T18:00')
  assert.equal(cleanDue('2026-12-13T23:30:00Z', TZ), '2026-12-14T00:30')
  for (const no of ['', 'soon', '2026-02-30', '2026-12-13T25:00', '13/12/2026']) assert.equal(cleanDue(no, TZ), null, no)
})
