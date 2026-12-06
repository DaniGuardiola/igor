// Inbound messages are read from room history (/messages), not from the live sync stream: the SDK's
// timeline events only *trigger* a poll. A checkpoint (room history cursor) is saved only after every
// event before it was durably admitted, so a crash or restart never loses or replays messages.
// Checkpoint file format (keep it stable):
// messages-checkpoint.json = {"room": "<roomId>", "cursor": "<token>"}.
import { open, readFile, rename } from 'node:fs/promises'

type Event = { event_id?: string }
export type Page<T> = { start?: string; end?: string; chunk: T[] }

export interface Checkpoint {
  /** saved cursor for this room, or null (none / other room) */
  load(): Promise<string | null>
  save(cursor: string): Promise<void>
}

export function fileCheckpoint(path: string, room: string): Checkpoint & { sameRoom(): Promise<boolean> } {
  const read = async (): Promise<{ room: string; cursor: string } | null> => {
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const saved = JSON.parse(raw)
    if (typeof saved.room !== 'string' || typeof saved.cursor !== 'string' || !saved.cursor) throw new Error('Invalid Matrix message checkpoint')
    return saved
  }
  return {
    async load() {
      const saved = await read()
      return saved && saved.room === room ? saved.cursor : null
    },
    async sameRoom() {
      const saved = await read()
      return !saved || saved.room === room
    },
    async save(cursor) {
      await atomicWrite(path, JSON.stringify({ room, cursor }) + '\n')
    },
  }
}

export async function atomicWrite(path: string, data: string | Buffer, mode = 0o600) {
  const tmp = `${path}.${process.pid}.tmp`
  const f = await open(tmp, 'w', mode)
  try {
    await f.writeFile(data)
    await f.sync()
  } finally {
    await f.close()
  }
  await rename(tmp, path)
}

export function messageRecovery<T extends Event>(o: {
  checkpoint: Checkpoint
  /** true if this room has events we already admitted (then a first run recovers back to them) */
  hasSeenAny(): boolean | Promise<boolean>
  page(from: string | null, direction: 'b' | 'f'): Promise<Page<T>>
  seen(event: T): boolean | Promise<boolean>
  receive(event: T): Promise<void>
}) {
  let cursor: string | null | undefined // undefined = not loaded yet
  let stopped = false
  let running: Promise<void> | undefined
  let requested = false

  const save = async (next: string) => {
    if (stopped) return
    await o.checkpoint.save(next)
    cursor = next
  }
  const receive = async (events: T[]) => {
    for (const event of events) {
      if (stopped) return
      try {
        await o.receive(event)
      } catch (error) {
        throw new Error(`Matrix admission failed for ${event.event_id || 'unknown event'}: ${(error as Error).message}`, { cause: error })
      }
    }
  }

  async function catchUp() {
    if (cursor === undefined) cursor = await o.checkpoint.load()
    if (!cursor) {
      // First connection starts at the current room head. With existing receipts, recover back to the
      // latest seen event instead of discarding the offline gap.
      const hasReceipts = await o.hasSeenAny()
      let page = await o.page(null, 'b')
      const head = page.start
      if (!head) throw new Error('Matrix history returned no checkpoint')
      if (hasReceipts) {
        const pending: T[] = []
        const visited = new Set<string>()
        while (!stopped) {
          let found = false
          for (const event of page.chunk) {
            if (await o.seen(event)) {
              found = true
              break
            }
            pending.push(event)
          }
          if (found || !page.end || !page.chunk.length || page.end === page.start) break
          if (visited.has(page.end)) throw new Error('Matrix history pagination repeated a cursor')
          visited.add(page.end)
          if (pending.length > 1000) break // bounded: never replay a whole history
          page = await o.page(page.end, 'b')
        }
        await receive(pending.reverse())
      }
      await save(head)
    }
    const visited = new Set<string>()
    while (!stopped && cursor) {
      const page = await o.page(cursor, 'f')
      await receive(page.chunk)
      if (!page.end) {
        if (page.chunk.length) throw new Error('Matrix history returned events without a cursor')
        return
      }
      if (page.end === cursor) {
        if (page.chunk.length) throw new Error('Matrix history cursor did not advance')
        return
      }
      if (visited.has(page.end)) throw new Error('Matrix history pagination repeated a cursor')
      visited.add(page.end)
      await save(page.end)
      if (!page.chunk.length) return
    }
  }

  return {
    /** Catch up now. Single-flight: concurrent calls share the run (and trigger one more pass). */
    poll(): Promise<void> {
      if (stopped) return Promise.resolve()
      requested = true
      return (running ??= (async () => {
        do {
          requested = false
          await catchUp()
        } while (requested && !stopped)
      })().finally(() => {
        running = undefined
      }))
    },
    async stop() {
      stopped = true
      await running?.catch(() => {})
    },
  }
}
