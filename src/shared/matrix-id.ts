// A Matrix ID as it's typed, made into one: igor fills in what's obvious instead of saying what's missing.

export const MATRIX_ID = /^@[^\s:@]+:[A-Za-z0-9.-]+(?::\d{1,5})?$/

/** Where an ID without a server is: the biggest one, where most people make their account. */
export const DEFAULT_SERVER = 'matrix.org'

/**
 * "jimmy" is @jimmy:matrix.org, "jimmy@example.org" is @jimmy:example.org, a matrix.to link is the ID in it. Capitals go
 * (servers only make lowercase IDs, and phones capitalise the first letter). Nothing typed stays nothing.
 */
export function asMatrixId(typed: string): string {
  let t = typed.replace(/\s+/g, '').toLowerCase()
  t = t.replace(/^(?:https?:\/\/)?matrix\.to\/#\//, '')
  if (!t) return ''
  const email = /^@?([^@:]+)@([^@:]+)$/.exec(t)
  if (email) t = `${email[1]}:${email[2]}`
  if (!t.startsWith('@')) t = `@${t}`
  if (!t.includes(':')) t = `${t}:${DEFAULT_SERVER}`
  return t
}
