// Action cards (show_action): a card in the assistant's reply with one button that opens a place in
// the app. The tool checks the call; the run's fold turns the same arguments into the message part.
import { ACTION_KINDS, type ActionKind, type ActionPart } from '@shared/types'

export const ACTION_TITLE_MAX = 60
export const ACTION_NOTE_MAX = 160
/** actions whose card points at something specific */
const TARGETED = new Set<ActionKind>(['open_connector', 'sign_in_brain'])
export const BRAIN_IDS = ['claude', 'chatgpt'] as const

/** The card for these arguments, or a message saying what's wrong with them. Doesn't check that targets exist. */
export function normalizeAction(args: unknown): ActionPart | string {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const action = typeof a.action === 'string' ? (a.action.trim() as ActionKind) : ''
  if (!ACTION_KINDS.includes(action as ActionKind)) return `action must be one of: ${ACTION_KINDS.join(', ')}.`
  const title = typeof a.title === 'string' ? a.title.replace(/\s+/g, ' ').trim() : ''
  if (!title) return 'title is required (a few words, like "Connect your calendar").'
  if (title.length > ACTION_TITLE_MAX) return `title is too long (${ACTION_TITLE_MAX} characters max).`
  const note = typeof a.note === 'string' ? a.note.replace(/\s+/g, ' ').trim() : ''
  if (note.length > ACTION_NOTE_MAX) return `note is too long (${ACTION_NOTE_MAX} characters max).`
  const target = typeof a.target === 'string' ? a.target.trim() : ''
  const part: ActionPart = { type: 'action', action: action as ActionKind, title }
  // a connection's id is short for its name: "Home Assistant" is homeassistant
  if (target && TARGETED.has(part.action)) part.target = part.action === 'open_connector' ? target.toLowerCase().replace(/[^a-z0-9]/g, '') : target
  if (note) part.note = note
  return part
}
