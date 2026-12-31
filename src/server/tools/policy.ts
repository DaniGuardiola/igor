// When does a tool call need the owner's OK? Pure functions, so they are easy to test.
import { isOpaque } from '@shared/tool-labels'
import type { ApprovalMode } from '@shared/types'
import type { ToolDef } from './types'

/** Tools that talk to the owner directly: never need approval in any mode. */
const ALWAYS_FREE = new Set(['send_to_user', 'say_in_call', 'react', 'call_user'])

/** Origins whose `write` tools only change igor's own state (memory, todos, schedules). */
const INTERNAL_ORIGINS = new Set(['igor', 'scheduler'])

/**
 * The owner's "ask" on a tool wins over everything. Then, by mode:
 * always: everything that changes something outside igor asks, also what they said never to ask about on a card.
 * never: nothing asks.
 * smart (default): what they said so about never asks; read/write neither; external asks only in background
 *   runs (not started by a fresh message from the owner); money/destructive always ask.
 */
export function needsApproval(tool: Pick<ToolDef, 'name' | 'origin' | 'effect' | 'approval'>, mode: ApprovalMode, userInitiated: boolean): boolean {
  const { effect } = tool
  if (ALWAYS_FREE.has(tool.name)) return false
  if (tool.approval === 'ask') return true
  if (mode === 'never') return false
  if (mode === 'always') return effect !== 'read' && !(effect === 'write' && INTERNAL_ORIGINS.has(tool.origin))
  if (tool.approval === 'allow' || effect === 'read' || effect === 'write') return false
  return effect !== 'external' || !userInitiated
}

const ONLY_IN_CALLS = new Set(['hand_over', 'hang_up'])
/** What an assistant has while it talks on the phone: what only looks, the two ways to its main chat, and the end of the call. All else is done there. */
export const inCalls = ({ name, origin, effect }: Pick<ToolDef, 'name' | 'origin' | 'effect'>): boolean =>
  ONLY_IN_CALLS.has(name) || name === 'send_to_user' || (effect === 'read' && origin !== 'computer')
export const notInCalls = ({ name }: Pick<ToolDef, 'name'>): boolean => !ONLY_IN_CALLS.has(name)

/** One readable line for a call, used on approval cards and as the default activity line. */
export async function describeCall(tool: Pick<ToolDef, 'name' | 'describe'>, args: unknown): Promise<string> {
  if (tool.describe) {
    try {
      const d = await tool.describe(args)
      if (d && typeof d === 'string') return truncate(d.trim(), 200)
    } catch {}
  }
  return truncate(`${humanName(tool.name)}${shortArgs(args)}`, 200)
}

export function humanName(name: string): string {
  const s = name.replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function shortArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const bits: string[] = []
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (v === undefined || v === null || v === '' || (typeof v === 'string' && isOpaque(v))) continue
    const val = typeof v === 'string' ? v : JSON.stringify(v)
    bits.push(`${k}: ${truncate(val.replace(/\s+/g, ' '), 60)}`)
    if (bits.length >= 3) break
  }
  return bits.length ? ` (${bits.join(', ')})` : ''
}

const ID_KEY = /^ids?$|_ids?$|[a-z]I[dD]s?$/
const isList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x !== 'object')

/** What a call says, for the one who has to OK it: "To: a, b", and a letter as a letter. Ids only when there's nothing else. */
export function detailOf(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args !== 'object') return String(args)
  const all = Object.entries(args as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
  const said = all.filter(([k]) => !ID_KEY.test(k))
  const rows = (said.length ? said : all).map(([k, v]) => ({
    key: humanName(k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()),
    text: typeof v === 'string' ? v.trim() : isList(v) ? (v as unknown[]).join(', ') : JSON.stringify(v, null, 2),
    prose: typeof v === 'string' && (v.includes('\n') || v.length > 80),
  }))
  const letters = rows.filter((r) => r.prose)
  const letter = letters.length === 1 ? letters[0] : null
  const lines = rows.filter((r) => r !== letter).map(({ key, text }) => (text.includes('\n') ? `${key}:\n${text}` : `${key}: ${text}`))
  return truncate([lines.join('\n'), letter?.text].filter(Boolean).join('\n\n'), 8000)
}

export function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…'
}
