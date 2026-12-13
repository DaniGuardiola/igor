// Human labels for tool calls: "mail_query" → "Searched mail", with the main argument as detail.
import type { MessagePart } from '@shared/types'

type ToolPart = Extract<MessagePart, { type: 'tool' }>

export interface ToolLabel {
  /** past tense when finished, "-ing" while running: "Searched mail" / "Searching mail" */
  label: string
  /** the main argument, short: the query, URL, command, recipient… */
  detail: string | null
  /** lucide-ish category used to pick an icon */
  kind: ToolKind
}

export type ToolKind = 'mail' | 'calendar' | 'chat' | 'files' | 'password' | 'bank' | 'location' | 'web' | 'computer' | 'memory' | 'schedule' | 'todo' | 'message' | 'agent' | 'other'

/** connector prefix → noun + kind */
const NOUNS: [RegExp, string, ToolKind][] = [
  [/^(proton_?)?mail(?=_|$)/, 'mail', 'mail'],
  [/^(proton_?)?cal(endar)?(?=_|$)/, 'calendar', 'calendar'],
  [/^(proton_?)?drive(?=_|$)/, 'Drive', 'files'],
  [/^(proton_?)?pass(words?)?(?=_|$)/, 'passwords', 'password'],
  [/^(beeper|chats?)(?=_|$)/, 'chats', 'chat'],
  [/^(enable_?)?bank(ing)?(?=_|$)/, 'the bank', 'bank'],
  [/^((google_?)?find_?hub|findmy)(?=_|$)/, 'Find Hub', 'location'],
  [/^computer(?=_|$)/, 'the computer', 'computer'],
]

/** igor's own and built-in tools */
const KNOWN: Record<string, { done: string; doing: string; kind: ToolKind }> = {
  send_to_user: { done: 'Sent you a message', doing: 'Writing to you', kind: 'message' },
  react: { done: 'Reacted', doing: 'Reacting', kind: 'message' },
  remember: { done: 'Remembered', doing: 'Remembering', kind: 'memory' },
  forget: { done: 'Forgot', doing: 'Forgetting', kind: 'memory' },
  recall: { done: 'Looked through memory', doing: 'Looking through memory', kind: 'memory' },
  schedule: { done: 'Scheduled', doing: 'Scheduling', kind: 'schedule' },
  list_schedules: { done: 'Checked schedules', doing: 'Checking schedules', kind: 'schedule' },
  cancel_schedule: { done: 'Cancelled a schedule', doing: 'Cancelling a schedule', kind: 'schedule' },
  watch: { done: 'Set up a watch', doing: 'Setting up a watch', kind: 'schedule' },
  list_watches: { done: 'Checked watches', doing: 'Checking watches', kind: 'schedule' },
  cancel_watch: { done: 'Cancelled a watch', doing: 'Cancelling a watch', kind: 'schedule' },
  todo_add: { done: 'Added a todo', doing: 'Adding a todo', kind: 'todo' },
  todo_list: { done: 'Checked todos', doing: 'Checking todos', kind: 'todo' },
  todo_done: { done: 'Ticked off a todo', doing: 'Ticking off a todo', kind: 'todo' },
  delegate: { done: 'Started a helper', doing: 'Starting a helper', kind: 'agent' },
  ask_agent: { done: 'Asked another assistant', doing: 'Asking another assistant', kind: 'agent' },
  send_file: { done: 'Sent a file', doing: 'Sending a file', kind: 'files' },
  // Codex's own tools in the computer
  command_execution: { done: 'Ran a command', doing: 'Running a command', kind: 'computer' },
  file_change: { done: 'Edited files', doing: 'Editing files', kind: 'files' },
  computer_request_human: { done: 'Asked for your hands', doing: 'Asking for your hands', kind: 'computer' },
  websearch: { done: 'Searched the web', doing: 'Searching the web', kind: 'web' },
  web_search: { done: 'Searched the web', doing: 'Searching the web', kind: 'web' },
  webfetch: { done: 'Read a page', doing: 'Reading a page', kind: 'web' },
  web_fetch: { done: 'Read a page', doing: 'Reading a page', kind: 'web' },
  // changing itself
  update_profile: { done: 'Updated the profile', doing: 'Updating the profile', kind: 'agent' },
  update_instructions: { done: 'Updated the instructions', doing: 'Updating the instructions', kind: 'agent' },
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
  'text',
  'message',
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
 * An ID nobody can read: pass://cHsTo9OsS5…, a UUID, a Matrix room. Names, paths and web addresses still show:
 * it takes a long unbroken run of letters with digits in it, or letters whose case jumps about.
 */
export function isOpaque(v: string): boolean {
  const s = v.trim()
  if (s.length < 16 || /\s/.test(s) || /^https?:\/\//i.test(s)) return false
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return true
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

/** How a call reads when nobody said: by the verb its name starts with, and what it's about ("search_events", "calendar"). */
export function toolWords(tool: string, noun: string): { doing: string; done: string } {
  const name = normalizeToolName(tool)
  for (const [re, done, doing] of VERBS) if (re.test(name)) return { doing: `${doing} ${noun}`, done: `${done} ${noun}` }
  const what = name.replace(/[_.-]+/g, ' ').trim()
  return { doing: `Using ${noun}${what && `: ${what}`}`, done: `Used ${noun}${what && `: ${what}`}` }
}

export function describeTool(part: Pick<ToolPart, 'name' | 'args' | 'status'>): ToolLabel {
  const name = normalizeToolName(part.name)
  const running = part.status === 'running'
  const args = parseArgs(part.args)
  const detail = mainArg(args)
  const known = KNOWN[name]
  if (known) return { label: running ? known.doing : known.done, detail, kind: known.kind }

  for (const [re, noun, kind] of NOUNS) {
    const m = name.match(re)
    if (!m) continue
    const rest = name.slice(m[0].length).replace(/^_+/, '')
    const words = toolWords(rest, noun)
    if (kind === 'mail' && words.done.startsWith('Sent')) return { label: running ? 'Sending an email' : 'Sent an email', detail, kind }
    if (kind === 'chat' && words.done.startsWith('Sent')) return { label: running ? 'Sending a message' : 'Sent a message', detail, kind }
    if (kind === 'calendar' && words.done.startsWith('Added') && /event/.test(rest)) return { label: running ? 'Adding an event' : 'Added an event', detail, kind }
    return { label: running ? words.doing : words.done, detail, kind }
  }
  const words = name.replace(/_/g, ' ').trim()
  return { label: running ? `Running ${words}` : capitalize(words), detail, kind: 'other' }
}

/** What the assistant is doing right now, for the status line: "Checking passwords". Null for a tool it doesn't know. */
export function activityLine(name: string, args: unknown): string | null {
  const l = describeTool({ name, args: args && typeof args === 'object' ? JSON.stringify(args) : '', status: 'running' })
  return l.kind === 'other' && !KNOWN[normalizeToolName(name)] ? null : l.label
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s
}

/** One line for a group of steps: "Checked mail · searched calendar · +2 more" */
export function summarizeSteps(parts: MessagePart[]): string {
  const labels: string[] = []
  let thinking = false
  let note = false
  for (const p of parts) {
    if (p.type === 'thinking') thinking = true
    if (p.type === 'text' && p.private) note = true
    if (p.type !== 'tool') continue
    const { label } = describeTool({ ...p, status: p.status === 'running' ? 'done' : p.status })
    const short = label.replace(/:.*$/, '')
    if (!labels.includes(short)) labels.push(short)
  }
  if (labels.length === 0) return note ? 'Kept a note' : thinking ? 'Thought it through' : 'Worked on it'
  const shown = labels.slice(0, 3).map((l, i) => (i === 0 ? l : l[0].toLowerCase() + l.slice(1)))
  const more = labels.length - shown.length
  return shown.join(' · ') + (more > 0 ? ` · +${more} more` : '')
}
