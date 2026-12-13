import type { Message, MessagePart, ReactionPart } from './types'

export const reactionsOf = (parts: MessagePart[]): ReactionPart[] => parts.filter((p) => p.type === 'reaction')

/** all that it has now */
export const withReactions = (m: Message, reactions: ReactionPart[]): Message => ({ ...m, parts: [...m.parts.filter((p) => p.type !== 'reaction'), ...reactions] })

/** These with that one on or off (without `on`: the other way round). The same list: it was so already. */
export function toggled(reactions: ReactionPart[], emoji: string, part?: number, on?: boolean): ReactionPart[] {
  const others = reactions.filter((r) => r.emoji !== emoji || r.part !== part)
  const isOn = others.length < reactions.length
  if (isOn === on) return reactions
  return isOn ? others : [...reactions, { type: 'reaction', emoji, ...(part === undefined ? {} : { part }) }]
}
