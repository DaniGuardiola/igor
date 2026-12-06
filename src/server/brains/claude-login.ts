// "Sign in to Claude" from the web app: runs `claude setup-token` inside the computer under a pty
// (`script`), reads the sign-in link it prints, types the code the owner pastes back, and captures the
// long-lived token it prints at the end. The token goes straight to onToken (saved 0600 on the Mac);
// it is never logged, returned or kept anywhere else. One sign-in at a time.
import type { ChildProcess } from 'node:child_process'
import type { ClaudeLogin } from '@shared/api'
import { redactTokens } from './claude-spawn'

export const LOGIN_TIMEOUT_MS = 15 * 60_000
const URL_WAIT_MS = 45_000
const TOKEN_WAIT_MS = 60_000
/** Ink treats a burst ending in Enter as a paste: the Enter goes separately */
const ENTER_DELAY_MS = 400
const OUTPUT_CAP = 256 * 1024

// eslint-disable-next-line no-control-regex
const OSC8 = /\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g

export function stripTerminal(s: string): string {
  return (
    s
      // OSC (hyperlinks, titles), CSI (colours, cursor moves), other two-byte escapes
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      // colours and styles vanish (they may sit inside a word); cursor moves end a line
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;]*m/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[@-_]/g, '')
      .replace(/\r\n?/g, '\n')
  )
}

const isSignInUrl = (u: string) => /^https:\/\/[^/\s]*(?:claude\.ai|anthropic\.com|claude\.com)\/[^\s]*oauth\/authorize\?/i.test(u)

const URL_CHARS = /^[\w\-.~:/?#[\]@!$&'()*+,;=%]+/
/** an escape sequence cut off at the end of the output so far (its rest comes in the next chunk) */
// eslint-disable-next-line no-control-regex
const CUT_ESCAPE = /\x1b(?:\[[0-9;?<>=]*[ -/]*|\](?:[^\x07\x1b]|\x1b(?!\\))*)?$/
/** the output so far, without a half-received escape at its end (it would read as text) */
const settled = (raw: string, final: boolean) => (final ? raw : raw.replace(CUT_ESCAPE, ''))

/**
 * The sign-in link `claude setup-token` shows. A hyperlink's target is read first (it survives
 * wrapping); otherwise the visible text, where a link wider than the terminal is broken over lines.
 * The output arrives in chunks that can end anywhere, so a link counts only once something ends it
 * (a line break, a space, an escape), unless `final` (the process is gone: nothing more comes).
 */
export function parseSignInUrl(raw: string, final = false): string | null {
  for (const m of raw.matchAll(OSC8)) if (isSignInUrl(m[1])) return m[1]
  const text = stripTerminal(settled(raw, final))
  const at = text.search(/https:\/\/[^\s]*oauth\/authorize\?/i)
  if (at < 0) return null
  // a wrapped link continues on the next lines until a blank line or a space-separated word
  const lines = text.slice(at).split('\n')
  let url = ''
  let open = false
  for (let i = 0; i < lines.length; i++) {
    const part = lines[i].trim()
    if (!part) continue // cursor moves between the pieces leave empty lines
    if (url && /\s/.test(part)) break // the next words on the screen
    const run = part.match(URL_CHARS)?.[0] ?? ''
    url += run
    if (run.length < part.length) break // something that isn't part of a link ends it
    // the last line has no line break yet: the link may still be coming
    if (i === lines.length - 1 && !final) open = true
  }
  return !open && isSignInUrl(url) ? url : null
}

/**
 * The long-lived token printed after a successful sign-in, once something follows it (the token may
 * arrive split over chunks: a prefix must never be taken for the token), unless `final`.
 */
export function parseToken(raw: string, final = false): string | null {
  const text = stripTerminal(settled(raw, final)).replace(/\n\s*/g, '\n')
  const m = text.match(final ? /sk-ant-oat\d+-[A-Za-z0-9_-]{20,}/ : /sk-ant-oat\d+-[A-Za-z0-9_-]{20,}(?=[^A-Za-z0-9_-])/)
  return m ? m[0] : null
}

/** Why the sign-in failed ("OAuth error: …"), once the CLI says so. Never contains a token. */
export function parseLoginError(raw: string): string | null {
  const text = stripTerminal(raw)
  const m = text.match(/OAuth error:\s*([^\n]{1,200})/)
  if (m) return redactTokens(m[1].trim())
  // the CLI turned the code down by itself, before asking Claude
  if (/Invalid code/i.test(text)) return 'Invalid code'
  if (/Press Enter to try again/i.test(text)) return 'the sign-in failed'
  return null
}

/** What to tell the owner when the CLI turns a code down. */
export function refusedMessage(reason: string): string {
  if (/(?<!status )code|expired|invalid|\b400\b/i.test(reason)) return "Claude didn't accept that code. It may be incomplete, expired or already used. Start again to get a new one."
  return `Claude couldn't finish the sign-in (${reason.replace(/[.\s]+$/, '')}). Start again.`
}

/**
 * A pasted sign-in code: one line of printable text, no spaces, in two parts joined by a "#". Without
 * the second part (easy to miss when copying by hand) the CLI just sits there: never type it in.
 */
export function cleanCode(code: string): string | null {
  const c = String(code ?? '').trim()
  if (!c || c.length > 2_000 || /[\s\x00-\x1f\x7f]/.test(c) || !/^[^#]+#[^#]+$/.test(c)) return null
  return c
}

export interface SetupTokenOptions {
  /** starts `claude setup-token` under a pty in the computer (stdin/stdout piped) */
  spawn: () => Promise<ChildProcess> | ChildProcess
  /** stops it for sure (igor-run --kill), on top of killing the local client */
  kill?: () => Promise<unknown> | void
  /** the captured token; save it. Throw to fail the sign-in. */
  onToken: (token: string) => void | Promise<void>
  /** after every attempt (outcome only, never the output) */
  onEnd?: (outcome: 'success' | 'failed' | 'timeout' | 'cancelled') => void
  timeoutMs?: number
  urlWaitMs?: number
  tokenWaitMs?: number
  enterDelayMs?: number
  now?: () => number
}

interface Active {
  child: ChildProcess
  login: ClaudeLogin | null
  out: string
  /** a code was typed and the result is awaited */
  waiter: { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null
  ended: boolean
  timer: NodeJS.Timeout
  exited: Promise<void>
}

export class SetupTokenLogin {
  private active: Active | null = null
  private starting: Promise<ClaudeLogin> | null = null
  private readonly now: () => number

  constructor(private o: SetupTokenOptions) {
    this.now = o.now ?? Date.now
  }

  /** the sign-in waiting for the owner's code, if any */
  current(): ClaudeLogin | null {
    return this.active?.login ?? null
  }

  busy(): boolean {
    return this.active !== null || this.starting !== null
  }

  /** Starts a sign-in (or returns the one in progress) and resolves with its link. */
  start(): Promise<ClaudeLogin> {
    if (this.active?.login && !this.active.ended) return Promise.resolve(this.active.login)
    this.starting ??= this.launch().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /** Types the owner's code; resolves once the token is saved. Rejects with a readable message. */
  async submit(code: string): Promise<void> {
    const a = this.active
    if (!a || !a.login || a.ended) throw new Error('There is no Claude sign-in waiting for a code. Start again.')
    if (a.waiter) throw new Error('The code is already being checked.')
    const clean = cleanCode(code)
    if (!clean) throw new Error("That isn't the whole code: it has two parts with a # in between. Copy all of it from the page and paste it again.")
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.finish(a, 'timeout', new Error("Claude didn't confirm the sign-in in time. Start again.")), this.o.tokenWaitMs ?? TOKEN_WAIT_MS)
      a.waiter = { resolve, reject, timer }
    })
    a.out = '' // only what comes after the code counts
    a.child.stdin?.write(clean)
    setTimeout(() => {
      if (!a.ended) a.child.stdin?.write('\r')
    }, this.o.enterDelayMs ?? ENTER_DELAY_MS).unref?.()
    return done
  }

  /** Stops the sign-in in progress (the owner cancelled, or shutdown). */
  async cancel(): Promise<void> {
    const a = this.active
    if (!a) return
    this.finish(a, 'cancelled', new Error('The sign-in was cancelled.'))
    await Promise.race([a.exited, new Promise((r) => setTimeout(r, 5_000))])
  }

  private async launch(): Promise<ClaudeLogin> {
    if (this.active) await this.cancel()
    let child: ChildProcess
    try {
      child = await this.o.spawn()
    } catch (e) {
      throw new Error(`Couldn't start the Claude sign-in: ${(e as Error)?.message ?? e}`)
    }
    const startedAt = this.now()
    let exitedResolve!: () => void
    const a: Active = {
      child,
      login: null,
      out: '',
      waiter: null,
      ended: false,
      timer: setTimeout(() => this.finish(a, 'timeout', new Error('The sign-in took too long. Start again.')), this.o.timeoutMs ?? LOGIN_TIMEOUT_MS),
      exited: new Promise<void>((r) => (exitedResolve = r)),
    }
    a.timer.unref?.()
    this.active = a

    return new Promise<ClaudeLogin>((resolve, reject) => {
      const urlTimer = setTimeout(() => {
        this.finish(a, 'failed', new Error("Claude didn't show a sign-in link in time. Try again in a moment."))
      }, this.o.urlWaitMs ?? URL_WAIT_MS)
      const settleUrl = (err: Error | null) => {
        clearTimeout(urlTimer)
        if (err) reject(err)
        else resolve(a.login!)
      }
      ;(a as Active & { settleUrl?: typeof settleUrl }).settleUrl = settleUrl

      const onData = (chunk: Buffer | string) => {
        if (a.ended) return
        a.out = (a.out + chunk.toString()).slice(-OUTPUT_CAP)
        if (!a.login) {
          const url = parseSignInUrl(a.out)
          if (url) {
            a.login = { url, expiresAt: new Date(startedAt + (this.o.timeoutMs ?? LOGIN_TIMEOUT_MS)).toISOString() }
            settleUrl(null)
          }
          return
        }
        if (!a.waiter) return
        const token = parseToken(a.out)
        if (token) {
          a.out = '' // the token is not kept around
          void this.saveToken(a, token)
          return
        }
        const err = parseLoginError(a.out.slice(-4_000))
        if (err) this.finish(a, 'failed', new Error(refusedMessage(err)))
      }
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)
      child.stdin?.on('error', () => {})
      child.once('error', (e) => this.finish(a, 'failed', new Error(`The Claude sign-in stopped: ${e.message}`)))
      child.once('close', () => {
        exitedResolve()
        // everything is in now: a token printed right before the exit still counts
        const token = a.waiter && !a.ended ? parseToken(a.out, true) : null
        if (token) {
          a.out = ''
          void this.saveToken(a, token)
          return
        }
        this.finish(a, 'failed', new Error('The Claude sign-in ended before it finished. Start again.'))
      })
    })
  }

  private async saveToken(a: Active, token: string) {
    if (a.ended) return
    try {
      await this.o.onToken(token)
      this.finish(a, 'success', null)
    } catch (e) {
      this.finish(a, 'failed', new Error(`The token couldn't be saved: ${(e as Error)?.message ?? e}`))
    }
  }

  /** ends an attempt once: settles whoever waits, stops the process, forgets the output */
  private finish(a: Active, outcome: 'success' | 'failed' | 'timeout' | 'cancelled', err: Error | null) {
    if (a.ended) return
    a.ended = true
    a.out = ''
    clearTimeout(a.timer)
    if (this.active === a) this.active = null
    const settleUrl = (a as Active & { settleUrl?: (e: Error | null) => void }).settleUrl
    if (!a.login) settleUrl?.(err ?? new Error('The Claude sign-in ended before it showed a link.'))
    if (a.waiter) {
      clearTimeout(a.waiter.timer)
      if (outcome === 'success') a.waiter.resolve()
      else a.waiter.reject(err ?? new Error('The sign-in failed.'))
      a.waiter = null
    }
    try {
      a.child.stdin?.end()
    } catch {}
    killTree(a.child, 'SIGTERM')
    setTimeout(() => killTree(a.child, 'SIGKILL'), 2_000).unref?.()
    void Promise.resolve()
      .then(() => this.o.kill?.())
      .catch(() => {})
    try {
      this.o.onEnd?.(outcome)
    } catch {}
  }
}

function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {}
  }
}
