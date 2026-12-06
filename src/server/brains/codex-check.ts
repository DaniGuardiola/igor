// Is the ChatGPT sign-in really alive? `codex login status` only checks that auth.json exists, so a
// login whose refresh token died still looks fine until a turn fails. A real check is one tiny
// `codex exec` (it goes through Codex's own token refresh), at most every few hours, one at a time,
// always in the background.
import type { ChildProcess } from 'node:child_process'
import { classifyText } from './errors'
import { killTree } from './codex-login'

export type CheckOutcome = 'ok' | 'signed_out' | 'rate_limited' | 'inconclusive'

/** What one `codex exec --json` check said. */
export function parseCheckOutput(stdout: string, stderr: string): CheckOutcome {
  const errors: string[] = []
  for (const line of stdout.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    let ev: { type?: string; message?: unknown; error?: { message?: unknown } }
    try {
      ev = JSON.parse(t)
    } catch {
      continue
    }
    if (ev.type === 'turn.completed') return 'ok'
    if (ev.type === 'error' && typeof ev.message === 'string') errors.push(ev.message)
    if (ev.type === 'turn.failed' && typeof ev.error?.message === 'string') errors.push(ev.error.message)
  }
  const cls = classifyText(errors.length ? errors.join('\n') : stderr.slice(-4000))
  if (cls === 'auth') return 'signed_out'
  if (cls === 'rate_limit' || cls === 'quota') return 'rate_limited'
  return 'inconclusive'
}

/**
 * Runs one check process to the end (or until `timeoutMs` / `signal`), then parses it. `onKill` also
 * stops what the process started elsewhere (the check inside the computer: igor-run --kill).
 */
export function runCheck(spawn: () => ChildProcess, o: { timeoutMs: number; signal?: AbortSignal; onKill?: () => void }): Promise<CheckOutcome> {
  return new Promise<CheckOutcome>((resolve) => {
    let child: ChildProcess
    try {
      child = spawn()
    } catch {
      return resolve('inconclusive')
    }
    let stdout = ''
    let stderr = ''
    let killed = false
    const cap = (s: string) => s.slice(-256 * 1024)
    child.stdout?.on('data', (b: Buffer) => (stdout = cap(stdout + b.toString())))
    child.stderr?.on('data', (b: Buffer) => (stderr = cap(stderr + b.toString())))
    const kill = () => {
      killed = true
      try {
        o.onKill?.()
      } catch {}
      killTree(child, 'SIGTERM')
      setTimeout(() => killTree(child, 'SIGKILL'), 2_000).unref()
    }
    const timer = setTimeout(kill, o.timeoutMs)
    o.signal?.addEventListener('abort', kill, { once: true })
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', kill)
      // A killed check may still have printed turn.completed; anything else is not a verdict.
      const r = parseCheckOutput(stdout, stderr)
      resolve(killed && r !== 'ok' ? 'inconclusive' : r)
    }
    child.once('error', finish)
    child.once('close', finish)
  })
}

/**
 * When to run the real check: only after `intervalMs` without any sign the login works (a finished
 * turn or a passing check), never two at once, and after an inconclusive try not again for `retryMs`.
 */
export class CheckGate {
  private okAt = Number.NEGATIVE_INFINITY
  private attemptAt = Number.NEGATIVE_INFINITY
  private inflight: Promise<CheckOutcome> | null = null
  private readonly now: () => number

  constructor(private o: { intervalMs: number; retryMs: number; now?: () => number }) {
    this.now = o.now ?? Date.now
  }

  /** Something just proved the login works (a turn finished, a new sign-in completed). */
  markOk(): void {
    this.okAt = this.now()
  }

  /** Forget the last verdict so the next status asks again (e.g. a new auth.json appeared). */
  reset(): void {
    this.okAt = Number.NEGATIVE_INFINITY
    this.attemptAt = Number.NEGATIVE_INFINITY
  }

  running(): boolean {
    return this.inflight !== null
  }

  due(): boolean {
    const t = this.now()
    return !this.inflight && t - this.okAt >= this.o.intervalMs && t - this.attemptAt >= this.o.retryMs
  }

  /**
   * Starts `check` if due. Returns its promise (resolved after `onResult` ran), or null when nothing
   * was started. Never throws: a failing check counts as inconclusive.
   */
  maybeRun(check: () => Promise<CheckOutcome>, onResult: (r: CheckOutcome) => void): Promise<CheckOutcome> | null {
    if (!this.due()) return null
    this.attemptAt = this.now()
    let p: Promise<CheckOutcome>
    try {
      p = check()
    } catch {
      p = Promise.resolve('inconclusive')
    }
    this.inflight = p
      .catch((): CheckOutcome => 'inconclusive')
      .then((r) => {
        // A usage limit still proves the sign-in works.
        if (r === 'ok' || r === 'rate_limited') this.okAt = this.now()
        try {
          onResult(r)
        } catch {}
        return r
      })
      .finally(() => {
        this.inflight = null
      })
    return this.inflight
  }
}
