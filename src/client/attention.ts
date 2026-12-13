// What each assistant is doing, and which of them want something from the person.
import { useQueries } from '@tanstack/react-query'
import type { Agent, Takeover, Thread } from '@shared/types'
import { approvalsQuery, threadQuery, useAgents, useComputer, useShowsWork } from './queries'

export interface AssistantNow {
  agent: Agent
  /** undefined until it's loaded */
  thread: Thread | undefined
  status: 'approval' | 'hands' | 'working' | 'idle'
  /** what it needs the OK or the hands for */
  asks: string | null
  /** messages the owner hasn't seen */
  unread: number
}

/** it needs an answer or a hand, or it wrote */
export const wantsYou = (a: AssistantNow) => a.status === 'approval' || a.status === 'hands' || a.unread > 0

/** the one takeover that's open, if any */
export function useOpenTakeover(): Takeover | null {
  const takeover = useComputer().data?.takeover
  return takeover?.status === 'requested' || takeover?.status === 'active' ? takeover : null
}

/** All of them, in the owner's order. `open`: the slug of the chat that's being looked at, where nothing is unread. */
export function useAssistants(open: string | null = null): AssistantNow[] {
  const agents = useAgents().data ?? []
  const threads = useQueries({ queries: agents.map((a) => threadQuery(a.mainThreadId)) })
  const approvals = useQueries({ queries: agents.map((a) => approvalsQuery(a.id)) })
  const takeover = useOpenTakeover()
  const { showsWork } = useShowsWork()
  return agents.map((agent, i) => {
    const thread = threads[i].data
    // before anything was said it's their hello, which isn't work
    const isWorking = thread?.status === 'running' && !!thread.last && (showsWork || !thread.quiet)
    const approval = approvals[i].data?.find((a) => a.status === 'pending')
    const hands = takeover?.agentId === agent.id ? takeover : null
    const status = approval ? 'approval' : hands ? 'hands' : isWorking ? 'working' : 'idle'
    return { agent, thread, status, asks: approval?.title ?? hands?.reason ?? null, unread: agent.slug === open ? 0 : (thread?.unread ?? 0) }
  })
}
