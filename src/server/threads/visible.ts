// What the owner can see of a message, as plain words: for a chat's last line, what is unread and the search.
import type { Message, MessagePart, ReplyPart, SearchHit } from '@shared/types'

const LINE = 140
const EXCERPT = 120
const QUOTE = 200
const MAX_WORDS = 12

/** SQL: the owner can see something of the message `m` */
export const IS_VISIBLE = `EXISTS (SELECT 1 FROM json_each(m.parts) p WHERE p.value ->> '$.type' IN ('file', 'action')
  OR (p.value ->> '$.type' = 'text' AND p.value ->> '$.private' IS NULL AND trim(p.value ->> '$.text') <> ''))`

/**
 * SQL: `m` is only a card (not one that asks for a hand), and the turn it's from said something with it: that is what counts.
 * Not what the owner had seen by then (`readAt`, SQL as well), or what was said before they wrote again.
 */
export const isCardOf = (
  readAt = `''`,
) => `(m.role = 'assistant' AND m.run_id IS NOT NULL AND m.parts ->> '$[0].type' = 'action' AND m.parts NOT LIKE '%"action":"take_over"%' AND json_array_length(m.parts) = 1
  AND EXISTS (SELECT 1 FROM message o, json_each(o.parts) q WHERE o.thread_id = m.thread_id AND o.run_id = m.run_id AND o.role = 'assistant'
    AND q.value ->> '$.type' = 'text' AND q.value ->> '$.private' IS NULL AND o.created_at > ${readAt}
    AND NOT EXISTS (SELECT 1 FROM message u WHERE u.thread_id = m.thread_id AND u.role = 'user' AND u.source IN ('web', 'matrix')
      AND u.created_at > min(o.created_at, m.created_at) AND u.created_at < max(o.created_at, m.created_at))))`

export const visibleText = (parts: MessagePart[]): string => parts.flatMap((p) => (p.type === 'text' && !p.private ? [p.text] : [])).join('\n')

/** … and the names of its files */
export const searchText = (parts: MessagePart[]): string => [visibleText(parts), ...parts.flatMap((p) => (p.type === 'file' ? [p.name] : []))].filter(Boolean).join('\n')

const MARKS: [RegExp, string][] = [
  // fences; links and images; quotes, headings and lists; what's bold, struck or code; what's in italics
  [/^\s*(?:```|~~~).*$/gm, ''],
  [/!?\[([^\]]*)\]\([^)]*\)/g, '$1'],
  [/^\s*(?:(?:#{1,6}|>+|[-*+])\s+)+(?:\[[ xX]\]\s+)?/gm, ''],
  [/\*\*|~~|`/g, ''],
  [/(?<![\p{L}\p{N}])([*_]{1,2})(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}])/gu, '$2'],
]

/** Markdown without its marks, in one line */
export function plain(markdown: string): string {
  const rows = markdown.replace(/^\s*\|(.*)\|\s*$/gm, (_, row: string) => (/^[\s|:-]+$/.test(row) ? '' : row.replaceAll('|', ' ')))
  return MARKS.reduce((text, [mark, by]) => text.replace(mark, by), rows)
    .replace(/\s+/g, ' ')
    .trim()
}

/** A message in one line: what it says, or else what is in it. Empty: the owner can't see any of it. */
export function oneLine(parts: MessagePart[], max = LINE): string {
  const rest = parts.flatMap((p) => {
    if (p.type === 'file') return [p.name]
    return p.type === 'action' ? [p.action === 'take_over' ? `${p.title}: ${p.note}` : p.title] : []
  })
  return clip(plain(visibleText(parts)) || rest.join(', ').replace(/\s+/g, ' '), max)
}

export const clip = (text: string, max: number): string => (text.length <= max ? text : `${start(text, max - 1)}…`)

/** not half an emoji */
const start = (text: string, length: number) =>
  text
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()

/** A message as an assistant reads of it: "#Qm2v8c" */
export const called = (id: string) => `#${id.slice(0, REF)}`
export const REF = 6

/** One of its texts, or all of it */
export function pieceOf(parts: MessagePart[], part = -1): MessagePart[] {
  const one = parts[part]
  return one?.type === 'text' && !one.private ? [one] : parts
}

/** What an answer to a message, or to one of its texts, keeps of it. null: there's nothing to see in it */
export function replyPart(m: Message, part?: number): ReplyPart | null {
  const piece = pieceOf(m.parts, part)
  const text = oneLine(piece, QUOTE)
  const mine = m.role === 'user' && (m.source === 'web' || m.source === 'matrix')
  return text && m.role !== 'system' ? { type: 'reply', messageId: m.id, ...(piece === m.parts ? {} : { part }), mine, text } : null
}

/** What a message comes to, for a notification: what it says after its last step, line by line. `max`: bytes as JSON */
export function summary(parts: MessagePart[], max: number): string {
  const end = parts.slice(parts.findLastIndex((p) => p.type === 'tool' && p.name !== 'show_action') + 1)
  const lines = (visibleText(end).trim() || visibleText(parts)).split('\n').flatMap((line) => {
    const text = plain(line)
    return text ? [/^\s*[-*+]\s/.test(line) ? `• ${text}` : text] : []
  })
  return cut(lines.join('\n') || oneLine(parts), max)
}

/** `max`: bytes as JSON */
export function cut(text: string, max: number): string {
  let out = text
  while (Buffer.byteLength(JSON.stringify(out)) > max) out = `${start(out, Math.min(max, Math.floor(out.length * 0.95)))}…`
  return out
}

// ── search ──────────────────────────────────────────────────────────────────

const WORD = /[\p{L}\p{N}\p{M}]+/gu

/** as the index compares words: without case and accents */
const fold = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export const searchWords = (query: string): string[] => (query.match(WORD) ?? []).slice(0, MAX_WORDS)

/** for the index: all of them, the last one as the start of a word */
export const searchQuery = (words: string[]): string => words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ')

/** The text around the first of the words, in pieces; null when they aren't all in it. */
export function excerpt(markdown: string, words: string[]): SearchHit['excerpt'] | null {
  const text = plain(markdown)
  const wanted = words.map(fold)
  const found = new Set<string>()
  const hits: { from: number; to: number }[] = []
  for (const m of text.matchAll(WORD)) {
    const word = fold(m[0])
    const here = wanted.filter((w, i) => (i === wanted.length - 1 ? word.startsWith(w) : word === w))
    if (!here.length) continue
    here.forEach((w) => found.add(w))
    hits.push({ from: m.index, to: m.index + m[0].length })
  }
  if (!hits.length || wanted.some((w) => !found.has(w))) return null

  let [from, to] = [0, text.length]
  const first = hits[0]
  if (to > EXCERPT) {
    from = Math.max(0, Math.min(first.from - EXCERPT / 3, to - EXCERPT))
    to = from + EXCERPT
    // whole words, as far as the first hit leaves room
    if (from) from = Math.min(first.from, text.indexOf(' ', from) + 1 || first.from)
    if (to < text.length && text.lastIndexOf(' ', to) > first.to) to = text.lastIndexOf(' ', to)
  }
  const pieces: SearchHit['excerpt'] = []
  const add = (text: string, hit: boolean) => void (text && pieces.push({ text, hit }))
  let before = from ? '…' : ''
  let at = from
  for (const h of hits) {
    if (h.from >= to) break
    add(before + text.slice(at, h.from), false)
    at = Math.min(h.to, to)
    add(text.slice(h.from, at), true)
    before = ''
  }
  add(text.slice(at, to) + (to < text.length ? '…' : ''), false)
  return pieces
}
