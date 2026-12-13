// One-time downloads for connectors built on open-source helpers that igor doesn't ship (they're
// GPL-licensed, igor is MIT): connecting one fetches a pinned commit from the project's own
// GitHub repository into ~/.igor/connectors/<id>/runtime and prepares it there. Everything here takes its
// folders and a command runner as arguments, so the decisions are tested without touching the
// network or the real home.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { errMsg, explainNpm, fetchWithTimeout } from './common'
import { childEnv, run as runProcess, type RunResult } from './proc'

export type Runner = (command: string, args: string[], opts: { cwd?: string; timeoutMs: number; signal?: AbortSignal }) => Promise<RunResult>

export const realRunner: Runner = (command, args, opts) => runProcess(command, args, { ...opts, env: childEnv() })

/** Run one step; a failed command becomes a plain message: what went wrong if igor knows, else the last lines it printed. */
export async function step(run: Runner, what: string, command: string, args: string[], opts: { cwd?: string; timeoutMs: number; signal?: AbortSignal }): Promise<RunResult> {
  let r: RunResult
  try {
    r = await run(command, args, opts)
  } catch (e) {
    throw new Error(`${what} didn't work: ${errMsg(e)}`)
  }
  if (r.code !== 0) {
    const why = explainNpm(r.stderr.split('\n'))
    if (why) throw new Error(`${what} didn't work: ${why}`)
    const tail = (r.stderr.trim() || r.stdout.trim()).split('\n').filter(Boolean).slice(-3).join(' ').slice(-400)
    throw new Error(`${what} didn't work${tail ? `: ${tail}` : '.'}`)
  }
  return r
}

/** One commit of a GitHub project, with the id of its tree: `git rev-parse <commit>^{tree}`. */
export interface Source {
  /** owner/name */
  repo: string
  commit: string
  tree: string
}

/** The id git gives a folder's contents, computed without git (most Macs have none). */
export function gitTree(dir: string): string {
  const id = (type: string, body: Buffer) => createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest()
  const tree = (d: string): Buffer => {
    const entries = fs.readdirSync(d, { withFileTypes: true }).map((e) => {
      const p = path.join(d, e.name)
      if (e.isDirectory()) return { sort: `${e.name}/`, name: e.name, mode: '40000', id: tree(p) }
      if (e.isSymbolicLink()) return { sort: e.name, name: e.name, mode: '120000', id: id('blob', Buffer.from(fs.readlinkSync(p))) }
      return { sort: e.name, name: e.name, mode: fs.statSync(p).mode & 0o100 ? '100755' : '100644', id: id('blob', fs.readFileSync(p)) }
    })
    entries.sort((a, b) => Buffer.compare(Buffer.from(a.sort), Buffer.from(b.sort)))
    return id('tree', Buffer.concat(entries.flatMap((e) => [Buffer.from(`${e.mode} ${e.name}\0`), e.id])))
  }
  return tree(dir).toString('hex')
}

export type Download = (src: Source, dir: string, signal?: AbortSignal) => Promise<void>

/** Put exactly one commit of a project in `dir` (emptied first): GitHub's archive of it, checked against the pinned tree. */
export const download: Download = async (src, dir, signal) => {
  const archive = `${dir}.tgz`
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    const res = await fetchWithTimeout(`https://codeload.github.com/${src.repo}/tar.gz/${src.commit}`, { timeoutMs: 300_000, what: 'GitHub', signal })
    if (!res.ok) throw new Error(`Downloading didn't work: GitHub answered ${res.status}.`)
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()), { mode: 0o600 })
    await step(realRunner, 'Unpacking', '/usr/bin/tar', ['-xzf', archive, '--strip-components', '1', '-C', dir], { timeoutMs: 60_000, signal })
    if (gitTree(dir) !== src.tree) throw new Error("The download isn't the expected version.")
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw e
  } finally {
    fs.rmSync(archive, { force: true })
  }
}

// ── small marker file: what's installed in a runtime folder ──
type Marker = Record<string, string>
const markerFile = (runtime: string) => path.join(runtime, 'installed.json')

export function readMarker(runtime: string): Marker {
  try {
    const v = JSON.parse(fs.readFileSync(markerFile(runtime), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

export function writeMarker(runtime: string, patch: Marker) {
  fs.mkdirSync(runtime, { recursive: true, mode: 0o700 })
  fs.writeFileSync(markerFile(runtime), JSON.stringify({ ...readMarker(runtime), ...patch }, null, 2) + '\n', { mode: 0o600 })
}

export function clearMarker(runtime: string, key: string) {
  const m = readMarker(runtime)
  if (!(key in m)) return
  delete m[key]
  fs.writeFileSync(markerFile(runtime), JSON.stringify(m, null, 2) + '\n', { mode: 0o600 })
}
