// Turn one line of "arguments" into a list the way a shell would (quotes and backslashes respected),
// and back. Used by the connector editor so people can paste a command straight from a README.

export interface SplitResult {
  args: string[]
  /** plain-language problem, e.g. an unclosed quote; args is still the best guess */
  error: string | null
}

export function splitArgs(input: string): SplitResult {
  const args: string[] = []
  let cur = ''
  let inToken = false
  let quote: '"' | "'" | null = null
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      else cur += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && i + 1 < input.length && '"\\$`'.includes(input[i + 1])) cur += input[++i]
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      inToken = true
    } else if (ch === '\\') {
      inToken = true
      if (i + 1 < input.length) {
        const next = input[++i]
        // a backslash before a line break just continues the line
        if (next !== '\n') cur += next
      }
    } else if (/\s/.test(ch)) {
      if (inToken) args.push(cur)
      cur = ''
      inToken = false
    } else {
      cur += ch
      inToken = true
    }
  }
  if (inToken) args.push(cur)
  return { args, error: quote ? `A ${quote === '"' ? 'double' : 'single'} quote isn't closed.` : null }
}

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/

/** Quote one argument only when it needs it, so `joinArgs(splitArgs(s).args)` reads naturally. */
export function quoteArg(arg: string): string {
  if (arg === '') return "''"
  if (SAFE.test(arg)) return arg
  if (!arg.includes("'")) return `'${arg}'`
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`
}

export function joinArgs(args: string[]): string {
  return args.map(quoteArg).join(' ')
}
