// Small subprocess helpers shared by connectors: every child runs in its own process group, has a
// deadline, and is killed with its whole group on timeout/abort/igor exit. The ones that stay (connectors' servers) are
// also written down, for the igor that starts after a crash.
import { execFileSync, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOME, paths } from '../config'
import { BUN_ENV } from '../../service/install'

const live = new Set<ChildProcess>()
let exitHookInstalled = false

/** Track a detached child so it dies with igor. (Not when igor itself is killed: see endLeftovers.) */
export function trackChild(child: ChildProcess) {
  live.add(child)
  child.once('exit', () => live.delete(child))
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', () => {
      for (const c of live) killGroup(c, 'SIGKILL')
    })
  }
}

export function killGroup(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {}
  }
}

/** SIGTERM the group, SIGKILL after `graceMs`. Resolves when the child has exited. */
export function stopChild(child: ChildProcess, graceMs = 3000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(() => killGroup(child, 'SIGKILL'), graceMs)
    child.once('exit', () => {
      clearTimeout(t)
      resolve()
    })
    killGroup(child, 'SIGTERM')
  })
}

function spawnTracked(command: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  const child = spawn(command, args, { ...opts, detached: true })
  trackChild(child)
  return child
}

/** pid → when it started, of the programs that stay */
const staying = new Map<number, number>()
const STAYING = path.join(paths.home, 'connectors.pids')
const writeStaying = () => {
  try {
    fs.writeFileSync(STAYING, JSON.stringify([...staying]), { mode: 0o600 })
  } catch {} // igor's folder was thrown away
}

/** For a program that stays until igor stops it. */
export function spawnGroup(command: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  const child = spawnTracked(command, args, opts)
  const { pid } = child
  if (pid === undefined) return child
  staying.set(pid, Date.now())
  writeStaying()
  child.once('exit', () => {
    staying.delete(pid)
    writeStaying()
  })
  return child
}

/**
 * End the connectors of an igor that was killed: one that doesn't mind its closed input would run on beside the new one.
 * A number may be another program's by now, so it only counts with the time it started at.
 */
export function endLeftovers(file = STAYING): number[] {
  const ended: number[] = []
  let before: [number, number][] = []
  try {
    before = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {}
  for (const [pid, at] of before) {
    try {
      // how long it has been running: [[days-]hours:]minutes:seconds
      const age = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'etime='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      const [, days = 0, hours = 0, minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(age)!.map(Number)
      const started = Date.now() - (((days || 0) * 24 + (hours || 0)) * 3600 + minutes * 60 + seconds) * 1_000
      if (Math.abs(started - at) > 3_000) continue
      process.kill(-pid, 'SIGKILL')
      ended.push(pid)
    } catch {} // gone, as it should be
  }
  fs.rmSync(file, { force: true })
  return ended
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

export class RunError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'aborted' | 'spawn' | 'too_large',
  ) {
    super(message)
  }
}

/** Run a command to completion with a deadline. Never throws on a non-zero exit (check `code`). */
export function run(command: string, args: string[], opts: { timeoutMs: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv; cwd?: string; maxBytes?: number; input?: string }): Promise<RunResult> {
  if (opts.signal?.aborted) return Promise.reject(new RunError('Stopped', 'aborted'))
  const max = opts.maxBytes ?? 8_000_000
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawnTracked(command, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    } catch (e) {
      return reject(new RunError(`Could not start ${path.basename(command)}: ${(e as Error).message}`, 'spawn'))
    }
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let failure: RunError | null = null
    const fail = (e: RunError) => {
      if (failure) return
      failure = e
      void stopChild(child, 2000)
    }
    const timer = setTimeout(() => fail(new RunError(`${path.basename(command)} took longer than ${Math.round(opts.timeoutMs / 1000)}s`, 'timeout')), opts.timeoutMs)
    const onAbort = () => fail(new RunError('Stopped', 'aborted'))
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout!.on('data', (b: Buffer) => {
      size += b.length
      if (size > max) return fail(new RunError(`${path.basename(command)} produced too much output`, 'too_large'))
      out.push(b)
    })
    child.stderr!.on('data', (b: Buffer) => {
      if (err.reduce((n, x) => n + x.length, 0) < 64_000) err.push(b)
    })
    if (opts.input !== undefined) child.stdin!.end(opts.input)
    child.once('error', (e) => fail(new RunError(`Could not start ${path.basename(command)}: ${e.message}`, 'spawn')))
    child.once('close', (code) => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      if (failure) return reject(failure)
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

/** where people's own programs are (launchd and the Finder give a bare PATH) */
const USER_DIRS = [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.local/share/fnm/aliases/default/bin')]
/** more of them; after igor's "node", because a version manager's may not work outside its shell */
const MORE_USER_DIRS = ['.bun/bin', '.deno/bin', '.cargo/bin', '.volta/bin', '.local/share/mise/shims', '.asdf/shims'].map((d) => path.join(HOME, d))
const SYSTEM_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
/** node, npx and bunx that are the Bun igor runs on */
const NODE_BIN = path.join(paths.helpers, 'node-bin')

/** nvm keeps every version it installed in a folder of its own; its newest is as good as any */
export function nvmDirs(home = HOME): string[] {
  const root = path.join(home, '.nvm/versions/node')
  try {
    const newest = fs
      .readdirSync(root)
      .filter((v) => /^v\d/.test(v))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .at(-1)
    return newest ? [path.join(root, newest, 'bin')] : []
  } catch {
    return []
  }
}

/**
 * Where connectors' programs are looked for, and their PATH. Many come from npm, so there is always a Node:
 * the person's own if they have one, else igor's Bun in its place.
 */
export function programDirs(): string[] {
  const cur = (process.env.PATH ?? '').split(':').filter(Boolean)
  return [...new Set([...USER_DIRS, ...nvmDirs(), NODE_BIN, ...MORE_USER_DIRS, ...SYSTEM_DIRS, ...cur])]
}

/** Resolve a CLI: absolute path as is, else the first in programDirs(). */
export function resolveBin(name: string): string | null {
  if (path.isAbsolute(name)) return isExecutable(name) ? name : null
  for (const d of programDirs()) {
    const p = path.join(d, name)
    if (isExecutable(p)) return p
  }
  return null
}

function isExecutable(p: string) {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/** Env for connector children: no igor secrets beyond what each connector passes explicitly. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TZ']
  const env: NodeJS.ProcessEnv = {}
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]
  env.PATH = programDirs().join(':')
  return { ...env, ...BUN_ENV, IGOR_BUN: process.execPath, ...extra }
}
