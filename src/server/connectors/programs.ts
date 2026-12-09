// The programs connectors work through (Proton's own command line apps, proton-cal): igor gets its own copy of each when it's
// needed, from where its maker publishes it, and uses no other. A copy only counts once its checksum and signature are right.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { logger } from '../log'
import { fetchWithTimeout } from './common'
import { childEnv, run } from './proc'

const log = logger('connectors')

export interface Program {
  /** for messages: "Proton’s Drive CLI" */
  name: string
  /** who it comes from, for messages: "Proton" */
  from: string
  url: string
  /** hex, of the file */
  sha: { algorithm: 'sha256' | 'sha512'; hash: string }
  /** for `codesign -R`: what its signature has to say. Absent: it isn't signed by anybody, so the checksum has to be pinned in igor. */
  signature?: string
}

export interface GetOptions {
  signal?: AbortSignal
  /** 0 to 1; null when the size isn't known */
  progress?: (part: number | null) => void
}

const TRIES = 5
/** nothing came for this long: the connection is dead */
const STALLED = 30_000
/** big ones on a slow line; a try that gets anywhere is worth going on with */
const ONE_TRY = 30 * 60_000

/** Proton's: which team signed it, and that Apple knows them */
export const signedBy = (team: string, identifier?: string) => `=anchor apple generic and certificate leaf[subject.OU] = "${team}"${identifier ? ` and identifier "${identifier}"` : ''}`

/** Download into `<file>.part`, going on where it stopped when the connection drops. */
async function fetchPart(p: Program, part: string, o: GetOptions) {
  let last: unknown
  for (let i = 0; i < TRIES; i++) {
    if (o.signal?.aborted) throw new Error('Stopped.')
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0
    const stall = new AbortController()
    let timer = setTimeout(() => stall.abort(), STALLED)
    try {
      const signal = o.signal ? AbortSignal.any([o.signal, stall.signal]) : stall.signal
      const res = await fetchWithTimeout(p.url, { timeoutMs: ONE_TRY, what: p.from, signal, redirect: 'follow', headers: have ? { range: `bytes=${have}-` } : {} })
      if (res.status === 416) return // it was all there
      if (!res.ok || !res.body) throw new Error(`${p.from} answered ${res.status}.`)
      const on = res.status === 206 ? have : 0
      const length = Number(res.headers.get('content-length')) || 0
      const total = length ? on + length : null
      let got = on
      const file = await open(part, on ? 'a' : 'w', 0o600)
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          clearTimeout(timer)
          timer = setTimeout(() => stall.abort(), STALLED)
          await file.write(chunk)
          got += chunk.byteLength
          o.progress?.(total ? got / total : null)
        }
      } finally {
        await file.close()
      }
      if (!total || got >= total) return
      last = new Error('cut off')
    } catch (e) {
      if (o.signal?.aborted) throw new Error('Stopped.')
      last = e
      log.debug(`${p.name}: download try ${i + 1}`, (e as Error).message)
    } finally {
      clearTimeout(timer)
    }
    await new Promise((r) => setTimeout(r, 500 * 2 ** i))
  }
  log.warn(`${p.name}: download failed`, (last as Error)?.message)
  throw new Error(`The download from ${p.from} didn't finish. Check the internet connection.`)
}

const digest = (file: string, algorithm: string) =>
  new Promise<string>((ok, no) => {
    const h = createHash(algorithm)
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', no)
      .on('end', () => ok(h.digest('hex')))
  })

/** Put a program at `file` (0700, its folder too), checked; what was there before stays until then. */
export async function getProgram(p: Program, file: string, o: GetOptions = {}): Promise<void> {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  // a part left over from another version must not be gone on with
  const part = `${file}.${p.sha.hash.slice(0, 12)}.part`
  for (const f of fs.readdirSync(dir)) if (f.startsWith(`${path.basename(file)}.`) && f.endsWith('.part') && f !== path.basename(part)) fs.rmSync(path.join(dir, f), { force: true })
  await fetchPart(p, part, o)
  const bad = async () => {
    if ((await digest(part, p.sha.algorithm)) !== p.sha.hash.toLowerCase()) return 'checksum'
    if (!p.signature) return null
    const r = await run('/usr/bin/codesign', ['--verify', '--strict', `-R${p.signature}`, part], { timeoutMs: 30_000, signal: o.signal, env: childEnv() })
    return r.code === 0 ? null : 'signature'
  }
  const wrong = await bad()
  if (wrong) {
    fs.rmSync(part, { force: true })
    log.warn(`${p.name}: wrong ${wrong}`)
    throw new Error(`What came from ${p.from} isn't ${p.name}, so igor didn't use it. Try again later.`)
  }
  fs.chmodSync(part, 0o700)
  fs.renameSync(part, file)
}
