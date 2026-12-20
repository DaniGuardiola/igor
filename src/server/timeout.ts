export class TimeoutError extends Error {}

/** What `p` comes to, or a TimeoutError after `ms` ("Checking the brain took too long."). `onLate` gets a value that comes after that. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string, onLate?: (v: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new TimeoutError(`${what} took too long.`))
      if (onLate) p.then(onLate, () => {})
    }, ms)
    p.then(resolve, reject).finally(() => clearTimeout(t))
  })
}

/** Calls `fn` once the computer has been awake for `ms`: a gap well past a tick means it slept, and sleep doesn't count. Returns what cancels it. */
export function awakeTimeout(fn: () => void, ms: number): () => void {
  const tick = Math.min(60_000, ms / 4)
  let awake = 0
  let last = Date.now()
  const t = setInterval(() => {
    awake += Math.max(0, Math.min(Date.now() - last, 2 * tick))
    last = Date.now()
    if (awake < ms) return
    clearInterval(t)
    fn()
  }, tick)
  t.unref()
  return () => clearInterval(t)
}
