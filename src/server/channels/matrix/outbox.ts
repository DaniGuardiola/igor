// Ordered outgoing queue for one channel. Items wait while the channel is disconnected and are retried
// with backoff; each item has a stable Matrix transaction id, so a retry never posts twice.
// Bounded: at most `maxItems` waiting (oldest dropped) and each item gives up after `maxAgeMs` (or its own).

export interface OutboxItem {
  /** for logs */
  label: string
  send(): Promise<void>
  /** when it was first queued, if before this process */
  at?: number
  /** gives up after this long instead of the outbox's default */
  maxAgeMs?: number
  /** it left the queue for good: sent or dropped (not on stop) */
  done?(): void
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

export function createOutbox(o: {
  ready(): boolean
  /** an error that will never succeed on retry (drop at once) */
  isPermanent?(err: unknown): boolean
  onDrop(item: OutboxItem, why: string): void
  maxItems?: number
  maxAgeMs?: number
  now?: () => number
  /** test hook */
  backoff?: (attempt: number) => number
}) {
  const maxItems = o.maxItems ?? 200
  const maxAge = o.maxAgeMs ?? 30 * 60_000
  const now = o.now ?? Date.now
  const backoff = o.backoff ?? ((n: number) => Math.min(60_000, 2_000 * 2 ** Math.min(n, 5)))
  const queue: { item: OutboxItem; at: number }[] = []
  const stop = new AbortController()
  let working: Promise<void> | null = null

  function kick() {
    if (working || stop.signal.aborted || !queue.length) return
    working = work()
      .catch(() => {})
      .finally(() => {
        working = null
        kick()
      })
  }

  async function work() {
    while (queue.length && !stop.signal.aborted) {
      const entry = queue[0]
      let attempt = 0
      let left = false
      while (!stop.signal.aborted) {
        if (now() - entry.at > (entry.item.maxAgeMs ?? maxAge)) {
          o.onDrop(entry.item, 'gave up after waiting too long')
          left = true
          break
        }
        if (!o.ready()) {
          await sleep(1_000, stop.signal)
          continue
        }
        try {
          await entry.item.send()
          left = true
          break
        } catch (err) {
          if (o.isPermanent?.(err)) {
            o.onDrop(entry.item, (err as Error)?.message ?? String(err))
            left = true
            break
          }
          await sleep(backoff(attempt++), stop.signal)
        }
      }
      if (queue[0] === entry) queue.shift()
      if (left) entry.item.done?.()
    }
  }

  return {
    push(item: OutboxItem) {
      if (stop.signal.aborted) return
      queue.push({ item, at: item.at ?? now() })
      while (queue.length > maxItems) {
        // never drop the head while it is being sent
        const dropped = queue.splice(1, 1)[0]
        if (!dropped) break
        o.onDrop(dropped.item, 'outbox full')
        dropped.item.done?.()
      }
      kick()
    },
    size: () => queue.length,
    /** wait (bounded) for the queue to drain */
    async drain(timeoutMs: number) {
      const deadline = now() + timeoutMs
      while (queue.length && now() < deadline && !stop.signal.aborted) await sleep(100)
    },
    async stop() {
      stop.abort()
      await working
    },
  }
}
