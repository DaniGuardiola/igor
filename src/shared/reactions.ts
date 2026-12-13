import type { Message, MessagePart } from './types'

export const reactionsOf = (parts: MessagePart[]): string[] => parts.flatMap((p) => (p.type === 'reaction' ? [p.emoji] : []))

/** all that it has now */
export const withReactions = (m: Message, emojis: string[]): Message => ({
  ...m,
  parts: [...m.parts.filter((p) => p.type !== 'reaction'), ...emojis.map((emoji) => ({ type: 'reaction' as const, emoji }))],
})
