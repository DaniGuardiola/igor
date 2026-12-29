import type { Message } from '@shared/types'
import { ownerTimezone } from '../owner'
import { localParts, shortDay } from '../scheduler/time'
import type { ThreadsService } from '../services'
import { oneSaid } from '../threads/quoted'

const LIMIT = 30
/** what was handed over is in between, and not part of this */
const FOR_CALL = 100
/** a conversation that got too long starts over with this: one long message must not fill it again */
const MAX_CHARS = 4000
/** of a call, its end */
const CALL = 120
/** … for the next one: what they had settled in it is most of what matters there */
const MAX_CALL = 8000

type Threads = Pick<ThreadsService, 'messages'>

const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' ')

/** What was said in a call, as the chat it was in remembers it. */
function said(threads: Threads, callThreadId: string, most: number): string {
  const zone = ownerTimezone()
  const { messages } = threads.messages(callThreadId, { limit: CALL })
  const all = messages.flatMap((m) => (m.role !== 'system' && textOf(m) ? [`(${localParts(new Date(m.createdAt), zone).time}) ${m.role === 'user' ? 'Them' : 'You'}: ${oneSaid(textOf(m))}`] : []))
  let left = most
  const lines = all.slice(all.findLastIndex((l) => (left -= l.length + 1) < 0) + 1)
  // one that's too long by itself
  const text = lines.join('\n') || (all.at(-1) ?? '').slice(0, most)
  const day = messages[0] ? `, ${shortDay(new Date(messages[0].createdAt), zone)}` : ''
  return `[a voice call with them${day}; what was said]\n${lines.length < all.length ? '…\n' : ''}${text}\n[end of the call]`
}

/** … in words, for a brain that hears of it in its next message */
export const earlier = (said: { role: 'user' | 'assistant'; text: string }[]) =>
  said.length ? `[igor: the conversation so far, only its end]\n${said.map((m) => `${m.role === 'assistant' ? 'You' : 'Them'}: ${m.text}`).join('\n\n')}\n[igor: end of it; what follows is new]\n` : ''

/**
 * The end of a thread's conversation, for a brain that starts over in it: without the message the turn is about.
 * `forCall`: all that the two of them wrote, for a call that begins.
 */
export function recentMessages(threads: Threads, threadId: string, { forCall = false } = {}): { role: 'user' | 'assistant'; text: string; at: string; isCall?: true }[] {
  const calls = (m: Message) => m.parts.flatMap((p) => (p.type === 'call' ? [p.threadId] : []))
  // what igor said to the owner isn't part of it; what only the assistant reads (a helper's report) is
  const list = threads
    .messages(threadId, { limit: forCall ? FOR_CALL : LIMIT })
    .messages.filter((m) => (m.role !== 'system' || (m.context && !forCall) || calls(m).length) && !(forCall && m.fromAgent))
  return (forCall ? list : list.slice(0, list.findLastIndex((m) => m.role === 'assistant') + 1)).flatMap((m) => {
    const at = m.createdAt
    const [call] = calls(m)
    if (call) return [{ role: 'user' as const, text: said(threads, call, forCall ? MAX_CALL : MAX_CHARS), at, isCall: true as const }]
    const parts: string[] = []
    m.parts.forEach((p, i) => {
      const x =
        p.type === 'reply'
          ? `[answers: "${p.text}"]`
          : p.type === 'reaction'
            ? `[${m.role === 'assistant' ? 'they' : 'you'} reacted ${p.emoji}]`
            : p.type === 'text' && !(forCall && p.private)
              ? p.private
                ? `[a note of yours, which they haven’t seen: ${p.text}]`
                : p.text
              : p.type === 'file' && forCall
                ? `[file: ${p.name}]`
                : ''
      if (!x) return
      // an assistant's paragraphs are parts of their own
      if (p.type === 'text' && m.parts[i - 1]?.type === 'text' && parts.length) parts[parts.length - 1] += `\n\n${x}`
      else parts.push(x)
    })
    const text = [!forCall && m.context, ...parts].filter(Boolean).join('\n').trim()
    if (!text) return []
    return [{ role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const), text: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text, at }]
  })
}
