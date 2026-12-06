// Managing the igor of this machine: start, stop, restart, what state it is in. The `igor` command and the
// Mac app (through that command) do it all here; the server only writes down whether it starts at login.
// What runs a program in the background differs by system (launchd.ts); everything else is here.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { NotRunningError, request } from '@shared/client'
import type { ServiceStatus } from '@shared/types'
import { IS_APP, paths, settings, updateSettings } from '../server/config'
import { VERSION, versionOf } from './install'
import * as launchd from './launchd'
import { isAlive, runningServer, thisMachine } from './local'

/** Something to tell the person, in plain words; `log`: the end of igor's log has the rest. */
export class ServiceError extends Error {
  constructor(
    message: string,
    readonly log = false,
  ) {
    super(message)
  }
}

export interface LocalState {
  /** failing: it ends right after it starts, again and again */
  state: 'running' | 'starting' | 'failing' | 'stopped'
  /** why it isn't running, when that is known */
  detail: string | null
  /** what it says about itself, when it answers */
  service: ServiceStatus | null
}

function system(): typeof launchd {
  if (process.platform === 'darwin') return launchd
  throw new ServiceError(`igor can't run itself in the background on this system yet. Run its server with a service manager of yours.`)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(done: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await done()) return true
  return done()
}

/** What the igor of this machine says about itself; null when it doesn't answer. */
export async function ask(): Promise<ServiceStatus | null> {
  const c = thisMachine()
  // one that waits for its port would only be asking whoever has it
  if (!c || runningServer()?.problem) return null
  return request<ServiceStatus>(c, '/api/service', { timeoutMs: 3_000 }).catch(() => null)
}

export async function state(): Promise<LocalState> {
  const service = await ask()
  if (service) return { state: 'running', detail: null, service }
  const job = process.platform === 'darwin' ? launchd.find() : null
  const server = runningServer()
  if (server && isAlive(server.pid) && (!job || job.pid === server.pid)) return { state: server.problem ? 'failing' : 'starting', detail: server.problem, service: null }
  if (job?.pid) return { state: 'starting', detail: null, service: null }
  if (job?.lastFailure) return { state: 'failing', detail: `It stopped right after it started (${job.lastFailure}), and is tried again.`, service: null }
  return { state: 'stopped', detail: null, service: null }
}

/** Is the igor in `dir` to be left alone when this one is only opened, not told to take over? */
function keeps(dir: string | null): boolean {
  if (!dir || dir === paths.repo) return false
  const other = versionOf(dir)
  if (!other || !fs.existsSync(path.join(dir, other.build ? 'server/main.mjs' : 'src/server/main.ts'))) return false
  // somebody runs it from source on purpose; of two apps, the newer one
  return other.build === null || (VERSION.build !== null && other.build > VERSION.build)
}

/**
 * Make igor run in the background, from here. Nothing happens when it already does. `insist`: somebody said
 * so, so one that runs in a terminal or from another folder gives way; otherwise (the app was opened) that one
 * is as good.
 */
export async function start(o: { insist: boolean; say?: (line: string) => void }): Promise<LocalState> {
  const sys = system()
  if (!IS_APP && !fs.existsSync(path.join(paths.repo, 'node_modules/tsx'))) throw new ServiceError(`Dependencies aren't installed in ${paths.repo}: run pnpm install first.`)
  const now = await ask()
  if (now && !now.background) {
    if (!o.insist) return state()
    await stopInTerminal(now.pid)
    o.say?.('Stopped the igor that was running in a terminal.')
  }
  // it goes over to this one by itself when it has a moment (src/server/replaced.ts)
  if (!o.insist && now?.busy) return state()
  const job = sys.find()
  const saved = sys.saved()
  const wanted = sys.definition()
  const leaveIt = !o.insist && saved !== null && keeps(sys.folderOf(saved))
  if (!leaveIt) {
    if (job && saved !== wanted) await unload()
    sys.save(wanted)
  }
  if (!sys.find()) {
    const problem = sys.load()
    if (problem) throw new ServiceError(`macOS didn't let igor run in the background (${problem.split('\n')[0]}).\nCheck that igor is allowed in System Settings, General, Login Items & Extensions.`)
  } else if (!job?.pid) {
    sys.run()
  } else if (now && !leaveIt && isOther(now) && (o.insist || !now.busy)) {
    // it was replaced by another version while it ran
    sys.run(true)
  }
  return waitForAnswer()
}

const isOther = (s: ServiceStatus) => s.version !== VERSION.version || s.build !== VERSION.build

async function waitForAnswer(): Promise<LocalState> {
  let last = await state()
  let failed = 0
  // it says itself what keeps it from starting, or it only ever ends: that may be one it recovers from
  const problem = () => (last.state === 'failing' && runningServer()?.problem) || null
  await until(async () => {
    last = await state()
    failed = last.state === 'failing' ? failed + 1 : 0
    return last.state === 'running' || problem() !== null || failed > 10
  }, 45_000)
  if (last.state === 'running') return last
  throw new ServiceError(last.detail ?? "igor was started but doesn't answer yet.", problem() === null)
}

async function unload() {
  const sys = system()
  sys.unload()
  if (!(await until(() => !sys.find(), 40_000))) throw new ServiceError("igor isn't stopping. Try again in a moment.", true)
}

/** `pnpm start` in some terminal. Not `pnpm dev`: its watcher (the parent) would only start it again. */
async function stopInTerminal(pid: number) {
  const ps = (field: string, p: number) => {
    try {
      return execFileSync('/bin/ps', ['-o', `${field}=`, '-p', String(p)], { encoding: 'utf8' }).trim()
    } catch {
      return ''
    }
  }
  if (isWatcher(ps('command', Number(ps('ppid', pid)) || 0))) throw new ServiceError('igor is running in a terminal with "pnpm dev". Stop it there first (Ctrl+C).')
  process.kill(pid, 'SIGTERM')
  if (!(await until(() => !isAlive(pid), 30_000))) throw new ServiceError("The igor running in a terminal isn't stopping. Stop it there (Ctrl+C), then try again.")
}

export const isWatcher = (command: string) => /\swatch(\s|$)/.test(command)

/** Stop igor and turn its computer off. Until `start`, or the next login when it starts then. */
export async function stop(): Promise<void> {
  const now = await ask()
  const c = thisMachine()
  if (now && c) {
    await request(c, '/api/service/stop', { body: { computer: true } }).catch((e) => {
      if (!(e instanceof NotRunningError)) throw e
    })
    // most of it is the computer shutting down
    await until(() => !isAlive(now.pid), 100_000)
  }
  if (process.platform === 'darwin') await unload()
  // it was ended without a chance to do it, or igor wasn't running and left it on
  const { turnOffComputer } = await import('../server/computer/off')
  if (!(await turnOffComputer())) throw new ServiceError("igor is stopped, but its computer isn't turning off.", true)
}

/** Start it again: the assistants stop for a moment, the computer stays on. */
export async function restart(): Promise<LocalState> {
  const now = await ask()
  if (now && !now.background) throw new ServiceError('igor is running in a terminal, not in the background. Restart it there.')
  const sys = system()
  if (!sys.find()) return start({ insist: true })
  const wanted = sys.definition()
  if (sys.saved() !== wanted) return start({ insist: true })
  sys.run(true)
  return waitForAnswer()
}

/** Does it start at login? The server asks and sets this about itself: nothing has to be reloaded. */
export const startsAtLogin = () => settings().startAtLogin
export function setStartsAtLogin(on: boolean) {
  updateSettings({ startAtLogin: on })
  system().save()
}

/** The server, once it runs in the background: the plist for the next login is there and starts this igor. */
export function keepDefinition() {
  const sys = system()
  sys.save(sys.definition())
}

/** Take igor out of the background for good (its data stays). */
export async function remove() {
  await stop()
  if (process.platform === 'darwin') launchd.forget()
}

/** The last lines of igor's log, for a message that isn't enough by itself. */
export function logTail(lines: number): string {
  try {
    const size = fs.statSync(paths.log).size
    const fd = fs.openSync(paths.log, 'r')
    try {
      const buf = Buffer.alloc(Math.min(size, 512 * 1024))
      fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      return buf.toString('utf8').trimEnd().split('\n').slice(-lines).join('\n')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}
