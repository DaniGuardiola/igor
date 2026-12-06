// Small subprocess helpers shared by connectors: every child runs in its own process group, has a
// deadline, and is killed with its whole group on timeout/abort/igor exit.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from '../config'

const live = new Set<ChildProcess>()
let exitHookInstalled = false

/** Track a detached child so it dies with igor even on a crash. */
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

export function spawnGroup(command: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  const child = spawn(command, args, { ...opts, detached: true })
  trackChild(child)
  return child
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
export function run(
  command: string,
  args: string[],
  opts: { timeoutMs: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv; cwd?: string; maxBytes?: number; input?: string },
): Promise<RunResult> {
  const max = opts.maxBytes ?? 8_000_000
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawnGroup(command, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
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

/** Resolve a CLI: absolute path as is, else ~/.local/bin, /opt/homebrew/bin, /usr/local/bin, then PATH. */
export function resolveBin(name: string): string | null {
  if (path.isAbsolute(name)) return isExecutable(name) ? name : null
  const dirs = [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(':')]
  for (const d of dirs) {
    if (!d) continue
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

/** PATH for children: the usual places for user CLIs first (launchd gives a bare PATH). */
export function childPath() {
  const extra = [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
  const cur = (process.env.PATH ?? '').split(':').filter(Boolean)
  return [...new Set([path.dirname(process.execPath), ...extra, ...cur])].join(':')
}

/** Env for connector children: no igor secrets beyond what each connector passes explicitly. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TZ']
  const env: NodeJS.ProcessEnv = {}
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]
  env.PATH = childPath()
  return { ...env, ...extra }
}
