export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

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
