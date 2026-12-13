// What igor says when something went wrong: one sentence, and a card with the way out when signing in is it.
import type { MessagePart } from '@shared/types'

const SIGNED_OUT = /^(?:(Claude|ChatGPT) is signed out\b|Your (Claude) API key doesn’t work\b)/

/** A brain's error; the card says the rest when it's the sign-in. */
export const shortError = (error: string): string => SIGNED_OUT.exec(error)?.[0].concat('.') ?? error

/** "Claude is signed out, so “Morning briefing” is waiting."; a reason of several sentences stands by itself. */
export function soThat(reason: string, what: string): string {
  if (!/[.!?…]\s/.test(reason)) return `${reason.replace(/[.…]$/, '')}, so ${what}.`
  return `${reason} ${what[0].toUpperCase()}${what.slice(1)}.`
}

export function problem(text: string): MessagePart[] {
  const [, signedOut, badKey] = SIGNED_OUT.exec(text) ?? []
  const name = signedOut ?? badKey
  return [{ type: 'text', text, problem: true }, ...(name ? [{ type: 'action', action: 'sign_in_brain', target: name.toLowerCase(), title: `Sign in to ${name}` } as const] : [])]
}
