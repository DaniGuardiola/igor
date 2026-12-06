// Watch matchers: small, source-specific JSON objects matched against connector events.
// Every given key must match (AND); a key's value may be a string or a list (any of them).
// Text matching is case- and accent-insensitive substring matching.
import type { ConnectorEvent } from '../services'

type Field = (data: Record<string, unknown>) => unknown[]
interface KeySpec {
  fields: Field
  exact?: boolean
  help: string
}

const str = (v: unknown) => (v === null || v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)])
const get =
  (...keys: string[]): Field =>
  (d) =>
    keys.flatMap((k) => str(d[k]))

export const SOURCES: Record<string, { name: string; keys: Record<string, KeySpec> }> = {
  mail: {
    name: 'new email',
    keys: {
      from: { fields: get('fromAddress', 'fromName', 'from'), help: 'sender name or address part, e.g. "zoe@" or "Zoë Müller"' },
      to: { fields: get('to', 'cc'), help: 'recipient address part' },
      subject: { fields: get('subject'), help: 'words in the subject' },
      subjectContains: { fields: get('subject'), help: 'same as subject' },
      thread: { fields: get('references', 'inReplyTo'), exact: true, help: 'Message-ID of a sent email ("<…@…>") to catch replies to it' },
    },
  },
  beeper: {
    name: 'new chat message (WhatsApp, Signal, Telegram, … via Beeper)',
    keys: {
      chat: { fields: get('chatName', 'chatId'), help: 'chat name (or chat id), e.g. "Mum"' },
      chatId: { fields: get('chatId'), exact: true, help: 'exact chat id from beeper_search_chats' },
      sender: { fields: get('senderName', 'senderId'), help: 'sender name, for one person in a group' },
      from: { fields: get('senderName', 'senderId'), help: 'same as sender' },
      text: { fields: get('text'), help: 'words in the message' },
      textContains: { fields: get('text'), help: 'same as text' },
    },
  },
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()

/** Throws a human message listing the valid keys when the matcher is unusable. Returns a clean copy. */
export function validateMatch(source: string, match: unknown): Record<string, string | string[]> {
  const spec = SOURCES[source]
  if (!spec) throw new Error(`Unknown watch source "${source}". Use one of: ${Object.keys(SOURCES).join(', ')}.`)
  if (!match || typeof match !== 'object' || Array.isArray(match)) throw new Error(`match must be an object, e.g. ${example(source)}.`)
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(match as Record<string, unknown>)) {
    if (!spec.keys[k]) throw new Error(`"${k}" isn't a ${source} match key. Use: ${keysHelp(source)}.`)
    const vals = str(v).map((x) => x.trim()).filter(Boolean)
    if (!vals.length) continue
    if (vals.some((x) => x.length > 300)) throw new Error(`match.${k} is too long.`)
    out[k] = Array.isArray(v) ? vals : vals[0]
  }
  if (!Object.keys(out).length) throw new Error(`Give at least one match key so the watch doesn't fire on everything: ${keysHelp(source)}.`)
  return out
}

export function keysHelp(source: string) {
  return Object.entries(SOURCES[source]?.keys ?? {})
    .map(([k, s]) => `${k} (${s.help})`)
    .join('; ')
}

function example(source: string) {
  return source === 'mail' ? '{"from":"ana@"}' : '{"chat":"Mum"}'
}

export function matches(match: Record<string, unknown>, e: ConnectorEvent): boolean {
  const spec = SOURCES[e.source]
  if (!spec) return false
  for (const [k, v] of Object.entries(match)) {
    const key = spec.keys[k]
    if (!key) return false
    const wanted = str(v).map(norm).filter(Boolean)
    if (!wanted.length) continue
    const have = key.fields(e.data).map((x) => norm(String(x)))
    const ok = wanted.some((w) => have.some((h) => (key.exact ? h === w : h.includes(w))))
    if (!ok) return false
  }
  return true
}
