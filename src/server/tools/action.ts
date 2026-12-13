// Action cards (show_action): a card in the assistant's reply with one button that opens a place in
// the app. The tool checks the call; the run's fold turns the same arguments into the message part.
import { PLUGIN_ID } from '@shared/plugin'
import { TOOL_ACTION_KINDS, type ActionKind, type ActionPart } from '@shared/types'
import { idFrom } from '../connectors/custom'
import { BUILTINS } from '../plugins/builtin'

export const ACTION_TITLE_MAX = 60
export const ACTION_NOTE_MAX = 160
/** actions whose card points at something specific */
const TARGETED = new Set<ActionKind>(['open_connector', 'add_connector', 'sign_in_brain'])
export const BRAIN_IDS = ['claude', 'chatgpt'] as const

/** An id, or a name: "Proton Mail" is mail, and the id of others is what their name comes to ("Home Assistant" is homeassistant). */
function connectionId(target: string): string {
  if (PLUGIN_ID.test(target)) return target
  return BUILTINS.find((d) => d.name.toLowerCase() === target.toLowerCase())?.id ?? (idFrom(target) || target)
}

/** The card for these arguments, or a message saying what's wrong with them. Doesn't check that targets exist. */
export function normalizeAction(args: unknown): ActionPart | string {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const action = typeof a.action === 'string' ? (a.action.trim() as ActionKind) : ''
  if (!TOOL_ACTION_KINDS.some((k) => k === action)) return `action must be one of: ${TOOL_ACTION_KINDS.join(', ')}.`
  const title = typeof a.title === 'string' ? a.title.replace(/\s+/g, ' ').trim() : ''
  if (!title) return 'title is required (a few words, like "Connect your calendar").'
  if (title.length > ACTION_TITLE_MAX) return `title is too long (${ACTION_TITLE_MAX} characters max).`
  const note = typeof a.note === 'string' ? a.note.replace(/\s+/g, ' ').trim() : ''
  if (note.length > ACTION_NOTE_MAX) return `note is too long (${ACTION_NOTE_MAX} characters max).`
  const target = typeof a.target === 'string' ? a.target.trim() : ''
  const part: ActionPart = { type: 'action', action: action as ActionKind, title }
  if (target && TARGETED.has(part.action)) part.target = part.action === 'open_connector' ? connectionId(target) : target
  if (note) part.note = note
  return part
}
