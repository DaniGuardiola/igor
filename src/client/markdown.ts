// Small changes to Markdown before it's drawn, for both apps' Markdown.

/** `code` and addresses stay as they are */
const AS_IT_IS = /(`[^`]+`|<?https?:\/\/[^\s<]+)/

/** Changes the lines that aren't in a block of code. */
function eachLine(text: string, change: (line: string) => string): string {
  let fence: string | null = null
  return text
    .split('\n')
    .map((line) => {
      const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
      if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
        fence = fence ? null : mark
        return line
      }
      return fence ? line : change(line)
    })
    .join('\n')
}

const inWords = (line: string, what: RegExp, by: string) =>
  line
    .split(AS_IT_IS)
    .map((s, i) => (i % 2 ? s : s.replace(what, by)))
    .join('')

/** Text someone typed: links, code, lists and quotes are drawn, and every line stays a line, as far in as it was. Nothing becomes a heading, a picture or HTML. */
export function asTyped(text: string): string {
  let inList = false
  return eachLine(text, (line) => {
    if (!line.trim()) return line
    inList = /^ {0,3}([-*+]|\d+[.)])\s/.test(line) || (inList && /^\s/.test(line))
    const words = inWords(line, /<(?!mailto:)|!(?=\[)|(?<=\w)\*(?=\w)/g, '\\$&').replace(/^([\s>]*)(#|=+\s*$|-{2,}\s*$)/, '$1\\$2')
    // spaces before it would make it code, or be gone
    const start = inList ? words : words.replace(/^\s+/, (s) => s.replaceAll('\t', '    ').replaceAll(' ', '\u00a0'))
    return `${start}  `
  })
}

/** A picture that isn't igor's own is only a link: nothing is asked for at an address an assistant was tricked into writing. */
export const withoutPictures = (text: string) => eachLine(text, (line) => inWords(line, /!(?=\[)(?!\[[^\]]*\]\(\/(api\/files|avatars|api\/connectors)\/)/g, ''))

/** While it's being written: without the first line or two of a table that isn't one yet. */
export const withoutHalfTable = (text: string) => text.replace(/(^|\n\n)\|[^\n]*(\n[\s:|-]*)?$/, '$1')
