// Owns one open thread: loads its latest page, follows its event stream, folds events, and sends.
// Mount it keyed by threadId; everything it opens is closed on unmount.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { UploadedFile } from '@shared/api'
import type { Message, ThreadEvent } from '@shared/types'
import { api, humanError } from './api'
import { openStream, type StreamStatus } from './sse'
import { emptyThread, threadReducer } from '@shared/thread-reducer'

const PAGE = 40

export interface PendingMessage {
  tempId: string
  text: string
  files: UploadedFile[]
  status: 'sending' | 'failed' | 'sent'
  error?: string
  /** the stored message once the server accepted it */
  message?: Message
  createdAt: string
}

export function useThread(threadId: string, opts: { agentId?: string; isMain?: boolean } = {}) {
  const [state, dispatch] = useReducer(threadReducer, emptyThread)
  const [pending, setPending] = useState<PendingMessage[]>([])
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const maxSeq = useRef(0)
  const stateRef = useRef(state)
  stateRef.current = state
  const agentId = opts.agentId
  const isMain = opts.isMain ?? false

  // Load the latest page, then follow the stream from its lastSeq.
  useEffect(() => {
    const ctrl = new AbortController()
    let closeStream: (() => void) | null = null
    let queue: ThreadEvent[] = []
    let frame: number | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const flush = () => {
      frame = null
      timer = null
      if (queue.length === 0) return
      const events = queue
      queue = []
      dispatch({ type: 'events', events })
    }
    const schedule = () => {
      if (frame !== null || timer !== null) return
      // rAF batches token deltas per frame; background tabs get a timer instead (rAF doesn't fire there)
      if (document.visibilityState === 'visible') frame = requestAnimationFrame(flush)
      else timer = setTimeout(flush, 100)
    }

    setLoadError(null)
    api
      .messages(threadId, { limit: PAGE }, )
      .then((page) => {
        if (ctrl.signal.aborted) return
        maxSeq.current = page.lastSeq
        dispatch({ type: 'reset', page })
        closeStream = openStream({
          url: () => api.streamUrl(threadId, maxSeq.current),
          onStatus: setStreamStatus,
          onMessage: (data) => {
            let ev: ThreadEvent
            try {
              ev = JSON.parse(data) as ThreadEvent
            } catch {
              return
            }
            if (typeof ev?.seq !== 'number') return
            if (ev.seq > maxSeq.current) maxSeq.current = ev.seq
            queue.push(ev)
            schedule()
          },
        })
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setLoadError(humanError(e))
      })

    // Pending approvals and an active takeover for this thread (they may predate the page).
    if (agentId) {
      api
        .approvals(agentId)
        .then((list) => {
          if (ctrl.signal.aborted) return
          for (const a of list) if (a.threadId === threadId) dispatch({ type: 'upsertApproval', approval: a })
        })
        .catch(() => {})
    }
    api
      .computer()
      .then((c) => {
        const t = c.takeover
        if (ctrl.signal.aborted || !t) return
        // the main thread also shows the open takeovers its agent's task threads asked for
        if (t.threadId === threadId) dispatch({ type: 'upsertTakeover', takeover: t })
        else if (isMain && agentId && t.agentId === agentId && (t.status === 'requested' || t.status === 'active'))
          dispatch({ type: 'upsertTakeover', takeover: { ...t, threadId } })
      })
      .catch(() => {})

    return () => {
      ctrl.abort()
      closeStream?.()
      if (frame !== null) cancelAnimationFrame(frame)
      if (timer !== null) clearTimeout(timer)
      queue = []
    }
  }, [threadId, agentId, isMain, reloadKey])

  const loadOlder = useCallback(async () => {
    const s = stateRef.current
    if (loadingOlder || !s.hasMore || s.messages.length === 0) return
    setLoadingOlder(true)
    try {
      const page = await api.messages(threadId, { before: s.messages[0].createdAt, limit: PAGE })
      dispatch({ type: 'prepend', messages: page.messages, hasMore: page.hasMore })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setLoadingOlder(false)
    }
  }, [threadId, loadingOlder])

  // Ids the fold already shows, so confirmed pending messages can step aside.
  const knownIds = useMemo(() => {
    const ids = new Set(state.messages.map((m) => m.id))
    for (const i of state.live?.interjections ?? []) ids.add(i.message.id)
    return ids
  }, [state.messages, state.live?.interjections])

  const visiblePending = useMemo(
    () => pending.filter((p) => !(p.message && knownIds.has(p.message.id))),
    [pending, knownIds],
  )

  // Drop pending entries once the stream delivered them.
  useEffect(() => {
    if (pending.some((p) => p.message && knownIds.has(p.message.id))) {
      setPending((list) => list.filter((p) => !(p.message && knownIds.has(p.message.id))))
    }
  }, [knownIds, pending])

  // If the stream is slow or down, show the accepted message anyway after a moment.
  useEffect(() => {
    const sent = pending.filter((p) => p.status === 'sent' && p.message)
    if (sent.length === 0) return
    const t = setTimeout(() => {
      for (const p of sent) dispatch({ type: 'upsertMessage', message: p.message! })
    }, 6000)
    return () => clearTimeout(t)
  }, [pending])

  const sendPending = useCallback(
    async (p: PendingMessage) => {
      setPending((list) => list.map((x) => (x.tempId === p.tempId ? { ...x, status: 'sending', error: undefined } : x)))
      try {
        const message = await api.postMessage(threadId, { text: p.text, fileIds: p.files.map((f) => f.id) })
        const live = stateRef.current.live
        // While a turn is live, wait for the stream so the message lands where the agent took it.
        if (!live || live.status !== 'running') dispatch({ type: 'upsertMessage', message })
        setPending((list) => list.map((x) => (x.tempId === p.tempId ? { ...x, status: 'sent', message } : x)))
      } catch (e) {
        setPending((list) =>
          list.map((x) => (x.tempId === p.tempId ? { ...x, status: 'failed', error: humanError(e) } : x)),
        )
      }
    },
    [threadId],
  )

  const send = useCallback(
    (text: string, files: UploadedFile[] = []) => {
      const p: PendingMessage = {
        tempId: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        files,
        status: 'sending',
        createdAt: new Date().toISOString(),
      }
      setPending((list) => [...list, p])
      void sendPending(p)
    },
    [sendPending],
  )

  const retry = useCallback((tempId: string) => {
    const p = pending.find((x) => x.tempId === tempId)
    if (p) void sendPending(p)
  }, [pending, sendPending])

  const discard = useCallback((tempId: string) => {
    setPending((list) => list.filter((x) => x.tempId !== tempId))
  }, [])

  const interrupt = useCallback(async () => {
    try {
      await api.interrupt(threadId)
    } catch (e) {
      toast.error(humanError(e))
    }
  }, [threadId])

  const resolveApproval = useCallback(async (id: string, approved: boolean) => {
    try {
      const approval = await api.resolveApproval(id, approved)
      dispatch({ type: 'upsertApproval', approval })
    } catch (e) {
      toast.error(humanError(e))
    }
  }, [])

  return {
    state,
    pending: visiblePending,
    streamStatus,
    loadError,
    loadingOlder,
    loadOlder,
    send,
    retry,
    discard,
    interrupt,
    resolveApproval,
    reload: () => setReloadKey((k) => k + 1),
  }
}

export type ThreadController = ReturnType<typeof useThread>
