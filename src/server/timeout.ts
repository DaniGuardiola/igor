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
