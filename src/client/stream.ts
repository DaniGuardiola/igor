// A resilient EventSource: reconnects with backoff, recomputes its URL on every (re)connect so a thread
// stream resumes after the last seq it saw, and reconnects at once when the tab comes back or the
// network returns. One owner, one close().

export type StreamStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface StreamOptions {
  /** Called on every connect, so `after=` can be the latest seq */
  url: () => string
  onMessage: (data: string, lastEventId: string) => void
  onStatus?: (status: StreamStatus) => void
  /** Called after a successful reconnect (not the first open) */
  onReconnect?: () => void
}

const BACKOFF = [500, 1000, 2000, 4000, 8000, 15000]

export function openStream(opts: StreamOptions): () => void {
  let es: EventSource | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let attempt = 0
  let closed = false
  let everOpened = false

  const setStatus = (s: StreamStatus) => opts.onStatus?.(s)

  const connect = () => {
    if (closed) return
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    es?.close()
    setStatus(everOpened ? 'reconnecting' : 'connecting')
    const source = new EventSource(opts.url())
    es = source
    source.onopen = () => {
      if (es !== source) return
      attempt = 0
      setStatus('open')
      if (everOpened) opts.onReconnect?.()
      everOpened = true
    }
    source.onmessage = (ev) => {
      if (es !== source) return
      opts.onMessage(ev.data, ev.lastEventId)
    }
    source.onerror = () => {
      if (es !== source) return
      // Close and reconnect ourselves so the URL (after=<seq>) is recomputed.
      source.close()
      es = null
      scheduleReconnect()
    }
  }

  const scheduleReconnect = () => {
    if (closed || timer) return
    setStatus('reconnecting')
    const delay = BACKOFF[Math.min(attempt, BACKOFF.length - 1)]
    attempt++
    timer = setTimeout(() => {
      timer = null
      connect()
    }, delay)
  }

  const wake = () => {
    if (closed) return
    if (document.visibilityState !== 'visible') return
    if (!es || es.readyState === EventSource.CLOSED) {
      attempt = 0
      connect()
    }
  }

  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
  connect()

  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    timer = null
    es?.close()
    es = null
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('online', wake)
    setStatus('closed')
  }
}
