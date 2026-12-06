/**
 * A tiny unbounded async queue: push() from one side, `for await` from the other.
 * end() finishes iteration after buffered items; fail(err) rejects the pending/next read.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = []
  private waiting: { resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void } | null = null
  private ended = false
  private error: unknown = null

  get isEnded() {
    return this.ended
  }

  push(item: T) {
    if (this.ended) return
    if (this.waiting) {
      const w = this.waiting
      this.waiting = null
      w.resolve({ value: item, done: false })
    } else this.items.push(item)
  }

  end() {
    if (this.ended) return
    this.ended = true
    if (this.waiting && this.items.length === 0) {
      const w = this.waiting
      this.waiting = null
      if (this.error) w.reject(this.error)
      else w.resolve({ value: undefined as never, done: true })
    }
  }

  fail(err: unknown) {
    if (this.ended) return
    this.error = err ?? new Error('queue failed')
    this.end()
  }

  next(): Promise<IteratorResult<T>> {
    if (this.items.length) return Promise.resolve({ value: this.items.shift()!, done: false })
    if (this.ended) return this.error ? Promise.reject(this.error) : Promise.resolve({ value: undefined as never, done: true })
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject }
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => this.next(),
      return: async () => {
        this.end()
        this.items = []
        return { value: undefined as never, done: true }
      },
    }
  }
}
