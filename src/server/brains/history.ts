import type { Message } from '@shared/types'
import type { Services } from '../services'
import { recordOf } from '../threads/call-record'

const LIMIT = 30
/** what was handed over is in between, and not part of this */
const FOR_CALL = 100
/** a conversation that got too long starts over with this: one long message must not fill it again */
const MAX_CHARS = 4000
type Threads = Pick<Services, 'threads'>

/** … in words, for a brain that hears of it in its next message */
export const earlier = (said: { role: 'user' | 'assistant'; text: string }[]) =>
  said.length ? `[igor: the conversation so far, only its end]\n${said.map((m) => `${m.role === 'assistant' ? 'You' : 'Them'}: ${m.text}`).join('\n\n')}\n[igor: end of it; what follows is new]\n` : ''

/**
 * The end of a thread's conversation, for a brain that starts over in it: without the message the turn is about.
 * `forCall`: all that the two of them wrote, for a call that begins (it's told of the calls before it by itself).
 */
export function recentMessages(s: Threads, threadId: string, { forCall = false } = {}): { role: 'user' | 'assistant'; text: string; at: string }[] {
  const calls = (m: Message) => m.parts.flatMap((p) => (p.type === 'call' ? [p.threadId] : []))
  // what igor said to the owner isn't part of it; what only the assistant reads (a helper's report) is
  const list = s.threads
    .messages(threadId, { limit: forCall ? FOR_CALL : LIMIT })
    .messages.filter((m) => (m.role !== 'system' || (!forCall && (m.context || calls(m).length))) && !(forCall && m.fromAgent))
  return (forCall ? list : list.slice(0, list.findLastIndex((m) => m.role === 'assistant') + 1)).flatMap((m) => {
    const at = m.createdAt
    const [call] = calls(m)
    if (call) {
      const text = recordOf(s, call)
      return text ? [{ role: 'user' as const, text, at }] : []
    }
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
