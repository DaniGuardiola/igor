// When a todo is due: "2026-12-13", or with a time "2026-12-13T18:00", in the owner's zone.

export interface Due {
  /** "2026-12-13" */
  day: string
  /** "18:00"; null: any time that day */
  time: string | null
}

export type DueState = 'late' | 'today' | 'next' | 'none'

const LOCAL = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?)?$/

function inZone(at: Date, zone: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

/** null: not a date. One with a zone of its own ("…T18:00Z") is read in the owner's. */
export function parseDue(due: string, zone: string): Due | null {
  const local = LOCAL.exec(due.trim())
  if (local) return { day: local[1], time: local[2] ?? null }
  const at = new Date(due)
  return Number.isNaN(at.getTime()) ? null : inZone(at, zone)
}

/** Without a time it's late when that day is over. */
export function dueState(due: string | null, zone: string, now = new Date()): DueState {
  const d = due ? parseDue(due, zone) : null
  if (!d) return 'none'
  const here = inZone(now, zone)
  if (d.day < here.day || (d.day === here.day && d.time && d.time < here.time)) return 'late'
  return d.day === here.day ? 'today' : 'next'
}

/** Whole days from today to that day, in the owner's zone. */
export const daysUntil = (due: Due, zone: string, now = new Date()) => (Date.parse(due.day) - Date.parse(inZone(now, zone).day)) / 86_400_000
