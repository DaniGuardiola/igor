import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { daysUntil, parseDue } from '@shared/due'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Small, stable string hash (for avatar colors etc.) */
function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** An assistant's colour, from their name, or from their folder, which is the name they were made with. */
export const hueOf = (name: string) => hash(name.toLowerCase().replace(/\W+/g, '-')) % 360

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

/** "2:14 AM", "9:00". The phone and the browser differ with '2-digit', and some places put a 0 before the hour. */
const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/^0(?=[1-9])/, '')

/** igor's server writes "Weekdays at 18:00": here as the clock on this device has it */
export const inClock = (text: string) => text.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => clock(new Date(2000, 0, 1, +h, +m)))

const weekday = (d: Date) => d.toLocaleDateString([], { weekday: 'long' })
const date = (d: Date, now: Date) => d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })

const midnight = (d: Date) => new Date(d).setHours(0, 0, 0, 0)
/** rounded: a day can have 23 or 25 hours */
const daysAgo = (d: Date, now: number) => Math.round((midnight(new Date(now)) - midnight(d)) / 86_400_000)

/** "just now", "5 min ago", "yesterday 14:02", "Friday 9:00", "3 Dec"; `isDayOnly`: "yesterday", "Friday" */
export function formatRelative(iso: string | null | undefined, now = Date.now(), isDayOnly = false): string {
  if (!iso) return ''
  const d = new Date(iso)
  const diff = d.getTime() - now
  if (Number.isNaN(diff)) return ''
  const future = diff > 0
  const min = Math.round(Math.abs(diff) / 60_000)
  if (Math.abs(diff) < 60_000) return future ? 'in a moment' : 'just now'
  if (Math.abs(diff) < 3_600_000) return future ? `in ${min} min` : `${min} min ago`
  const days = -daysAgo(d, now)
  const time = clock(d)
  if (days === 0 && !future) return time
  if (Math.abs(days) > 6) return date(d, new Date(now))
  const day = { '-1': 'yesterday', 0: 'today', 1: 'tomorrow' }[days] ?? weekday(d)
  return isDayOnly ? day : `${day} ${time}`
}

/** Where there's room for one word: "14:02", "Yesterday", "Fri", "3 Dec" */
export function formatWhen(iso: string, now = Date.now()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = daysAgo(d, now)
  if (days <= 0) return clock(d)
  if (days === 1) return 'Yesterday'
  return days <= 6 ? d.toLocaleDateString([], { weekday: 'short' }) : date(d, new Date(now))
}

/** For what has happened: never "in a moment", also when igor's clock is a little ahead, or `now` is from a while ago. */
export const formatAgo = (iso: string | null | undefined, now = Date.now()) => formatRelative(iso, Math.max(now, Date.parse(iso ?? '') || 0))

/** "Today", "Today 18:00", "Friday" (the next one), "3 Dec" */
export function formatDue(due: string, zone: string, now = Date.now()): string {
  const d = parseDue(due, zone)
  if (!d) return due
  const days = daysUntil(d, zone, new Date(now))
  const at = new Date(`${d.day}T${d.time ?? '12:00'}`)
  const name = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : days > 0 && days <= 6 ? weekday(at) : date(at, new Date(now))
  return d.time ? `${name} ${clock(at)}` : name
}

export function formatClock(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : clock(d)
}

/** "Saturday 12 December, 14:02" */
export function formatMoment(iso: string): string {
  const d = new Date(iso)
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
  return `${d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year })}, ${clock(d)}`
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? `${m}m ${rest}s` : `${m}m`
}

/** This device's IANA timezone (what onboarding suggests). */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** All IANA timezones this device knows, with `current` always included. */
export function timezones(current: string): string[] {
  let list: string[] = []
  try {
    list = Intl.supportedValuesOf('timeZone')
  } catch {
    // older browsers: just offer the current one
  }
  if (current && !list.includes(current)) list = [current, ...list]
  return list
}
