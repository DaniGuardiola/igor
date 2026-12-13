// Watch matchers: small JSON objects matched against connector events. Their keys are in the plugin's manifest (`watch`).
// Every given key must match (AND); a key's value may be a string or a list (any of them).
// Text matching is case- and accent-insensitive substring matching.
import type { Manifest } from '@shared/plugin'
import type { ConnectorEvent } from '../services'

type WatchSpec = NonNullable<Manifest['watch']>

const str = (v: unknown) => (v === null || v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)])

const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()

/** Throws a human message listing the valid keys when the matcher is unusable. Returns a clean copy. */
export function validateMatch(source: string, spec: WatchSpec, match: unknown): Record<string, string | string[]> {
  if (!match || typeof match !== 'object' || Array.isArray(match)) throw new Error(`match must be an object, e.g. ${JSON.stringify(spec.example)}.`)
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(match as Record<string, unknown>)) {
    if (!Object.hasOwn(spec.match, k)) throw new Error(`"${k}" isn't a ${source} match key. Use: ${keysHelp(spec)}.`)
    const vals = str(v)
      .map((x) => x.trim())
      .filter(Boolean)
    if (!vals.length) continue
    if (vals.some((x) => x.length > 300)) throw new Error(`match.${k} is too long.`)
    out[k] = Array.isArray(v) ? vals : vals[0]
  }
  if (!Object.keys(out).length) throw new Error(`Give at least one match key so the watch doesn't fire on everything: ${keysHelp(spec)}.`)
  return out
}

export const keysHelp = (spec: WatchSpec) =>
  Object.entries(spec.match)
    .map(([k, s]) => `${k} (${s.help})`)
    .join('; ')

export function matches(spec: WatchSpec, match: Record<string, unknown>, e: ConnectorEvent): boolean {
  for (const [k, v] of Object.entries(match)) {
    const key = Object.hasOwn(spec.match, k) ? spec.match[k] : null
    if (!key) return false
    const wanted = str(v).map(norm).filter(Boolean)
    if (!wanted.length) continue
    const have = key.in.flatMap((f) => str(e.data[f])).map(norm)
    const ok = wanted.some((w) => have.some((h) => (key.exact ? h === w : h.includes(w))))
    if (!ok) return false
  }
  return true
}
