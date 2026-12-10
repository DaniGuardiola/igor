// When does a tool call need the owner's OK? Pure functions, so they are easy to test.
import { isOpaque } from '@shared/tool-labels'
import type { ApprovalMode, ToolEffect } from '@shared/types'
import type { ToolDef } from './types'

/** Tools that talk to the owner directly: never need approval in any mode. */
const ALWAYS_FREE = new Set(['send_to_user', 'send_file', 'react'])

/** Origins whose `write` tools only change igor's own state (memory, todos, schedules). */
const INTERNAL_ORIGINS = new Set(['igor', 'scheduler'])

/**
 * The owner's per-tool choice wins first ('allow' never asks; 'ask' always does, even in 'never'
 * mode, because the owner asked for it on that tool). Otherwise, by mode:
 * smart (default): read/write never ask; external asks only in background runs (not started by a
 *   fresh message from the owner); money/destructive always ask.
 * always: everything that changes something outside igor asks, even right after the owner's message.
 * never: nothing asks.
 */
export function needsApproval(tool: Pick<ToolDef, 'name' | 'origin' | 'effect' | 'approval'>, mode: ApprovalMode, userInitiated: boolean): boolean {
  if (ALWAYS_FREE.has(tool.name)) return false
  if (tool.approval === 'allow') return false
  if (tool.approval === 'ask') return true
  if (mode === 'never') return false
  const effect: ToolEffect = tool.effect
  if (effect === 'read') return false
  if (mode === 'always') return !(effect === 'write' && INTERNAL_ORIGINS.has(tool.origin))
  // smart
  if (effect === 'write') return false
  if (effect === 'external') return !userInitiated
  return true // money, destructive
}

/** One readable line for a call, used on approval cards and as the default activity line. */
export function describeCall(tool: Pick<ToolDef, 'name' | 'describe'>, args: unknown): string {
  if (tool.describe) {
    try {
      const d = tool.describe(args)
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

/** Args rendered readably for the expandable approval detail. */
export function detailOf(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args !== 'object') return String(args)
  const lines: string[] = []
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (v === undefined) continue
    const val = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
    lines.push(val.includes('\n') ? `${k}:\n${val}` : `${k}: ${val}`)
  }
  return truncate(lines.join('\n'), 8000)
}

export function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…'
}
