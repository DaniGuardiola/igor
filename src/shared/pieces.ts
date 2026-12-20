// What an assistant says goes out the way texts do: each paragraph is a message of its own. A code block, a list, and a line
// that leads into what follows (a heading, or a line that ends with ":") stay with what they belong to.
import type { MessagePart } from './types'

const FENCE = /^ {0,3}(`{3,}|~{3,})/
/** a line with nothing anybody sees */
const BLANK = /^[\s\u200B-\u200D\u2060]*$/
const ITEM = /^\s*([-*+]|\d+[.)])\s/
/** a list item's next paragraph, or a block of code by indent */
const INDENTED = /^( {2,}|\t)\S/
const HEADING = /^ {0,3}#{1,6} [^\n]*$/

function belongs(before: string, block: string) {
  const last = before.split('\n\n').at(-1)!
  if (before.endsWith(':') || HEADING.test(last)) return true
  const isList = ITEM.test(last) || INDENTED.test(last)
  return isList && (ITEM.test(block) || INDENTED.test(block))
}

/** A text's messages, in order. */
export const pieces = (text: string): string[] => split(text).out

/** Of a text that's still being written, the messages that are whole: not its last, unless a new paragraph has begun that can't be part of it. */
export function whole(text: string): string[] {
  const at = text.lastIndexOf('\n')
  const { out, isFenced } = split(text.slice(0, at + 1))
  const last = out.at(-1)
  const begun = text.slice(at + 1)
  const isOver = at >= 0 && !isFenced && BLANK.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))
  // a line that has only begun could still be an item of a list, or indented
  const can = (line: string) => last !== undefined && belongs(last, line)
  const isOpen = !isOver || (/^\s*([-*+]|\d+[.)]?)?$/.test(begun) ? can('- x') || can('  x') : can(begun))
  return isOpen ? out.slice(0, -1) : out
}

function split(text: string) {
  const blocks: string[][] = [[]]
  let fence: string | null = null
  for (const line of text.split('\n')) {
    const mark = FENCE.exec(line)?.[1]
    // a fence ends with one like it, as long or longer
    if (mark && !fence) fence = mark
    else if (mark && mark[0] === fence?.[0] && mark.length >= fence.length && !line.trim().slice(mark.length)) fence = null
    if (!fence && !mark && BLANK.test(line)) blocks.push([])
    else blocks.at(-1)!.push(line)
  }
  const out: string[] = []
  // a block's indent says what it is
  for (const block of blocks.map((b) => b.join('\n').trimEnd()).filter(Boolean)) {
    const before = out.at(-1)
    if (before !== undefined && belongs(before, block)) out[out.length - 1] = `${before}\n\n${block}`
    else out.push(block)
  }
  // a first line's indent says what it is (code)
  return { out: out.filter((piece) => !BLANK.test(piece)).map((piece) => piece.replace(/^\n+/, '')), isFenced: !!fence }
}

/** Its texts, one message each. */
export const asPieces = (parts: MessagePart[]): MessagePart[] =>
  parts.some((p) => p.type === 'text') ? parts.flatMap((p): MessagePart[] => (p.type === 'text' ? pieces(p.text).map((text) => ({ ...p, text })) : [p])) : parts
