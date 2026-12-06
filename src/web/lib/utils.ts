import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Small, stable string hash (for avatar colors etc.) */
export function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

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

/** "just now", "5 min ago", "yesterday 14:02", "3 Dec" */
export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const diff = now - t
  const abs = Math.abs(diff)
  const future = diff < 0
  const min = 60_000
  const hour = 60 * min
  if (abs < min) return future ? 'in a moment' : 'just now'
  if (abs < hour) {
    const m = Math.round(abs / min)
    return future ? `in ${m} min` : `${m} min ago`
  }
  const d = new Date(t)
  const today = new Date(now)
  const sameDay = d.toDateString() === today.toDateString()
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return future ? `today ${time}` : time
  const yesterday = new Date(now - 86_400_000)
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`
  const tomorrow = new Date(now + 86_400_000)
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`
  const sameYear = d.getFullYear() === today.getFullYear()
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })
}

export function formatClock(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? `${m}m ${rest}s` : `${m}m`
}

/** Read and return a value from localStorage without ever throwing */
export function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeLocal(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // storage full or blocked: drafts are a convenience only
  }
}

/** The browser's IANA timezone (what onboarding suggests). */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** All IANA timezones the browser knows, with `current` always included. */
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

/** What to call an assistant on screen: a draft has no name until it picks one. */
export function agentName(agent: { name: string }): string {
  return agent.name.trim() || 'New assistant'
}
