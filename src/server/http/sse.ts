// Server-sent events with one owner for every timer and listener: whatever ends the stream (client
// gone, request aborted, write failure, server close) runs the same cleanup exactly once.

const PING_MS = 20_000
/** queued chunks a slow client may fall behind by before we drop it (it reconnects with Last-Event-ID) */
const MAX_BACKLOG = 5_000

export interface SseSink {
  /** write raw SSE text (one or more complete frames) */
  write(frame: string): void
  /** end the stream */
  close(): void
}

/** active streams, for diagnostics and tests */
let open = 0
export const openStreams = () => open

/** Format one SSE frame. */
export function frame(data: unknown, opts: { event?: string; id?: number | string } = {}): string {
  let out = ''
  if (opts.id !== undefined) out += `id: ${opts.id}\n`
  if (opts.event) out += `event: ${opts.event}\n`
  const text = typeof data === 'string' ? data : JSON.stringify(data)
  for (const line of text.split('\n')) out += `data: ${line}\n`
  return out + '\n'
}

/**
 * Build an SSE Response. `start` subscribes and returns its own cleanup (unsubscribe).
 * The cleanup runs once, whichever way the stream ends.
 */
export function sseResponse(signal: AbortSignal, start: (sink: SseSink) => () => void, pingMs = PING_MS): Response {
  const enc = new TextEncoder()
  let finish: () => void = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      let unsubscribe: (() => void) | null = null
      open++
      const ping = setInterval(() => sink.write(frame({}, { event: 'ping' })), pingMs)
      const onAbort = () => finish()
      finish = () => {
        if (closed) return
        closed = true
        open--
        clearInterval(ping)
        signal.removeEventListener('abort', onAbort)
        try {
          unsubscribe?.()
        } catch {}
        unsubscribe = null
        try {
          controller.close()
        } catch {}
      }
      const sink: SseSink = {
        write(f) {
          if (closed) return
          if ((controller.desiredSize ?? 0) < -MAX_BACKLOG) return finish()
          try {
            controller.enqueue(enc.encode(f))
          } catch {
            finish()
          }
        },
        close: () => finish(),
      }
      if (signal.aborted) return finish()
      signal.addEventListener('abort', onAbort, { once: true })
      sink.write('retry: 3000\n\n')
      try {
        const off = start(sink)
        if (closed) off()
        else unsubscribe = off
      } catch (e) {
        sink.write(frame({ error: e instanceof Error ? e.message : String(e) }, { event: 'error' }))
        finish()
      }
    },
    cancel() {
      finish()
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  })
}
