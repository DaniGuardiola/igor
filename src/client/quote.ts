// Answering one message: what was said goes before the answer as a quote, so the assistant, Matrix and search read it as it is.
import type { MessagePart } from '@shared/types'

export interface Reply {
  /** who said it */
  who: string
  text: string
}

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

/** Words after others; after a quote they are a paragraph of their own. */
export const joinWords = (a: string, b: string) => [a.trimEnd(), b].filter(Boolean).join(/(^|\n)>.*$/.test(a.trimEnd()) ? '\n\n' : ' ')

const LINES = 4
const CHARS = 300

/** The start of it, as a quote. An answer to somebody else's words is quoted without those. */
export function quote(text: string): string {
  const all = text.split('\n').filter((l) => l.trim())
  const own = all.filter((l) => !/^\s*>/.test(l))
  const lines = own.length ? own : all.map((l) => l.replace(/^[\s>]+/, ''))
  let out = lines.slice(0, LINES).join('\n')
  if (out.length > CHARS) out = out.slice(0, CHARS).replace(/\s+\S*$/, '')
  if (out.length < lines.join('\n').length) out += '…'
  return out.replace(/^/gm, '> ')
}

export const withQuote = (reply: Reply | null, text: string) => (reply ? [quote(reply.text), text].filter(Boolean).join('\n\n') : text)
