// The owner's reactions that an assistant hasn't heard of: it's told with its next turn in that chat.
import type { Message, MessageSource } from '@shared/types'
import { kvDelete, kvGet, kvSet } from '../db'
import { called, oneLine } from './visible'

export interface Reacted {
  messageId: string
  emoji: string
  /** false: they took it back */
  on: boolean
  source: MessageSource
  at: string
}

/** telling: the turn that goes on was given these */
interface Kept {
  waiting: Reacted[]
  telling: Reacted[]
}

const key = (threadId: string) => `reactions.${threadId}`
const read = (threadId: string) => kvGet<Kept>(key(threadId)) ?? { waiting: [], telling: [] }
const keep = (threadId: string, kept: Kept) => (kept.waiting.length || kept.telling.length ? kvSet(key(threadId), kept) : kvDelete(key(threadId)))

/** one and its opposite come to nothing */
function add(to: Reacted[], r: Reacted): Reacted[] {
  const at = to.findIndex((x) => x.messageId === r.messageId && x.emoji === r.emoji)
  return at < 0 ? [...to, r] : to.toSpliced(at, 1)
}

/** false: nothing to tell any more, it was the opposite of one that waited */
export function noteReaction(threadId: string, r: Reacted): boolean {
  const kept = read(threadId)
  const waiting = add(kept.waiting, r)
  keep(threadId, { ...kept, waiting })
  return waiting.length > kept.waiting.length
}

export function takeReactions(threadId: string): Reacted[] {
  const { waiting, telling } = read(threadId)
  const all = waiting.reduce(add, telling)
  keep(threadId, { waiting: [], telling: all })
  return all
}

/** The turn that took them is over. told: false when it failed, so the next one hears of them. */
export function settleReactions(threadId: string, told: boolean) {
  const { waiting, telling } = read(threadId)
  keep(threadId, { waiting: told ? waiting : waiting.reduce(add, telling), telling: [] })
}

export const forgetReactions = (threadId: string) => kvDelete(key(threadId))

/** As the assistant reads it: `reacted 👍 to your message #Qm2v8c: "Want me to book it?"` */
export function reactionLine(r: Reacted, message: Message): string {
  const text = oneLine(message.parts)
  return `${r.on ? `reacted ${r.emoji} to` : `took back their ${r.emoji} on`} your message ${called(message.id)}${text ? `: "${text}"` : ''}`
}
