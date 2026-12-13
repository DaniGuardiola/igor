// What igor says as it happens, for as long as somebody listens. It connects again by itself: after a pause, when nothing
// has come for too long, and at once when the person is back or the network is.
import { readEvents } from '@shared/sse'
import { host } from './host'

export type StreamStatus = 'connecting' | 'open' | 'reconnecting'

export interface StreamOptions {
  /** Asked on every connect, so a chat goes on after the last event it has. `away`: how long nothing was heard, in ms. */
  path: (away: number) => string | Promise<string>
  /** `name`: 'message', or 'ready', 'reset', 'ping' */
  onEvent: (data: unknown, name: string) => void
  onStatus?: (status: StreamStatus) => void
  /** connected, and not at the first try: what happened meanwhile wasn't heard */
  onReconnect?: () => void
  /** nobody is looking: let go, and come back when they do */
  restWhenHidden?: boolean
}

export interface Stream {
  close(): void
  /** connect anew, now */
  again(): void
}

const BACKOFF = [500, 1000, 2000]
/** igor says something every 20 seconds, if only "ping": quiet for longer than this, the connection is dead and nobody noticed */
const SILENT = 45_000
/** soon: a browser has six connections to igor on this Mac, and every chat that stays open holds one */
const REST_AFTER = 5_000
/** nobody looked for this long: whatever the connection says about itself, the device may have slept */
const ASLEEP = 30_000

export function openStream(o: StreamOptions): Stream {
  /** the connection, from when it is being made */
  let current: AbortController | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let rest: ReturnType<typeof setTimeout> | undefined
  let silence: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  /** something may have happened that wasn't heard */
  let missed = false
  let heard = Date.now()
  let hiddenAt = host.awake() ? null : Date.now()

  const letGo = () => {
    clearTimeout(retry)
    clearTimeout(silence)
    const c = current
    current = null
    c?.abort()
  }
  const listen = () => {
    clearTimeout(silence)
    silence = setTimeout(lost, SILENT)
  }
  const lost = () => {
    missed = true
    o.onStatus?.('reconnecting')
    void connect()
  }

  const connect = async () => {
    letGo()
    const mine = (current = new AbortController())
    const isOver = () => current !== mine
    listen()
    try {
      const path = await o.path(Date.now() - heard)
      if (isOver()) return
      const res = await fetch(host.address + path, { headers: { accept: 'text/event-stream', ...host.headers() }, signal: mine.signal, credentials: 'same-origin' })
      // a sign-in page is a page, not a stream
      if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) throw new Error(`no stream (${res.status})`)
      if (isOver()) return
      failures = 0
      heard = Date.now()
      listen()
      o.onStatus?.('open')
      if (missed) o.onReconnect?.()
      missed = true
      for await (const { event, data } of readEvents(res.body)) {
        if (isOver()) return
        heard = Date.now()
        listen()
        o.onEvent(data, event)
      }
    } catch {
      // whatever it was, it's tried again
    }
    if (isOver()) return
    letGo()
    missed = true
    o.onStatus?.('reconnecting')
    retry = setTimeout(connect, BACKOFF[Math.min(failures++, BACKOFF.length - 1)])
  }
  const again = () => {
    failures = 0
    o.onStatus?.('reconnecting')
    void connect()
  }

  const offAwake = host.onAwake((awake) => {
    clearTimeout(rest)
    if (!awake) {
      hiddenAt ??= Date.now()
      if (o.restWhenHidden) rest = setTimeout(letGo, REST_AFTER)
      return
    }
    // it was in front already: this is the network, back
    const isOld = hiddenAt === null || Date.now() - hiddenAt > ASLEEP
    hiddenAt = null
    if (isOld || !current) again()
  })
  o.onStatus?.('connecting')
  if (!o.restWhenHidden || host.awake()) void connect()

  return {
    again,
    close() {
      offAwake()
      clearTimeout(rest)
      letGo()
    },
  }
}
