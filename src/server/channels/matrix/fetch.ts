// Every Matrix request gets a deadline
// that stays attached through body reads (native fetch has none by default).
const REQUEST_TIMEOUT_MS = 30_000
// Match matrix-js-sdk's /sync allowance: server polling time plus 80 seconds.
const SYNC_BUFFER_MS = 80_000

export function matrixRequestTimeout(input: RequestInfo | URL, timeoutMs = REQUEST_TIMEOUT_MS) {
  const url = new URL(input instanceof Request ? input.url : input)
  if (!url.pathname.endsWith('/sync')) return timeoutMs
  const pollTimeout = Number(url.searchParams.get('timeout') || 0)
  return Math.max(timeoutMs, (Number.isFinite(pollTimeout) && pollTimeout >= 0 ? pollTimeout : 0) + SYNC_BUFFER_MS)
}

export function matrixFetch(input: RequestInfo | URL, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS) {
  const deadline = AbortSignal.timeout(matrixRequestTimeout(input, timeoutMs))
  const requestedSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  const signal = requestedSignal ? AbortSignal.any([requestedSignal, deadline]) : deadline
  signal.throwIfAborted()
  return fetch(input, { ...init, redirect: 'error', signal })
}
