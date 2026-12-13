// What igor says as it happens, for as long as somebody listens. It connects again by itself: with growing pauses, and at
// once when the person is back or the network is.
import { readEvents } from '@shared/sse'
import { host } from './host'

export type StreamStatus = 'connecting' | 'open' | 'reconnecting'

export interface StreamOptions {
  /** Asked on every connect, so a chat goes on after the last event it has. `away`: how long nothing was heard, in ms. */
  path: (away: number) => string | Promise<string>
  /** `name`: 'message', or 'ready', 'reset', 'ping' */
  onEvent: (data: unknown, name: string) => void
  onStatus?: (status: StreamStatus) => void
  /** connected again; what happened meanwhile wasn't heard */
  onReconnect?: () => void
  /** nobody is looking: let go, and come back when they do */
  restWhenHidden?: boolean
}

export interface Stream {
  close(): void
  /** connect anew, now */
  again(): void
}

const BACKOFF = [500, 1000, 2000, 4000, 8000, 15_000]
const REST_AFTER = 30_000

export function openStream(o: StreamOptions): Stream {
  /** the connection, from when it is being made */
  let current: AbortController | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let rest: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let opened = false
  let heard = Date.now()

  const letGo = () => {
    clearTimeout(retry)
    const c = current
    current = null
    c?.abort()
  }

  const connect = async () => {
    letGo()
    const mine = (current = new AbortController())
    const isOver = () => current !== mine
    try {
      const path = await o.path(Date.now() - heard)
      if (isOver()) return
      const res = await fetch(host.address + path, { headers: { accept: 'text/event-stream', ...host.headers() }, signal: mine.signal, credentials: 'same-origin' })
      // a sign-in page is a page, not a stream
      if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) throw new Error(`no stream (${res.status})`)
      if (isOver()) return
      failures = 0
      heard = Date.now()
      o.onStatus?.('open')
      if (opened) o.onReconnect?.()
      opened = true
      for await (const { event, data } of readEvents(res.body)) {
        if (isOver()) return
        heard = Date.now()
        o.onEvent(data, event)
      }
    } catch {
      // whatever it was, it's tried again
    }
    if (isOver()) return
    current = null
    o.onStatus?.('reconnecting')
    retry = setTimeout(connect, BACKOFF[Math.min(failures++, BACKOFF.length - 1)])
  }
  const again = () => {
    failures = 0
    void connect()
  }

  const offAwake = host.onAwake((awake) => {
    clearTimeout(rest)
    if (!awake) {
      if (o.restWhenHidden) rest = setTimeout(letGo, REST_AFTER)
    } else if (!current) again()
  })
  o.onStatus?.('connecting')
  void connect()

  return {
    again,
    close() {
      offAwake()
      clearTimeout(rest)
      letGo()
    },
  }
}
