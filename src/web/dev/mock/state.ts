// What every part of the mock needs: its speed, its clock, and telling the app that something changed.
export const PORT = Number(process.env.PORT ?? 7499)
export const SPEED = Number(process.env.MOCK_SPEED ?? 1) // >1 = slower

const now = Date.now()
export const ago = (min: number) => new Date(now - min * 60_000).toISOString()
export const ahead = (min: number) => new Date(now + min * 60_000).toISOString()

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
