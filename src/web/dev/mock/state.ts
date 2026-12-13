// What every part of the mock needs: its speed, its clock, telling the app that something changed, and being away.
import type { Context } from 'hono'
import { streamSSE, type SSEMessage } from 'hono/streaming'

export const PORT = Number(process.env.PORT ?? 7499)
export const SPEED = Number(process.env.MOCK_SPEED ?? 1) // >1 = slower

const now = Date.now()
export const ago = (min: number) => new Date(now - min * 60_000).toISOString()
export const ahead = (min: number) => new Date(now + min * 60_000).toISOString()
/** "2026-12-13", so many days from today */
export const day = (n: number) => new Intl.DateTimeFormat('en-CA').format(now + n * 86_400_000)

export const appListeners = new Set<(ev: unknown) => void>()
export const appEvent = (ev: unknown) => {
  for (const l of appListeners) l(ev)
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms * SPEED)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))), { once: true })
  })

export const nid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

// ── away: no streams, and 502 for everything ──
let awayUntil = 0
const streams = new Set<() => void>()
export const isAway = () => Date.now() < awayUntil
export function goAway(seconds: number) {
  awayUntil = Date.now() + seconds * 1000
  for (const drop of streams) drop()
}

/** An open stream: `listen` gets what sends on it, and says how to stop listening. A ping now and then. */
export const eventStream = (c: Context, listen: (send: (m: SSEMessage) => void) => () => void) =>
  streamSSE(c, async (stream) => {
    const queue: SSEMessage[] = []
    let wake = () => {}
    let open = true
    const off = listen((m) => {
      queue.push(m)
      wake()
    })
    const drop = () => {
      open = false
      wake()
    }
    streams.add(drop)
    stream.onAbort(drop)
    while (open) {
      while (queue.length) await stream.writeSSE(queue.shift()!)
      const quiet = await new Promise<boolean>((r) => {
        const t = setTimeout(() => r(true), 20_000)
        wake = () => (clearTimeout(t), r(false))
        if (queue.length || !open) wake()
      })
      if (quiet) await stream.writeSSE({ event: 'ping', data: '{}' })
    }
    streams.delete(drop)
    off()
  })
