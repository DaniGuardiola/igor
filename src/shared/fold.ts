// One turn's AG-UI events, folded into the parts of its message: by igor to store it, and by the apps while it goes on,
// so nothing changes when the one takes the other's place.
import { isToolDenied, isToolError, resultText } from './tool-result'
import type { MessagePart, ToolWords } from './types'

const MAX_ARGS = 20_000

export interface Turn {
  parts: MessagePart[]
  /** the text or thought that's being written, while nothing else came */
  open: string | null
}

export const emptyTurn: Turn = { parts: [], open: null }

type ToolPart = Extract<MessagePart, { type: 'tool' }>

/** "mcp__igor__send_to_user" → "send_to_user" */
export const cleanToolName = (name: string): string => name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '')

/** the role of a text that nobody but the assistant is meant to read (apps from before leave such a text out) */
export const NOTE = 'note'

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** The same object when the event says nothing about the message. */
export function fold(turn: Turn, ev: Record<string, unknown>): Turn {
  // what a subagent does isn't part of the assistant's own message
  if (ev.subagentRunId) return turn
  const id = str(ev.toolCallId)
  switch (ev.type) {
    case 'TEXT_MESSAGE_START':
      return ev.role && ev.role !== 'assistant' && ev.role !== NOTE ? { ...turn, open: `echo ${str(ev.messageId)}` } : turn
    case 'TEXT_MESSAGE_CONTENT':
    case 'TEXT_MESSAGE_CHUNK':
      if (ev.role === NOTE) return write(turn, 'text', str(ev.messageId), str(ev.delta), true)
      if ((ev.role && ev.role !== 'assistant') || turn.open === `echo ${str(ev.messageId)}`) return turn
      return write(turn, 'text', str(ev.messageId), str(ev.delta))
    case 'TEXT_MESSAGE_END':
      // it's whole, and can be shown; a model may still go on with it (Claude ends each block of a message)
      return turn.open === `text ${str(ev.messageId)}` ? { ...turn, open: `ended ${turn.open}` } : turn
    case 'REASONING_MESSAGE_CONTENT':
    case 'REASONING_MESSAGE_CHUNK':
      return write(turn, 'thinking', str(ev.messageId), str(ev.delta))
    case 'TOOL_CALL_START': {
      if (!id || find(turn, id)) return turn
      const name = cleanToolName(str(ev.toolCallName) || str(ev.toolName) || 'tool')
      return add(turn, { type: 'tool', toolCallId: id, name, args: '', status: 'running', ...(ev.words ? { words: ev.words as ToolWords } : {}) })
    }
    case 'TOOL_CALL_ARGS':
      return change(turn, id, (p) => (p.args.length < MAX_ARGS ? { ...p, args: p.args + str(ev.delta) } : p))
    case 'TOOL_CALL_END':
      return change(turn, id, (p) => (!p.args && ev.input !== undefined ? { ...p, args: JSON.stringify(ev.input).slice(0, MAX_ARGS) } : p))
    case 'TOOL_CALL_RESULT': {
      const result = resultText(ev.content)
      const status = isToolDenied(ev, result) ? 'denied' : isToolError(ev) ? 'error' : 'done'
      // some adapters tell of a call only once it's over
      return change(fold(turn, { ...ev, type: 'TOOL_CALL_START' }), id, (p) => ({ ...p, result, status }))
    }
    default:
      return turn
  }
}

export const add = (turn: Turn, part: MessagePart): Turn => ({ parts: [...turn.parts, part], open: null })

/** This message came now, while it was at work. What's being written goes on where it was. */
export const interject = (turn: Turn, messageId: string): Turn =>
  turn.parts.some((p) => p.type === 'interjection' && p.messageId === messageId) ? turn : { ...turn, parts: [...turn.parts, { type: 'interjection', messageId }] }

/** It's over: so are the calls that still went. */
export const closed = (parts: MessagePart[], isDone: boolean): MessagePart[] =>
  parts.map((p) => (p.type === 'tool' && p.status === 'running' ? (isDone ? { ...p, status: 'done' } : { ...p, status: 'error', result: p.result ?? 'Stopped' }) : p))

/** nothing that anybody can see */
export const BLANK = /^[\s\u200B-\u200D\u2060]*$/

function write(turn: Turn, type: 'text' | 'thinking', messageId: string, delta: string, isNote = false): Turn {
  const open = `${type} ${messageId}`
  // it begins with its first word: a model that has nothing to say may write an empty line, or a space nobody sees
  if (turn.open !== open && turn.open !== `ended ${open}`)
    return BLANK.test(delta) ? turn : { parts: [...turn.parts, { type, text: delta, ...(isNote ? { private: true } : {}) } as MessagePart], open }
  const at = turn.parts.findLastIndex((p) => p.type === type)
  return { open, parts: turn.parts.map((p, i) => (i === at && p.type === type ? { ...p, text: p.text + delta } : p)) }
}

const isCall = (id: string) => (p: MessagePart) => p.type === 'tool' && p.toolCallId === id
const find = (turn: Turn, id: string) => turn.parts.findLast(isCall(id)) as ToolPart | undefined

function change(turn: Turn, id: string, fn: (p: ToolPart) => ToolPart): Turn {
  const part = find(turn, id)
  const next = part && fn(part)
  return next === part ? turn : { ...turn, parts: turn.parts.map((p) => (p === part ? next! : p)) }
}
