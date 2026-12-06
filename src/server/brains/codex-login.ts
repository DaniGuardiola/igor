// ChatGPT device sign-in from the web app: runs `codex login --device-auth` in igor's computer (Codex
// owns auth.json there; igor never reads, writes or copies it), reads the link and one-time code from
// its output, and keeps the process running until the owner finishes on their phone, the code
// expires, or igor stops. One at a time.
import type { ChildProcess } from 'node:child_process'
import type { ChatGptLogin } from '@shared/api'

export const LOGIN_TIMEOUT_MS = 15 * 60_000
const CODE_WAIT_MS = 20_000
const OUTPUT_CAP = 64 * 1024

export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
}

/**
 * Link + code from `codex login --device-auth` output, once both are printed. Codex 0.166 prints:
 *
 *   1. Open this link in your browser and sign in to your account
 *      https://auth.openai.com/codex/device
 *   2. Enter this one-time code (expires in 15 minutes)
 *      ABCD-EFGH
 */
export function parseDeviceAuth(output: string): { url: string; code: string; expiresInMs: number | null } | null {
  const text = stripAnsi(output)
  const urls = [...text.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) => ({ url: m[0].replace(/[).,;:]+$/, ''), at: m.index ?? 0 }))
  if (!urls.length) return null
  const link = urls.find((u) => /device|activate|code/i.test(u.url)) ?? urls[0]
  // The code comes after the link; it's upper-case letters/digits in dash-separated groups.
  const codeMatch = text.slice(link.at + link.url.length).match(/(?<![\w-])([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)(?![\w-])/)
  if (!codeMatch) return null
  const minutes = text.match(/expires? in (\d+) min/i)
  return { url: link.url, code: codeMatch[1], expiresInMs: minutes ? Number(minutes[1]) * 60_000 : null }
}

/** The last few meaningful lines of Codex's output, for an error the owner can read. */
export function outputTail(output: string, max = 300): string {
  const lines = stripAnsi(output)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+(?:TRACE|DEBUG|INFO)\b/.test(l))
  return lines.slice(-3).join(' ').slice(-max)
}

/** Kill a child and everything it started (it must be spawned with `detached: true`). */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {}
  }
}

export type LoginOutcome = 'success' | 'failed' | 'timeout' | 'stopped'

export interface DeviceLoginOptions {
  /** starts `codex login --device-auth` (detached, stdout/stderr piped); may first wait for the computer */
  spawn: () => ChildProcess | Promise<ChildProcess>
  /** also stops the sign-in where it really runs (in the computer: igor-run --kill), whenever igor kills it */
  onKill?: () => void
  onSuccess: () => void
  /** after every attempt, whatever the outcome */
  onEnd?: (outcome: LoginOutcome, detail: string) => void
  timeoutMs?: number
  codeWaitMs?: number
  now?: () => number
}

interface Active {
  child: ChildProcess
  login: ChatGptLogin | null
  /** why igor killed it, if it did */
  killedFor: 'timeout' | 'stopped' | 'no-code' | null
  exited: Promise<void>
}

export class DeviceLogin {
  private active: Active | null = null
  private starting: Promise<ChatGptLogin> | null = null
  private readonly timeoutMs: number
  private readonly codeWaitMs: number
  private readonly now: () => number

  constructor(private o: DeviceLoginOptions) {
    this.timeoutMs = o.timeoutMs ?? LOGIN_TIMEOUT_MS
    this.codeWaitMs = o.codeWaitMs ?? CODE_WAIT_MS
    this.now = o.now ?? Date.now
  }

  /** The sign-in waiting for the owner, if any. */
  current(): ChatGptLogin | null {
    return this.active?.login ?? null
  }

  /** True while a sign-in is starting or running (also before its code is shown). */
  busy(): boolean {
    return this.active !== null || this.starting !== null
  }

  /** Starts a sign-in, or returns the one already in progress. Rejects with a readable message. */
  start(): Promise<ChatGptLogin> {
    if (this.active?.login) return Promise.resolve(this.active.login)
    this.starting ??= this.launch().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /** Kills the sign-in in progress (shutdown). Resolves when the process is gone. */
  async stop(): Promise<void> {
    const a = this.active
    if (!a) return
    a.killedFor ??= 'stopped'
    this.killInside()
    killTree(a.child, 'SIGTERM')
    const hard = setTimeout(() => killTree(a.child, 'SIGKILL'), 2_000)
    await a.exited
    clearTimeout(hard)
  }

  private killInside() {
    try {
      this.o.onKill?.()
    } catch {}
  }

  private async launch(): Promise<ChatGptLogin> {
    let child: ChildProcess
    try {
      child = await this.o.spawn()
    } catch (e) {
      throw new Error(`Couldn't start Codex: ${(e as Error)?.message ?? e}`)
    }
    return new Promise<ChatGptLogin>((resolve, reject) => {
      const startedAt = this.now()
      let out = ''
      let settled = false
      let exitedResolve!: () => void
      const a: Active = { child, login: null, killedFor: null, exited: new Promise<void>((r) => (exitedResolve = r)) }
      this.active = a

      const kill = (why: NonNullable<Active['killedFor']>) => {
        a.killedFor ??= why
        this.killInside()
        killTree(child, 'SIGTERM')
        setTimeout(() => killTree(child, 'SIGKILL'), 2_000).unref()
      }
      const codeTimer = setTimeout(() => kill('no-code'), this.codeWaitMs)
      const lifeTimer = setTimeout(() => kill('timeout'), this.timeoutMs)

      const onData = (chunk: Buffer | string) => {
        out = (out + chunk.toString()).slice(-OUTPUT_CAP)
        if (a.login) return
        const p = parseDeviceAuth(out)
        if (!p) return
        const expiresIn = Math.min(p.expiresInMs ?? this.timeoutMs, this.timeoutMs)
        a.login = { url: p.url, code: p.code, expiresAt: new Date(startedAt + expiresIn).toISOString() }
        clearTimeout(codeTimer)
        settled = true
        resolve(a.login)
      }
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)

      let ended = false
      const end = (code: number | null, err?: Error) => {
        if (ended) return
        ended = true
        clearTimeout(codeTimer)
        clearTimeout(lifeTimer)
        if (this.active === a) this.active = null
        const tail = outputTail(out)
        let outcome: LoginOutcome
        if (!err && code === 0 && a.login && !a.killedFor) outcome = 'success'
        else if (a.killedFor === 'timeout') outcome = 'timeout'
        else if (a.killedFor === 'stopped') outcome = 'stopped'
        else outcome = 'failed'
        if (!settled) {
          settled = true
          const why = err
            ? `Couldn't start Codex: ${err.message}`
            : a.killedFor === 'no-code'
              ? "Codex didn't show a sign-in code in time. Try again in a moment."
              : a.killedFor === 'stopped'
                ? 'igor is stopping; try again when it is back.'
                : `Codex couldn't start the sign-in${tail ? `: ${tail}` : '.'}`
          reject(new Error(why))
        }
        if (outcome === 'success') {
          try {
            this.o.onSuccess()
          } catch {}
        }
        try {
          this.o.onEnd?.(outcome, tail)
        } catch {}
        exitedResolve()
      }
      child.once('error', (e) => end(null, e))
      child.once('close', (code) => end(code))
    })
  }
}
