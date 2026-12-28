import type { Message } from '@shared/types'
import type { ThreadsService } from '../services'
import { oneSaid } from '../threads/quoted'

const LIMIT = 30
/** a conversation that got too long starts over with this: one long message must not fill it again */
const MAX_CHARS = 4000
/** of a call, its end */
const CALL = 60

type Threads = Pick<ThreadsService, 'messages'>

const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' ')

/** What was said in a call, as the chat it was in remembers it. */
function said(threads: Threads, callThreadId: string): string {
  const lines = threads.messages(callThreadId, { limit: CALL }).messages.flatMap((m) => (m.role !== 'system' && textOf(m) ? [`${m.role === 'user' ? 'Them' : 'You'}: ${oneSaid(textOf(m))}`] : []))
  const text = lines.join('\n')
  return `[a voice call with them; what was said]\n${text.length > MAX_CHARS ? `…${text.slice(-MAX_CHARS)}` : text}\n[end of the call]`
}

/**
 * The end of a thread's conversation, for a brain that starts over in it: without the message the turn is about.
 * `forCall`: all that the two of them wrote, for a call that begins.
 */
export function recentMessages(threads: Threads, threadId: string, { forCall = false } = {}): { role: 'user' | 'assistant'; text: string; at: string; isCall?: true }[] {
  const calls = (m: Message) => m.parts.flatMap((p) => (p.type === 'call' ? [p.threadId] : []))
  // what igor said to the owner isn't part of it; what only the assistant reads (a helper's report) is
  const list = threads.messages(threadId, { limit: LIMIT }).messages.filter((m) => (m.role !== 'system' || (m.context && !forCall) || calls(m).length) && !(forCall && m.fromAgent))
  return (forCall ? list : list.slice(0, list.findLastIndex((m) => m.role === 'assistant') + 1)).flatMap((m) => {
    const at = m.createdAt
    const [call] = calls(m)
    if (call) return [{ role: 'user' as const, text: said(threads, call), at, isCall: true as const }]
    const parts: string[] = []
    m.parts.forEach((p, i) => {
      const x =
        p.type === 'reply'
          ? `[answers: "${p.text}"]`
          : p.type === 'reaction'
            ? `[${m.role === 'assistant' ? 'they' : 'you'} reacted ${p.emoji}]`
            : p.type === 'text' && !(forCall && p.private)
              ? p.text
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
