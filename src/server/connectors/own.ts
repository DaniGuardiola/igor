// What connectors share that run a program of igor's own (Proton Pass, Proton Calendar): having it, a sign-in of their own in a
// folder, and talking with the program while the owner signs in.
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { FlowStopped, type ConnectFlow } from '../flow'
import { logger } from '../log'
import { ownerName } from '../owner'
import { broken, connectorDir, errMsg, type Health } from './common'
import { spawnGroup, stopChild } from './proc'
import type { GetOptions } from './programs'

const log = logger('connectors')
const TRY_AGAIN = 60_000

/** for assistants: signing in isn't theirs to do */
export const askToSignIn = (name: string) => `${name} is signed out. Ask ${ownerName()} to sign in again on its page in igor.`
export const UNREACHABLE = 'Can’t reach Proton right now.'

/** for igor's log: the end of what a program said, without links (some are keys) and addresses */
export const forLog = (said: string) =>
  said
    .replace(/https?:\S+/g, '…')
    .replace(/\S+@\S+/g, '…')
    .trim()
    .split('\n')
    .slice(-2)
    .join(' ')
    .slice(-300)

/** What a connector runs on: it comes with connecting, and by itself when a newer igor needs a newer one. */
export class Runtime {
  static readonly COMING = 'igor is getting a new version of what it needs. Try again in a minute.'
  private getting: Promise<void> | null = null
  private failed = { at: 0, why: '' }

  constructor(
    private name: string,
    readonly there: () => boolean,
    private fetch: (o: GetOptions) => Promise<void>,
  ) {}

  private get(o: GetOptions): Promise<void> {
    this.getting = this.fetch(o).finally(() => (this.getting = null))
    return this.getting
  }

  async ensure(flow: ConnectFlow) {
    const title = `Getting ${this.name} ready`
    if (!this.there()) flow.working(title)
    while (this.getting) await this.getting.catch(() => {})
    if (!this.there()) await this.get({ signal: flow.signal, progress: (p) => flow.working(title, p) })
  }

  /** for health(): null when it's all there */
  missing(): Health | null {
    if (this.there()) return null
    if (!this.getting) {
      if (Date.now() - this.failed.at < TRY_AGAIN) return broken(this.failed.why)
      this.get({}).catch((e) => (this.failed = { at: Date.now(), why: errMsg(e) }))
    }
    return broken(Runtime.COMING)
  }
}

/** A connector's sign-in, in a folder. A new one is made beside it and takes its place only once it works. */
export class SignIns {
  readonly dir: string
  private making = new Set<string>()

  /** `signOut` ends the one in a folder where it was made, if there is one */
  constructor(
    id: string,
    private signOut: (dir: string) => Promise<unknown>,
  ) {
    this.dir = path.join(connectorDir(id), 'session')
  }

  make(): string {
    const parent = path.dirname(this.dir)
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
    // what an igor that crashed left half done
    for (const f of fs.readdirSync(parent)) if (f.startsWith('session-') && !this.making.has(path.join(parent, f))) void this.discard(path.join(parent, f))
    const dir = fs.mkdtempSync(`${this.dir}-`)
    this.making.add(dir)
    return dir
  }

  use(made: string) {
    const old = fs.existsSync(this.dir) ? `${this.dir}-old-${path.basename(made)}` : null
    if (old) fs.renameSync(this.dir, old)
    fs.renameSync(made, this.dir)
    this.making.delete(made)
    if (old) void this.discard(old)
  }

  /** sign out of it and throw it away, also when signing out doesn't work (no internet) */
  async discard(dir = this.dir) {
    if (!fs.existsSync(dir)) return
    this.making.add(dir)
    try {
      await this.signOut(dir)
    } catch (e) {
      log.warn(`${path.basename(path.dirname(dir))}: signing out failed`, errMsg(e))
    }
    fs.rmSync(dir, { recursive: true, force: true })
    this.making.delete(dir)
  }
}

/** A program that says things and is told others. */
export class Talk {
  said = ''
  over = false
  code: number | null = null
  private seen = 0
  private child: ChildProcess
  private wake = () => {}

  constructor(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    private signal: AbortSignal,
  ) {
    this.child = spawnGroup(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const end = (code: number | null) => {
      this.over = true
      this.code = code
      signal.removeEventListener('abort', this.abort)
      this.wake()
    }
    this.child.once('error', () => end(null))
    this.child.once('close', end)
    this.child.stdin!.on('error', () => {})
    for (const s of [this.child.stdout!, this.child.stderr!])
      s.setEncoding('utf8').on('data', (d: string) => {
        this.said += d
        this.wake()
      })
    signal.addEventListener('abort', this.abort, { once: true })
    if (signal.aborted) this.abort()
  }

  private abort = () => {
    void this.stop()
    this.wake()
  }

  say(line: string) {
    this.child.stdin!.write(`${line.replace(/[\r\n]+/g, '')}\n`)
  }

  /** it said something, it ended, or `ms` went by */
  async news(ms: number) {
    if (!this.over)
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms)
        this.wake = () => {
          clearTimeout(t)
          resolve()
        }
      })
    if (this.signal.aborted) throw new FlowStopped()
  }

  /** what `find` makes of what it said since the last time; null: it ended before */
  async until<T>(find: (said: string) => T | null | undefined | false, ms: number): Promise<T | null> {
    const late = Date.now() + ms
    for (;;) {
      const found = find(this.said.slice(this.seen))
      if (found) {
        this.seen = this.said.length
        return found
      }
      if (this.over) return null
      if (Date.now() >= late) throw new Error('Proton isn’t answering. Try again in a moment.')
      await this.news(late - Date.now())
    }
  }

  stop = () => stopChild(this.child)
}
