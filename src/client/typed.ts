// Text that's typed and saved, where somebody else may write, too.
import { useState } from 'react'
import { ApiError } from './api'

/** A field. Untouched it shows what's saved, whoever saved it; touched it stays as it was typed. */
export function useTyped(saved: string) {
  const [typed, setTyped] = useState<{ text: string; was: string } | null>(null)
  return {
    text: typed?.text ?? saved,
    /** what was there when the typing began */
    was: typed?.was ?? saved,
    dirty: typed !== null,
    set: (text: string) =>
      setTyped((t) => {
        const was = t?.was ?? saved
        return text === was ? null : { text, was }
      }),
    drop: () => setTyped(null),
    /** `text` is saved. What was typed since stays. */
    saved: (text: string) => setTyped((t) => (t && t.text !== text ? { text: t.text, was: text } : null)),
  }
}

/** What somebody else wrote there meanwhile, when that's why it wasn't saved (409). */
export function theirsIn(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null
  const { content } = (e.body ?? {}) as { content?: unknown }
  return typeof content === 'string' ? content : null
}

/** Theirs, and after it every line that's new in mine. All of mine when they took it away. */
export function both(was: string, theirs: string, mine: string): string {
  if (!theirs.trim()) return mine.trimEnd()
  const there = new Set([...was.split('\n'), ...theirs.split('\n')].map((l) => l.trim()).filter(Boolean))
  const added = mine
    .split('\n')
    .filter((l) => !there.has(l.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return added ? `${theirs.trimEnd()}\n\n${added}` : theirs.trimEnd()
}

/** A note's title is its first line, when that's a heading. What's typed comes back out of `joinNote` as it was, also empty lines. */
export function splitNote(text: string): [title: string | null, body: string] {
  const m = text.match(/^\s*#(?: (.*)|)(?:\n{1,2}|$)/)
  return m ? [m[1] ?? '', text.slice(m[0].length)] : [null, text]
}
export const joinNote = (title: string | null, body: string) => (title === null ? body : `# ${title}\n\n${body}`)
