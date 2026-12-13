// Small changes to Markdown before it's drawn, for both apps' Markdown.

/** Text someone typed: links, code, lists and quotes are drawn, and every line stays a line. Nothing becomes a heading, a picture or HTML. */
export function asTyped(text: string): string {
  let fence: string | null = null
  return text
    .split('\n')
    .map((line) => {
      const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
      if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
        fence = fence ? null : mark
        return line
      }
      if (fence) return line
      const words = line
        // `code` stays as it is
        .split(/(`[^`]+`)/)
        .map((s, i) => (i % 2 ? s : s.replace(/<(?!https?:|mailto:)|!(?=\[)|(?<=\w)\*(?=\w)/g, '\\$&')))
        .join('')
        .replace(/^([\s>]*)(#|=+\s*$|-{2,}\s*$)/, '$1\\$2')
      return words.trim() ? `${words}  ` : words
    })
    .join('\n')
}

/** While it's being written: without the first line or two of a table that isn't one yet. */
export const withoutHalfTable = (text: string) => text.replace(/(^|\n\n)\|[^\n]*(\n[\s:|-]*)?$/, '$1')
