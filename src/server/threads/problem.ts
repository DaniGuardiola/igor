// What igor says when something went wrong: one sentence, and what puts it right when that's signing in or trying again.
import type { MessagePart } from '@shared/types'

const SIGNED_OUT = /(?:(Claude|ChatGPT) is signed out|[Yy]our (Claude) API key doesn’t work)\./

/** "“Morning briefing” didn’t finish: Claude is busy right now." `why`: the way out, if any, is left out; here it's another one. */
export function because(what: string, why: string): string {
  const cause = why.match(/^(?:“[^”]*”|.)*?[.!?…](?=\s|$)/)?.[0] ?? `${why}.`
  return `${what}: ${cause.replace(/^(It|This|The|Your)\b/, (w) => w.toLowerCase())}`
}

/** `retry`: the thread whose last run can be tried again */
export function problem(text: string, retry?: string): MessagePart[] {
  const [, signedOut, badKey] = SIGNED_OUT.exec(text) ?? []
  const name = signedOut ?? badKey
  return [
    { type: 'text', text, problem: true, ...(retry ? { retry } : {}) },
    ...(name ? [{ type: 'action', action: 'sign_in_brain', target: name.toLowerCase(), title: `Sign in to ${name}` } as const] : []),
  ]
}
