// Typing indicator sender: keeps the newest requested state when a
// request is still in flight, refreshes after 15 s, backs off on failures (server hint or 5 s → 60 s).
export function typingSender(send: (typing: boolean) => Promise<unknown>, now = Date.now) {
  let desired = false
  let sent = false
  let sentAt = 0
  let pending: Promise<void> | undefined
  let retryAt = 0
  let failures = 0
  return (typing: boolean): Promise<void> => {
    desired = typing
    if (pending) return pending
    if (now() < retryAt) return Promise.resolve()
    pending = (async () => {
      while (desired !== sent || (desired && now() - sentAt >= 15_000)) {
        const value = desired
        try {
          await send(value)
          failures = 0
          retryAt = 0
        } catch (error) {
          failures++
          let serverDelay = 0
          try {
            serverDelay = (error as { getRetryAfterMs?: () => number | null })?.getRetryAfterMs?.() || 0
          } catch {
            /* invalid retry hints fall back to local backoff */
          }
          retryAt = now() + Math.max(Number.isFinite(serverDelay) ? serverDelay : 0, Math.min(60_000, 5_000 * 2 ** Math.min(failures - 1, 4)))
          throw error
        }
        sent = value
        sentAt = now()
      }
    })().finally(() => {
      pending = undefined
    })
    return pending
  }
}
