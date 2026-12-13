import { useMemo, useSyncExternalStore } from 'react'
import { chatFor, type ChatOptions } from './chat'

/** An open chat: its messages, what goes on in it, and what can be done there. It follows igor while it's mounted. */
export function useThread(threadId: string, { agentId, isMain }: ChatOptions = {}) {
  const chat = useMemo(() => chatFor(threadId, { agentId, isMain }), [threadId, agentId, isMain])
  const view = useSyncExternalStore(chat.watch, chat.look)
  const { send, retry, discard, interrupt, resolveApproval, loadOlder, reload } = chat
  return { ...view, send, retry, discard, interrupt, resolveApproval, loadOlder, reload }
}

export type ThreadController = ReturnType<typeof useThread>
