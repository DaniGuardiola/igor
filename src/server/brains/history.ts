import type { ThreadsService } from '../services'

const LIMIT = 30
/** a conversation that got too long starts over with this: one long message must not fill it again */
const MAX_CHARS = 4000

/** The end of a thread's conversation, for a brain that starts over in it: without the message the turn is about. */
export function recentMessages(threads: Pick<ThreadsService, 'messages'>, threadId: string): { role: 'user' | 'assistant'; text: string }[] {
  // what igor said to the owner isn't part of it; what only the assistant reads (a helper's report) is
  const list = threads.messages(threadId, { limit: LIMIT }).messages.filter((m) => m.role !== 'system' || m.context)
  return list.slice(0, list.findLastIndex((m) => m.role === 'assistant') + 1).flatMap((m) => {
    const said: string[] = []
    m.parts.forEach((p, i) => {
      const x = p.type === 'reply' ? `[answers: "${p.text}"]` : p.type === 'reaction' ? `[${m.role === 'assistant' ? 'they' : 'you'} reacted ${p.emoji}]` : p.type === 'text' ? p.text : ''
      if (!x) return
      // an assistant's paragraphs are parts of their own
      if (p.type === 'text' && m.parts[i - 1]?.type === 'text' && said.length) said[said.length - 1] += `\n\n${x}`
      else said.push(x)
    })
    const text = [m.context, ...said].filter(Boolean).join('\n').trim()
    if (!text) return []
    return [{ role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const), text: text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text }]
  })
}
