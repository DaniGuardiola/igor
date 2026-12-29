// What's worth showing of what an assistant did: which steps, and what is in one when it's opened.
import { describeTool, isInChat, isOpaque, normalizeToolName, parseArgs, type ToolLabel } from '@shared/tool-labels'
import { isHiddenTool } from '@shared/thread-reducer'
import { describeWhen } from '@shared/rhythm'
import type { MessagePart } from '@shared/types'
import { browserTimezone, formatDue, formatRelative, inClock } from './format'

export type ToolPart = Extract<MessagePart, { type: 'tool' }>

/** Once done, something else in the chat says it: the message, the emoji, the helper's line, the card. */
const TOLD = new Set(['send_to_user', 'react', 'delegate', 'computer_request_human', 'computer_ask_ok'])

/** What was said no to isn't a step: the answer says so. */
export function isShown(p: MessagePart): boolean {
  if (p.type === 'interjection' || p.type === 'reaction' || p.type === 'reply') return false
  if (p.type === 'text' || p.type === 'thinking') return !!p.text.trim()
  if (p.type !== 'tool') return true
  return !isHiddenTool(p.name) && p.status !== 'denied' && !(p.status === 'done' && (TOLD.has(normalizeToolName(p.name)) || isInChat(p)))
}

/** How a step reads. One that planned something says when, and leads there (`open`: what it opens in the panel). */
export function stepOf(part: ToolPart, now?: number): ToolLabel & { open: string | null } {
  const label = describeTool(part)
  const plan = part.status === 'done' ? planOf(part, now) : null
  return { ...label, open: null, ...plan }
}

function planOf(part: ToolPart, now?: number): { detail: string; open: string } | null {
  const args = parseArgs(part.args)
  const arg = (k: string) => (typeof args?.[k] === 'string' ? args[k].trim() : '')
  const says = (...bits: string[]) => bits.filter(Boolean).join(' · ')
  // "Scheduled s-1a2b: runs …", "Watching (w-1a2b) for …"
  const id = /^(?:Scheduled |Watching \()([\w-]+)/.exec(part.result ?? '')?.[1]
  const one = `panel=later${id ? `&open=${encodeURIComponent(id)}` : ''}`
  switch (normalizeToolName(part.name)) {
    case 'schedule':
      return { detail: says(arg('title') || arg('task'), whenOf(arg('when'), now)), open: one }
    case 'watch':
      return { detail: arg('description'), open: one }
    case 'todo_add':
      return { detail: says(arg('text'), arg('due') && formatDue(arg('due'), browserTimezone(), now)), open: 'panel=todos' }
    default:
      return null
  }
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
function whenOf(when: string, now?: number): string {
  if (!when) return ''
  // "0 8 * * 1-5", or a time on the owner's clock
  if (/^\S+(\s+\S+){4}$/.test(when)) return lower(inClock(describeWhen(when)))
  return /([zZ]|[+-]\d{2}:?\d{2})$/.test(when) && when.includes('T') ? formatRelative(when, now) : formatDue(when, browserTimezone(), now)
}

/** A plugin's call without what only a program can read: `args` as they're written, and what came back. */
export function inWords(part: ToolPart): { args: [string, string][]; result: string } {
  const args = Object.entries(parseArgs(part.args) ?? {}).flatMap(([k, v]): [string, string][] => {
    const words = Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.filter((x) => !isOpaque(x)).join(', ') : typeof v === 'string' ? v : JSON.stringify(v, null, 1)
    return !words?.trim() || isOpaque(words) ? [] : [[k.replace(/_/g, ' '), words]]
  })
  // a line that's nothing but an ID: "Message-ID <…@…>"
  const isId = (line: string) => /^(\S+\s+)?\S+$/.test(line) && isOpaque(line.split(/\s+/).at(-1)!)
  const result = (part.result ?? '')
    .split('\n')
    .filter((line) => !isId(line.trim()))
    .join('\n')
    .trim()
  return { args, result }
}
