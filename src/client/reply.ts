// Answering one message, and what is said in one.
import type { MessagePart, ReplyPart } from '@shared/types'

/** What a person sees of a message, as Markdown; without its words, what else it is. */
export function wordsOf(parts: MessagePart[]): string {
  const words = parts.flatMap((p) => (p.type === 'text' && !p.private && p.text.trim() ? [p.text.trim()] : [])).join('\n\n')
  return words || parts.flatMap((p) => (p.type === 'file' ? [p.name] : p.type === 'action' ? [p.title] : [])).join('\n')
}

/** for a line of text: without what makes it Markdown */
export const oneLine = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
    .replace(/[*`#>|~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)

export const joinWords = (a: string, b: string) => [a.trimEnd(), b].filter(Boolean).join(' ')

const LENGTH = 500

/** What an answer to a message, or to one of its texts, begins with. Until it's sent, `text` is as it was written: show it with oneLine. */
export const replyTo = (messageId: string, mine: boolean, parts: MessagePart[], part?: number): ReplyPart => ({ type: 'reply', messageId, part, mine, text: wordsOf(parts).slice(0, LENGTH) })
