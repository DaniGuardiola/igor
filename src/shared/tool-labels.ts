// Human labels for tool calls: "Searched mail", with the main argument as detail. A connector's tool comes with its words.
import type { MessagePart } from '@shared/types'

type ToolPart = Extract<MessagePart, { type: 'tool' }>

export interface ToolLabel {
  /** past tense when finished, "-ing" while running: "Searched mail" / "Searching mail" */
  label: string
  /** the main argument, short: the query, URL, command, recipient… */
  detail: string | null
  /** lucide-ish category used to pick an icon */
  kind: ToolKind
  /** connector id: its logo instead of the icon */
  from: string | null
}

export type ToolKind = 'files' | 'web' | 'computer' | 'memory' | 'schedule' | 'todo' | 'message' | 'agent' | 'other'

/** igor's own and built-in tools */
const KNOWN: Record<string, { done: string; doing: string; kind: ToolKind }> = {
  send_to_user: { done: 'Sent you a message', doing: 'Writing to you', kind: 'message' },
  say_in_call: { done: 'Told you in the call', doing: 'Telling you in the call', kind: 'message' },
  call_user: { done: 'Called you', doing: 'Calling you', kind: 'message' },
  react: { done: 'Reacted', doing: 'Reacting', kind: 'message' },
  remember: { done: 'Remembered', doing: 'Remembering', kind: 'memory' },
  forget: { done: 'Forgot', doing: 'Forgetting', kind: 'memory' },
  recall: { done: 'Looked through memory', doing: 'Looking through memory', kind: 'memory' },
  schedule: { done: 'Scheduled', doing: 'Scheduling', kind: 'schedule' },
  list_schedules: { done: 'Checked schedules', doing: 'Checking schedules', kind: 'schedule' },
  cancel_schedule: { done: 'Cancelled a schedule', doing: 'Cancelling a schedule', kind: 'schedule' },
  watch: { done: 'Keeping an eye on it', doing: 'Setting up a watch', kind: 'schedule' },
  list_watches: { done: 'Checked watches', doing: 'Checking watches', kind: 'schedule' },
  cancel_watch: { done: 'Cancelled a watch', doing: 'Cancelling a watch', kind: 'schedule' },
  todo_add: { done: 'Added a todo', doing: 'Adding a todo', kind: 'todo' },
  todo_list: { done: 'Checked todos', doing: 'Checking todos', kind: 'todo' },
  todo_done: { done: 'Ticked off a todo', doing: 'Ticking off a todo', kind: 'todo' },
  delegate: { done: 'Working on it in the background', doing: 'Starting in the background', kind: 'agent' },
  hand_over: { done: 'Got to work', doing: 'Getting to work', kind: 'agent' },
  hang_up: { done: 'Hung up', doing: 'Hanging up', kind: 'agent' },
  ask_agent: { done: 'Asked another assistant', doing: 'Asking another assistant', kind: 'agent' },
  // Codex's own tools in the computer
  command_execution: { done: 'Ran a command', doing: 'Running a command', kind: 'computer' },
  file_change: { done: 'Edited files', doing: 'Editing files', kind: 'files' },
  computer_request_human: { done: 'Asked for your hands', doing: 'Asking for your hands', kind: 'computer' },
  computer_ask_ok: { done: 'Asked for your OK', doing: 'Asking for your OK', kind: 'computer' },
  websearch: { done: 'Searched the web', doing: 'Searching the web', kind: 'web' },
  web_search: { done: 'Searched the web', doing: 'Searching the web', kind: 'web' },
  webfetch: { done: 'Read a page', doing: 'Reading a page', kind: 'web' },
  web_fetch: { done: 'Read a page', doing: 'Reading a page', kind: 'web' },
  // Claude Code's own
  todo_write: { done: 'Updated the plan', doing: 'Updating the plan', kind: 'todo' },
  // changing itself
  update_profile: { done: 'Updated the profile', doing: 'Updating the profile', kind: 'agent' },
  set_owner_profile: { done: 'Saved your details', doing: 'Saving your details', kind: 'memory' },
  show_action: { done: 'Showed a shortcut', doing: 'Showing a shortcut', kind: 'other' },
}

/** verb stem → [done, doing] */
const VERBS: [RegExp, string, string][] = [
  [/^(search|query|find|lookup|look_up)/, 'Searched', 'Searching'],
  [/^(list|get|read|fetch|show|view|check|status|open|download|info|describe)/, 'Checked', 'Checking'],
  [/^(send|reply|forward|post)/, 'Sent with', 'Sending with'],
  [/^(create|add|new|insert|upload|save|write)/, 'Added to', 'Adding to'],
  [/^(update|edit|move|rename|label|mark|archive|set)/, 'Updated', 'Updating'],
  [/^(delete|remove|trash|cancel)/, 'Removed from', 'Removing from'],
  [/^(pay|transfer)/, 'Paid with', 'Paying with'],
  [/^(locate|ring|play_sound)/, 'Used', 'Using'],
]

const MAIN_ARGS = [
  'query',
  'q',
  'search',
  'url',
  'command',
  'cmd',
  'action',
  'to',
  'recipient',
  'subject',
  'title',
  'summary',
  'name',
  'place',
  'text',
  'message',
  'body',
  'task',
  'path',
  'paths',
  'file',
  'filename',
  'folder',
  'description',
  'when',
]

export function parseArgs(args: string): Record<string, unknown> | null {
  if (!args) return null
  try {
    const v = JSON.parse(args)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** the main argument, short, if one reads as words: the query, URL, recipient… */
export function mainArg(args: Record<string, unknown> | null): string | null {
  if (!args) return null
  for (const k of MAIN_ARGS) {
    const v = args[k]
    if (typeof v === 'string' && v.trim() && !isOpaque(v)) return shorten(v)
    if (Array.isArray(v) && v.length && typeof v[0] === 'string') {
      const words = v.filter((x): x is string => typeof x === 'string' && !isOpaque(x))
      if (words.length) return shorten(words.join(', '))
    }
  }
  return null
}

/**
 * An ID nobody can read: pass://cHsTo9OsS5…, a UUID, an email's Message-ID, a Matrix room. Names, paths and web addresses still show:
 * it takes a long unbroken run of letters with digits in it, or letters whose case jumps about.
 */
export function isOpaque(v: string): boolean {
  const s = v.trim()
  if (s.length < 16 || /\s/.test(s) || /^https?:\/\//i.test(s)) return false
  if (/^<?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(@\S+)?$/i.test(s)) return true
  return (s.match(/[A-Za-z0-9+=]{16,}/g) ?? []).some((run) => {
    if (/[0-9]/.test(run) && /[A-Za-z]/.test(run)) return true
    const words = run.match(/[A-Z]?[a-z]*/g)?.filter(Boolean) ?? []
    return words.length > 2 && run.length / words.length < 3
  })
}

function shorten(s: string, max = 80): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

export function normalizeToolName(name: string): string {
  return name
    .replace(/^mcp__igor__/, '')
    .replace(/^mcp__[^_]+__/, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
}

/** by the verb a tool's name starts with, and what it's about; null: it starts with none of them */
function byVerb(name: string, noun: string): { doing: string; done: string } | null {
  for (const [re, done, doing] of VERBS) if (re.test(name)) return { doing: `${doing} ${noun}`, done: `${done} ${noun}` }
  return null
}

/** How a call reads when its plugin doesn't say: "search_events" and "calendar" → "Searched calendar" */
export function toolWords(tool: string, noun: string): { doing: string; done: string } {
  const name = normalizeToolName(tool)
  const what = name.replace(/[_.-]+/g, ' ').trim()
  return byVerb(name, noun) ?? { doing: `Using ${noun}${what && `: ${what}`}`, done: `Used ${noun}${what && `: ${what}`}` }
}

export function describeTool(part: Pick<ToolPart, 'name' | 'args' | 'status' | 'words'>): ToolLabel {
  const { words, kind } = wordsOf(part)
  const label = part.status === 'running' ? words.doing : part.status === 'error' ? `${words.doing} failed` : words.done
  return { label, detail: mainArg(parseArgs(part.args)), kind, from: part.words?.from ?? null }
}

function wordsOf(part: Pick<ToolPart, 'name' | 'words'>): { words: { doing: string; done: string }; kind: ToolKind } {
  if (part.words) return { words: part.words, kind: 'other' }
  const name = normalizeToolName(part.name)
  const known = KNOWN[name]
  if (known) return { words: known, kind: known.kind }
  // a connector's, from before calls came with their words: "mail_search" was about mail
  const [about, ...rest] = name.split('_')
  const plain = name.replace(/_/g, ' ').trim()
  return { words: byVerb(rest.join('_'), about) ?? { doing: `Running ${plain}`, done: capitalize(plain) }, kind: 'other' }
}

/** What the assistant is doing right now, for the status line, with one of igor's own tools. Null for any other. */
export const activityLine = (name: string): string | null => KNOWN[normalizeToolName(name)]?.doing ?? null

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s
}

/** One line for a group of steps: "Checked mail · searched calendar · +2 more" */
export function summarizeSteps(parts: MessagePart[]): string {
  const labels: string[] = []
  let thinking = false
  let note = false
  parts.forEach((p, i) => {
    if (p.type === 'thinking') thinking = true
    if (p.type === 'text' && p.private) note = true
    if (p.type !== 'tool') return
    // it worked when it was tried again
    if (p.status === 'error' && parts.some((x, n) => n > i && x.type === 'tool' && x.name === p.name && x.status === 'done')) return
    const { label } = describeTool({ ...p, status: p.status === 'running' ? 'done' : p.status })
    const short = label.replace(/:.*$/, '')
    if (!labels.includes(short)) labels.push(short)
  })
  if (labels.length === 0) return note ? 'Kept a note' : thinking ? 'Thought it through' : 'Worked on it'
  const shown = labels.slice(0, 3).map((l, i) => (i === 0 ? l : l[0].toLowerCase() + l.slice(1)))
  const more = labels.length - shown.length
  return shown.join(' · ') + (more > 0 ? ` · +${more} more` : '')
}

/** say_in_call, once they had hung up: what it said is a message in the chat then */
export const HUNG_UP_BY_THEN = "They've hung up, so it's in the chat"
/** call_user, when they did */
export const PICKED_UP = 'They picked up'
export const isPickedUp = (p: { result?: string | null }): boolean => !!p.result?.startsWith(PICKED_UP)

export const isInChat = (p: { result?: string | null }): boolean => !!p.result?.startsWith(HUNG_UP_BY_THEN)
