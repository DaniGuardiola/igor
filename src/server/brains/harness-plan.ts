// Which version of Claude Code or Codex to offer, and which to install by itself. Pure: harness.ts brings what is known.
//
// A version is offered once it is newer than the one that runs, isn't withdrawn and, for Claude Code, Anthropic tested
// it with igor's Agent SDK (its release manifest lists the SDK versions it was tested with) and it is no older than the
// one the SDK ships with. The image's own version always counts: it was built and tested with igor. igor installs by
// itself only a version that has been out for a day, at most once a day or a week, when nobody is busy, and gives up on
// one that failed twice; asked, it installs the newest one at once. A version newer than npm's latest isn't offered (npm
// took it back). An installed Claude Code that igor's SDK is known not to work with is left for the image's.
import type { AgentUpdates } from '@shared/types'

export type Cli = 'claude' | 'codex'

/** what igor-harness says is in the computer */
export interface Installed {
  current: string | null
  /** a version, or 'image' */
  previous: string | null
  image: string | null
  installed: string[]
}

/** a version seen as npm's latest: since when, and whether it was withdrawn (deprecated) */
export interface Seen {
  firstSeen: number
  deprecated: boolean
}

export interface Sdk {
  /** igor's @anthropic-ai/claude-agent-sdk */
  version: string
  /** the Claude Code it ships with (and was made for) */
  claudeCodeVersion: string
}

export interface Known {
  cli: Cli
  installed: Installed
  /** versions seen as npm's latest, by version */
  seen: Record<string, Seen>
  /** npm's latest as last asked; missing: never asked */
  latest?: string | null
  /** Claude Code: the SDK versions each version was tested with; missing: not known (yet) */
  tested?: Record<string, string[] | null>
  sdk?: Sdk
}

export const SOAK_MS = 24 * 3_600_000
const PERIOD_MS: Record<Exclude<AgentUpdates, 'manual'>, number> = { daily: 22 * 3_600_000, weekly: 7 * 24 * 3_600_000 - 2 * 3_600_000 }
/** failed installs of one version, after which igor doesn't try it by itself any more */
export const MAX_FAILURES = 2

const PLAIN = /^\d+\.\d+\.\d+$/
export const isPlain = (v: string) => PLAIN.test(v)

/** compares x.y.z versions (anything else sorts first) */
export function compareVersions(a: string, b: string): number {
  const pa = isPlain(a) ? a.split('.').map(Number) : [-1]
  const pb = isPlain(b) ? b.split('.').map(Number) : [-1]
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** the version new sessions run */
export const running = (i: Installed) => i.current ?? i.image

/** igor's SDK is known not to work with this Claude Code: older than the SDK's own, or its manifest doesn't list the SDK */
function unfit(k: Known, v: string): boolean {
  if (k.cli !== 'claude' || !k.sdk || v === k.installed.image) return false
  if (compareVersions(v, k.sdk.claudeCodeVersion) < 0) return true
  const list = k.tested?.[v]
  return v !== k.sdk.claudeCodeVersion && Array.isArray(list) && !list.includes(k.sdk.version)
}

/** the installed version in use must make way for the image's (a newer igor's SDK doesn't work with it) */
export const outdated = (k: Known) => !!k.installed.current && unfit(k, k.installed.current)

/** the version to go back to: an older one, the image's or newer, that igor still works with; or none */
export function previousVersion(k: Known): string | null {
  const i = k.installed
  const p = i.previous === 'image' ? i.image : i.previous
  const now = running(i)
  if (!p || !now || compareVersions(p, now) >= 0) return null
  if (i.image && compareVersions(p, i.image) < 0) return null
  return unfit(k, p) ? null : p
}

/** Works with igor, as far as can be known (never: an unknown manifest, or one without igor's SDK). */
export function compatible(k: Known, v: string): boolean {
  if (!isPlain(v) || k.seen[v]?.deprecated) return false
  if (v === k.installed.image) return true
  if (k.cli === 'codex') return true
  if (!k.sdk) return false
  if (compareVersions(v, k.sdk.claudeCodeVersion) < 0) return false
  if (v === k.sdk.claudeCodeVersion) return true
  return !!k.tested?.[v]?.includes(k.sdk.version)
}

/** newer than what runs, and works with igor; newest first */
function candidates(k: Known): string[] {
  const now = running(k.installed)
  const all = new Set([...Object.keys(k.seen), ...(k.installed.image ? [k.installed.image] : [])])
  const published = (v: string) => v === k.installed.image || !k.latest || compareVersions(v, k.latest) <= 0
  return [...all].filter((v) => (!now || compareVersions(v, now) > 0) && published(v) && compatible(k, v)).sort((a, b) => compareVersions(b, a))
}

/** the update to offer (the one "Update" installs): the newest that works with igor */
export const offer = (k: Known): string | null => candidates(k)[0] ?? null

export interface AutoInput extends Known {
  schedule: AgentUpdates
  now: number
  /** when igor last installed one by itself (or tried to) */
  lastAuto: number | null
  /** failed installs, by version */
  failures: Record<string, number>
  /** why not now (somebody works in the computer), or null */
  busy: string | null
}

/** the version to install by itself now, or null */
export function autoTarget(a: AutoInput): string | null {
  if (a.schedule === 'manual' || a.busy) return null
  if (a.lastAuto !== null && a.now - a.lastAuto < PERIOD_MS[a.schedule]) return null
  return (
    candidates(a).find((v) => {
      if ((a.failures[v] ?? 0) >= MAX_FAILURES) return false
      // the image's version was tested with igor before it shipped
      if (v === a.installed.image) return true
      const seen = a.seen[v]
      return !!seen && a.now - seen.firstSeen >= SOAK_MS
    }) ?? null
  )
}

/** versions worth remembering: newer than what runs, and seen in the last two months */
export function keepSeen(seen: Record<string, Seen>, installed: Installed, now: number): Record<string, Seen> {
  const at = running(installed)
  return Object.fromEntries(Object.entries(seen).filter(([v, s]) => (!at || compareVersions(v, at) > 0) && now - s.firstSeen < 60 * 86_400_000))
}
