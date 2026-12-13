// Time helpers for schedules: local wall-clock time ↔ UTC in the owner's timezone, cron next-run
// with croner, and the 15-minute minimum interval for recurring schedules.
import { parseDue } from '@shared/due'
import { Cron } from 'croner'

export const MIN_INTERVAL_MS = 15 * 60_000

/** Offset of `tz` from UTC at instant `ms`, in ms (Europe/Paris in winter → +3600000). */
export function tzOffsetMs(ms: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/

/**
 * Parse an ISO time. With an offset or Z it is absolute; without, it is wall-clock time in `tz`.
 * A date alone means 09:00 that day. Returns null when it isn't a valid time.
 */
export function parseLocalTime(s: string, tz: string): Date | null {
  const str = s.trim()
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(str)) {
    const d = new Date(str)
    return Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(str) ? null : d
  }
  const m = LOCAL_RE.exec(str)
  if (!m) return null
  const [y, mo, d, h = '09', mi = '00', sec = '00'] = m.slice(1)
  const guess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec)
  const check = new Date(guess)
  if (check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59) return null
  // two passes handle DST edges; a time that doesn't exist (spring forward) lands just after the gap
  let t = guess - tzOffsetMs(guess, tz)
  const off2 = tzOffsetMs(t, tz)
  if (guess - off2 !== t) t = guess - off2
  return new Date(t)
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/**
 * A moment on the calendar and the clock in `tz`. Only numbers come from Intl: how it writes a date in words
 * ("7 Dec, 09:00", "7 Dec at 09:00") changes with the system's language data. Throws for an unknown zone.
 */
export function localParts(d: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]))
  const date = `${p.year}-${p.month}-${p.day}`
  return { weekday: DAYS[new Date(date).getUTCDay()], day: Number(p.day), month: MONTHS[Number(p.month) - 1], year: p.year, time: `${p.hour}:${p.minute}`, date }
}

/** "Sun 7 Dec" */
export function shortDay(d: Date, tz: string): string {
  const p = localParts(d, tz)
  return `${p.weekday.slice(0, 3)} ${p.day} ${p.month.slice(0, 3)}`
}

/** "Sun 7 Dec 09:00" in `tz` (year added when it isn't the current one). */
export function formatLocal(d: Date, tz: string, now = new Date()): string {
  const p = localParts(d, tz)
  return `${shortDay(d, tz)}${p.year === localParts(now, tz).year ? '' : ` ${p.year}`} ${p.time}`
}

export function looksLikeCron(s: string) {
  const t = s.trim()
  return t.startsWith('@') || /^\S+(\s+\S+){4}$/.test(t)
}

function cron(pattern: string, tz: string) {
  const p = pattern.trim()
  if (!p.startsWith('@') && p.split(/\s+/).length !== 5) throw new Error('Use a 5-field cron expression: minute hour day-of-month month day-of-week (e.g. "0 9 * * 1-5").')
  try {
    return new Cron(p, { timezone: tz, paused: true })
  } catch (e) {
    throw new Error(`"${pattern}" isn't a valid cron expression: ${(e as Error).message}`)
  }
}

/** Next run strictly after `after`, or null if the pattern never fires again. */
export function nextCronRun(pattern: string, tz: string, after: Date): Date | null {
  const c = cron(pattern, tz)
  try {
    return c.nextRun(after)
  } finally {
    c.stop()
  }
}

/** Throws a human message if the pattern is invalid or fires more often than every 15 min. */
export function validateCron(pattern: string, tz: string, now = new Date()): Date {
  const c = cron(pattern, tz)
  try {
    const runs = c.nextRuns(60, now)
    if (!runs.length) throw new Error(`"${pattern}" never runs.`)
    for (let i = 1; i < runs.length; i++) {
      if (runs[i].getTime() - runs[i - 1].getTime() < MIN_INTERVAL_MS) throw new Error('Recurring schedules can run at most every 15 minutes.')
    }
    return runs[0]
  } finally {
    c.stop()
  }
}

export type When = { kind: 'once'; at: Date } | { kind: 'cron'; pattern: string; next: Date }

/** Interpret a schedule's `when`. `recurring` undefined → inferred from the format. */
export function parseWhen(when: string, recurring: boolean | undefined, tz: string, now = new Date()): When {
  const w = String(when ?? '').trim()
  if (!w) throw new Error('Say when: an ISO local time like "2026-12-07T09:00", or a cron expression like "0 9 * * 1-5" for recurring.')
  const isCron = recurring ?? looksLikeCron(w)
  if (isCron) {
    if (!looksLikeCron(w)) throw new Error(`Recurring schedules need a cron expression (e.g. "0 9 * * 1-5" for weekdays at 09:00), not "${w}".`)
    return { kind: 'cron', pattern: w, next: validateCron(w, tz, now) }
  }
  const at = parseLocalTime(w, tz)
  if (!at) throw new Error(`"${w}" isn't a time I understand. Use ISO local time like "2026-12-07T09:00" (${tz}).`)
  if (at.getTime() < now.getTime() - 60_000) throw new Error(`${formatLocal(at, tz, now)} has already passed (it's ${formatLocal(now, tz, now)} in ${tz}).`)
  return { kind: 'once', at }
}

/** A todo's due as it's stored, "2026-12-13" or "2026-12-13T18:00"; null: not a date. */
export function cleanDue(due: string, tz: string): string | null {
  const d = parseLocalTime(due, tz) && parseDue(due, tz)
  return d ? (d.time ? `${d.day}T${d.time}` : d.day) : null
}

const list = (items: string[]) => new Intl.ListFormat('en-GB').format(items)
const ordinal = (n: number) => `${n}${{ one: 'st', two: 'nd', few: 'rd', other: 'th' }[new Intl.PluralRules('en', { type: 'ordinal' }).select(n) as 'other']}`
const numbers = (field: string) =>
  /^\d+(,\d+)*$/.test(field)
    ? field
        .split(',')
        .map(Number)
        .sort((a, b) => a - b)
    : null

/** "1-5", "mon,thu", "0" → the days, Monday (0) first; null: something stranger */
function weekdays(field: string): number[] | null {
  const day = (d: string) => (/^[0-7]$/.test(d) ? Number(d) : DAYS.findIndex((name) => name.slice(0, 3).toLowerCase() === d.toLowerCase()))
  const days = new Set<number>()
  for (const part of field.split(',')) {
    const [from, to = from, more] = part.split('-')
    if (more !== undefined || day(from) < 0 || day(to) < day(from)) return null
    for (let d = day(from); d <= day(to); d++) days.add((d + 6) % 7)
  }
  return [...days].sort()
}

/** A recurring schedule in words: "Weekdays at 8:00". Only what people ask for; the rest "Repeats". */
export function describeWhen(pattern: string): string {
  const [minute, hour, date, month, weekday] = pattern.trim().split(/\s+/)
  const hours = numbers(hour ?? '')
  if (!/^\d+$/.test(minute) || !hours || month !== '*') return 'Repeats'
  const at = `at ${list(hours.map((h) => `${h}:${minute.padStart(2, '0')}`))}`
  if (weekday === '*') {
    if (date === '*') return `Every day ${at}`
    const dates = numbers(date)
    return dates ? `The ${list(dates.map(ordinal))} of each month ${at}` : 'Repeats'
  }
  const days = date === '*' ? weekdays(weekday) : null
  if (!days) return 'Repeats'
  const which = { '0,1,2,3,4,5,6': 'Every day', '0,1,2,3,4': 'Weekdays', '5,6': 'Weekends' }[days.join()]
  return `${which ?? list(days.map((d) => `${DAYS[(d + 1) % 7]}s`))} ${at}`
}
