// What an app tells its person while they aren't looking at igor: an assistant waits for their OK, or wrote to them
// by itself (a reminder, something it was watching for, a hand needed on the computer). The same that goes to Matrix.
import type { News } from '@shared/types'
import type { Services } from '../services'

/** an app asks every few seconds: what is older, it has seen */
const KEEP = 20
const LENGTH = 300

const shorten = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > LENGTH ? `${line.slice(0, LENGTH - 1)}…` : line
}

/** Returns the news there are, oldest first. */
export function collectNews(s: Services): () => News[] {
  const messages: (Omit<News, 'path' | 'from'> & { agentId: string })[] = []
  s.conversation.onOutbound(({ agentId, message, kind }) => {
    if (kind !== 'push') return
    const text = message.parts.map((p) => (p.type === 'text' ? p.text : p.type === 'file' ? p.name : p.type === 'action' ? p.title : '')).join(' ')
    messages.push({ id: message.id, kind: 'message', agentId, text: shorten(text), at: message.createdAt })
    messages.splice(0, messages.length - KEEP)
  })
  return () => {
    const approvals = s.approvals.pending().map((a) => ({ id: a.id, kind: 'approval' as const, agentId: a.agentId, text: shorten(a.title), at: a.createdAt }))
    return [...messages, ...approvals]
      .sort((a, b) => a.at.localeCompare(b.at))
      .flatMap(({ agentId, ...n }) => {
        const agent = s.agents.get(agentId)
        return agent ? [{ ...n, from: agent.name, path: `/a/${agent.slug}` }] : []
      })
  }
}
