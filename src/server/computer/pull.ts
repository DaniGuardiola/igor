// Downloading the computer's image through the Docker Engine API instead of `docker pull`: without a
// terminal the CLI prints no sizes, and the first download (~2.4 GB) needs a real progress bar. The
// failure messages are the daemon's, so image.ts classifies them like the CLI's.
import http from 'node:http'
import type { RunResult } from './docker'

export interface PullProgress {
  doneBytes: number
  /** the whole download, null when the registry didn't say */
  totalBytes: number | null
  /** everything is downloaded; the layers are being unpacked */
  unpacking: boolean
}

interface PullEvent {
  id?: string
  status?: string
  progressDetail?: { current?: number; total?: number }
  error?: string
  message?: string
}

/** Adds up the per-layer events of one pull. `sizes`: the layers of the manifest (short digest → bytes). */
export class PullTracker {
  private layers = new Map<string, { done: number; total: number; complete: boolean }>()
  private sizes = new Map<string, number>()

  setSizes(sizes: Map<string, number>) {
    this.sizes = sizes
  }

  feed(e: PullEvent) {
    if (!e.id || !e.status || !/^[0-9a-f]{12}$/.test(e.id)) return
    // the manifest and config blobs are reported too: they don't count as layers
    if (this.sizes.size && !this.sizes.has(e.id)) return
    const l = this.layers.get(e.id) ?? { done: 0, total: 0, complete: false }
    if (e.status === 'Downloading') {
      l.done = Math.max(l.done, e.progressDetail?.current ?? 0)
      l.total = e.progressDetail?.total ?? l.total
    } else if (/^(Download complete|Pull complete|Already exists|Extracting|Verifying Checksum)/.test(e.status)) {
      l.complete = true
    }
    this.layers.set(e.id, l)
  }

  progress(): PullProgress {
    let doneBytes = 0
    let complete = this.layers.size > 0
    for (const [id, l] of this.layers) {
      const size = this.sizes.get(id) ?? l.total
      doneBytes += l.complete ? size : Math.min(l.done, size || l.done)
      if (!l.complete) complete = false
    }
    const totalBytes = this.sizes.size ? [...this.sizes.values()].reduce((a, b) => a + b, 0) : null
    return { doneBytes, totalBytes, unpacking: complete && (!this.sizes.size || this.layers.size >= this.sizes.size) }
  }
}

/** "ghcr.io/someone/igor-computer:abc" → its parts (Docker Hub names aren't needed here) */
export function parseRef(ref: string): { registry: string; name: string; tag: string } | null {
  const m = ref.match(/^([^/]+\.[^/]+|localhost(?::\d+)?)\/(.+):([\w][\w.-]*)$/)
  return m ? { registry: m[1], name: m[2], tag: m[3] } : null
}

/** "arm64" / "amd64", what Docker calls this Mac (the VM has its architecture) */
const dockerArch = () => (process.arch === 'x64' ? 'amd64' : process.arch)

/** The layers of a published image (short digest → compressed size), asked anonymously. Throws when it can't tell. */
export async function layerSizes(ref: string, o: { arch?: string; fetcher?: typeof fetch; timeoutMs?: number } = {}): Promise<Map<string, number>> {
  const p = parseRef(ref)
  if (!p) throw new Error(`not a registry reference: ${ref}`)
  const fetcher = o.fetcher ?? fetch
  const signal = AbortSignal.timeout(o.timeoutMs ?? 15_000)
  const accept = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
  ].join(', ')
  let token = ''
  const get = async (reference: string): Promise<any> => {
    const url = `https://${p.registry}/v2/${p.name}/manifests/${reference}`
    const ask = () => fetcher(url, { signal, headers: { accept, ...(token ? { authorization: `Bearer ${token}` } : {}) } })
    let res = await ask()
    if (res.status === 401 && !token) {
      const auth = res.headers.get('www-authenticate') ?? ''
      const field = (k: string) => auth.match(new RegExp(`${k}="([^"]*)"`))?.[1] ?? ''
      const realm = field('realm')
      if (!realm.startsWith('https://')) throw new Error('the registry has no anonymous access')
      const q = new URLSearchParams({ service: field('service'), scope: field('scope') || `repository:${p.name}:pull` })
      const t = (await (await fetcher(`${realm}?${q}`, { signal })).json()) as { token?: string; access_token?: string }
      token = t.token ?? t.access_token ?? ''
      res = await ask()
    }
    if (!res.ok) throw new Error(`the registry answered ${res.status}`)
    return res.json()
  }
  let m = await get(p.tag)
  if (Array.isArray(m.manifests)) {
    const arch = o.arch ?? dockerArch()
    const mine = m.manifests.find((x: any) => x?.platform?.architecture === arch && x?.platform?.os === 'linux')
    if (!mine) throw new Error(`no image for ${arch}`)
    m = await get(mine.digest)
  }
  const out = new Map<string, number>()
  for (const l of m.layers ?? []) if (typeof l?.digest === 'string' && typeof l.size === 'number') out.set(l.digest.replace(/^sha256:/, '').slice(0, 12), l.size)
  if (!out.size) throw new Error('the manifest lists no layers')
  return out
}

/** Pull `ref` through the daemon at `socketPath`. Never rejects: a failure is in the result, like run(). */
export function pullThroughApi(
  socketPath: string,
  ref: string,
  o: { timeoutMs: number; onProgress?: (p: PullProgress) => void; sizes?: (ref: string) => Promise<Map<string, number>> },
): Promise<RunResult> {
  return new Promise((resolve) => {
    const i = ref.lastIndexOf(':')
    const tracker = new PullTracker()
    let stderr = ''
    let timedOut = false
    let settled = false
    let buf = ''
    void (o.sizes ?? layerSizes)(ref)
      .then((s) => tracker.setSizes(s))
      .catch(() => {}) // then only the bytes so far are known
    const done = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout: '', stderr: stderr.trim(), timedOut, aborted: false })
    }
    const line = (l: string) => {
      if (!l.trim()) return
      let e: PullEvent
      try {
        e = JSON.parse(l)
      } catch {
        return
      }
      if (e.error || e.message) stderr = String(e.error ?? e.message)
      tracker.feed(e)
      o.onProgress?.(tracker.progress())
    }
    const req = http.request({
      socketPath,
      method: 'POST',
      path: `/images/create?fromImage=${encodeURIComponent(ref.slice(0, i))}&tag=${encodeURIComponent(ref.slice(i + 1))}`,
    })
    const timer = setTimeout(() => {
      timedOut = true
      req.destroy(new Error('the download timed out'))
    }, o.timeoutMs)
    req.on('error', (e) => {
      stderr ||= e.message
      done(1)
    })
    req.on('response', (res) => {
      res.setEncoding('utf8')
      res.on('data', (d: string) => {
        buf += d
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const l of lines) line(l)
      })
      res.on('end', () => {
        line(buf)
        done(res.statusCode === 200 && !stderr ? 0 : 1)
      })
      // cut off half way (the VM stopped): worth another try, like a network error
      res.on('error', (e) => {
        stderr ||= `connection reset: ${e.message}`
        done(1)
      })
    })
    req.end()
  })
}

/**
 * How many seconds a download still takes, at its speed over the last 20: shorter, and a download that comes in bursts
 * says something else every second. null until that's known.
 */
export function pullClock() {
  let startedAt: number | null = null
  const seen: { at: number; bytes: number }[] = []
  return (p: PullProgress, at: number): number | null => {
    // what was here already counts as done at once, in the first moment
    startedAt ??= at
    if (at - startedAt < 1_000) return null
    seen.push({ at, bytes: p.doneBytes })
    while (seen.length > 2 && at - seen[1].at >= 20_000) seen.shift()
    const ms = at - seen[0].at
    const bytes = p.doneBytes - seen[0].bytes
    if (!p.totalBytes || p.unpacking || ms < 5_000 || bytes <= 0) return null
    return Math.round((Math.max(0, p.totalBytes - p.doneBytes) * ms) / bytes / 1_000)
  }
}

/** "1.1 of 2.4 GB" */
export function pullText(p: PullProgress): string {
  if (p.unpacking) return 'Unpacking it'
  const gb = (n: number) => (n / 1e9).toFixed(1)
  return p.totalBytes ? `${gb(Math.min(p.doneBytes, p.totalBytes))} of ${gb(p.totalBytes)} GB` : `${gb(p.doneBytes)} GB so far`
}
