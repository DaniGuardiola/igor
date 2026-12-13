import { useMemo, useRef, useSyncExternalStore } from 'react'
import { chatFor, type ChatOptions } from './chat'
import { useTasks } from './queries'
import { buildTimeline, kept, type TimelineItem } from './timeline'

/** An open chat: its messages, what goes on in it, and what can be done there. It follows igor while it's mounted. */
export function useThread(threadId: string, { agentId, isMain }: ChatOptions = {}) {
  const chat = useMemo(() => chatFor(threadId, { agentId, isMain }), [threadId, agentId, isMain])
  const view = useSyncExternalStore(chat.watch, chat.look)
  const { send, retry, discard, interrupt, resolveApproval, loadOlder, loadNewer, latest, goTo, markRead, reload, place } = chat
  return { ...view, id: threadId, send, retry, discard, interrupt, resolveApproval, loadOlder, loadNewer, latest, goTo, markRead, reload, place }
}

export type ThreadController = ReturnType<typeof useThread>

/** What the chat shows, in order. */
export function useTimeline({ id, state, pending }: ThreadController, agentId: string) {
  const tasks = useTasks(agentId).data
  const before = useRef<TimelineItem[]>([])
  return useMemo(() => (before.current = kept(before.current, buildTimeline(state, { pending, tasks, threadId: id }))), [state, pending, tasks, id])
}
