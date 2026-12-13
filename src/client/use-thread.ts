import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { chatFor, sendUnsent, type ChatOptions } from './chat'
import { useAgents, useShowsWork, useTasks } from './queries'
import { buildTimeline, kept, type TimelineItem } from './timeline'

/** An open chat: its messages, what goes on in it, and what can be done there. It follows igor while it's mounted. */
export function useThread(threadId: string, { agentId, isMain }: ChatOptions = {}) {
  const chat = useMemo(() => chatFor(threadId, { agentId, isMain }), [threadId, agentId, isMain])
  const view = useSyncExternalStore(chat.watch, chat.look)
  const { send, react, retry, discard, interrupt, resolveApproval, loadOlder, loadNewer, latest, goTo, markRead, reload, place } = chat
  return { ...view, id: threadId, send, react, retry, discard, interrupt, resolveApproval, loadOlder, loadNewer, latest, goTo, markRead, reload, place }
}

export type ThreadController = ReturnType<typeof useThread>

/** What a main chat shows, in order. */
export function useTimeline({ id, state, pending, loadOlder }: ThreadController, agentId: string) {
  const tasks = useTasks(agentId).data
  const { showsWork } = useShowsWork()
  const before = useRef<TimelineItem[]>([])
  const items = useMemo(() => (before.current = kept(before.current, buildTimeline(state, { pending, tasks, threadId: id, showsWork }))), [state, pending, tasks, id, showsWork])
  // a page can have little that's shown, and then nobody scrolls to the one before it
  const isShort = state.loaded && items.length < SCREEN
  useEffect(() => {
    if (isShort) void loadOlder()
  }, [isShort, state.messages, loadOlder])
  return items
}
const SCREEN = 12

/** What couldn't be sent the last time igor's app was open goes now, also in chats that nobody opens. */
export function useUnsent() {
  const agents = useAgents().data
  useEffect(() => {
    if (agents) sendUnsent(agents)
  }, [agents])
}
