// "Sign in to Claude" from the web app: Claude Code's own `claude auth login`, run in igor's computer by
// computer/runtime/igor-claude-login. It keeps its sign-in there; igor only passes on the two links it gives and
// what the owner's browser (claude-relay.ts) or the owner (a pasted code) brings back. One sign-in at a time.
import type { ChildProcess } from 'node:child_process'
import type { BrainAccount } from '@shared/types'
import { logger } from '../log'
import { openRelay, type Relay } from './claude-relay'
import { redactTokens } from './claude-spawn'
import type { SignInProgress } from './types'

const log = logger('claude')

const LOGIN_TIMEOUT_MS = 15 * 60_000
const LINKS_WAIT_MS = 45_000
/** from the owner's yes until Claude Code says so too */
const FINISH_WAIT_MS = 60_000
/** Claude Code picks the port the page comes back to; another program may have it on this machine */
const PORT_TRIES = 3
const OUTPUT_CAP = 64 * 1024

const AGAIN = 'Claude didn’t finish the sign-in. Try again.'
const HALF = 'That isn’t the whole code. Copy all of it from Claude’s page.'
const cancelled = () => new Error('The sign-in was cancelled.')

export interface AuthLoginOptions {
  /** starts igor-claude-login in the computer, once that is up */
  spawn(signal: AbortSignal): Promise<LoginProcess>
  /** Claude Code says it worked: whom does its status name? */
  confirm(): Promise<BrainAccount | null>
  /** it worked, and nobody cancelled it meanwhile */
  onSignedIn(account: BrainAccount): void
  /** something to show changed: the links are there, it's finishing, it's over */
  onChange(): void
  /** it ended without signing in, as far as igor knows */
  onFailed(): void
  timeoutMs?: number
  linksWaitMs?: number
  finishWaitMs?: number
}

export interface LoginProcess {
  child: ChildProcess
  /** stops it in the computer, on top of killing the client here */
  kill(): Promise<unknown>
  /** hands the page's answer to Claude Code, which listens on that port in the computer */
  deliver(port: number, code: string, state: string): Promise<Delivered>
}

export interface Delivered {
  status: number
  location: string
}

/** Claude's own pages only: this link is opened in the owner's browser */
function claudeUrl(text: string): URL | null {
  if (!URL.canParse(text)) return null
  const u = new URL(text)
  return u.protocol === 'https:' && /(?:^|\.)(?:claude\.ai|claude\.com|anthropic\.com)$/.test(u.hostname) ? u : null
}

/** Both links, once their lines are complete: the one that comes back by itself, and the one whose page shows a code. */
export function parseLinks(out: string): { here: string; elsewhere: string; port: number; state: string } | null {
  let here: URL | null = null
  let elsewhere: URL | null = null
  for (const line of out.split('\n').slice(0, -1)) {
    const opened = line.match(/^igor-open (\S+)$/)
    if (opened) here = claudeUrl(opened[1])
    else elsewhere ??= claudeUrl(line.match(/https:\/\/\S+/)?.[0] ?? '')
  }
  const back = here?.searchParams.get('redirect_uri')
  const state = here?.searchParams.get('state')
  if (!here || !elsewhere || !state || !back || !URL.canParse(back)) return null
  const port = Number(new URL(back).port)
  return port ? { here: here.href, elsewhere: elsewhere.href, port, state } : null
}

/**
 * What Claude's page shows is a code in two parts with a "#" in between (easy to miss half of when copying by hand); the
 * page's own address has both too.
 */
export function cleanCode(text: string): string | null {
  const t = text.replace(/\s+/g, '')
  const u = claudeUrl(t)
  const code = u ? `${u.searchParams.get('code') ?? ''}#${u.searchParams.get('state') ?? ''}` : t
  return /^[\x21-\x7e]{3,2000}$/.test(code) && /^[^#]+#[^#]+$/.test(code) ? code : null
}

/** The code in the address of the page that comes back by itself, for when it didn't load (igor opened over SSH). */
function cameBack(text: string, links: { port: number; state: string }): string | null {
  // browsers leave http:// out, and lines break
  const t = text.replace(/\s+/g, '').replace(/^(?:http:\/\/)?/, 'http://')
  const u = URL.canParse(t) ? new URL(t) : null
  return u?.pathname === '/callback' && u.port === String(links.port) && u.searchParams.get('state') === links.state ? u.searchParams.get('code') : null
}

/** Why Claude Code gave up, for the owner. `pasted`: they brought a code themselves. */
function failure(said: string, pasted: boolean): string {
  if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ENETUNREACH|network|fetch failed/i.test(said)) return 'The computer can’t reach Claude. Check your Mac’s internet connection.'
  if (pasted && /code (?:wasn|was not|is)|expired|\b40[0-4]\b/i.test(said)) return 'Claude didn’t take that code. Start again to get a new one.'
  return AGAIN
}

interface Attempt extends LoginProcess {
  out: string
  /** its errors since the last code went in */
  said: string
  links: ReturnType<typeof parseLinks>
  exited: Promise<number | null>
  relay: Relay | null
  state: 'waiting' | 'finishing'
  expiresAt: string
  timer: NodeJS.Timeout | null
  /** who waits for a pasted code to be taken */
  pasted: { resolve(): void; reject(e: Error): void } | null
}

export class AuthLogin {
  private launching: { ac: AbortController; links: Promise<SignInProgress> } | null = null
  private active: Attempt | null = null
  private failed: SignInProgress | null = null

  constructor(private o: AuthLoginOptions) {}

  current(): SignInProgress | null {
    const a = this.active
    return a ? { here: a.links!.here, elsewhere: a.links!.elsewhere, state: a.state, error: null, expiresAt: a.expiresAt } : this.failed
  }

  busy(): boolean {
    return !!this.active || !!this.launching
  }

  start(): Promise<SignInProgress> {
    if (this.active) return Promise.resolve(this.current()!)
    this.failed = null
    if (!this.launching) {
      const ac = new AbortController()
      const links = this.launch(ac.signal).finally(() => {
        if (this.launching?.ac === ac) this.launching = null
      })
      this.launching = { ac, links }
    }
    return this.launching.links
  }

  submit(text: string): Promise<void> {
    const a = this.active
    if (!a) return Promise.reject(new Error('This sign-in is over. Start again.'))
    if (a.state === 'finishing') return Promise.reject(new Error('Claude is already checking that.'))
    const back = cameBack(text, a.links!)
    if (back)
      return new Promise<void>((resolve, reject) => {
        a.said = ''
        a.pasted = { resolve, reject }
        void this.came(a, back)
      })
    const code = cleanCode(text)
    if (!code) return Promise.reject(new Error(HALF))
    return new Promise<void>((resolve, reject) => {
      a.said = ''
      a.pasted = { resolve, reject }
      this.finishing(a)
      a.child.stdin!.write(`${code}\n`)
    })
  }

  async cancel(): Promise<void> {
    this.failed = null
    this.launching?.ac.abort()
    this.launching = null
    if (this.active) await this.end(this.active, cancelled(), true)
  }

  /** igor stops: also the process of one that was only starting is gone then */
  async stop(): Promise<void> {
    const starting = this.launching?.links
    await this.cancel()
    await starting?.catch(() => {})
  }

  private async launch(signal: AbortSignal): Promise<SignInProgress> {
    for (let left = PORT_TRIES; left > 0; left--) {
      const a = await this.open(signal)
      const links = a.links!
      a.relay = await openRelay({
        port: links.port,
        state: links.state,
        onCode: (code) => this.came(a, code),
        onRefused: (reason) => void this.end(a, new Error(reason === 'access_denied' ? 'You said no on Claude’s page.' : AGAIN)),
      })
      if (signal.aborted || !a.relay) {
        await this.kill(a)
        if (signal.aborted) throw cancelled()
        continue
      }
      this.active = a
      const ms = this.o.timeoutMs ?? LOGIN_TIMEOUT_MS
      a.expiresAt = new Date(Date.now() + ms).toISOString()
      a.timer = setTimeout(() => void this.end(a, new Error('That took too long. Try again.')), ms)
      void a.exited.then((code) => this.ended(a, code))
      this.o.onChange()
      return this.current()!
    }
    throw new Error('Claude’s page can’t come back to igor right now. Try again.')
  }

  /** one run of it, up to its links */
  private async open(signal: AbortSignal): Promise<Attempt> {
    const run = await this.o.spawn(signal).catch((e) => {
      throw signal.aborted ? cancelled() : e
    })
    const { child } = run
    const a: Attempt = {
      ...run,
      out: '',
      said: '',
      links: null,
      exited: new Promise((resolve) => {
        child.once('close', (code) => resolve(code))
        child.once('error', () => resolve(null))
      }),
      relay: null,
      state: 'waiting',
      expiresAt: '',
      timer: null,
      pasted: null,
    }
    child.stdin!.on('error', () => {})
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      a.said = (a.said + d).slice(-OUTPUT_CAP)
      // half a code: it asks again and stays
      if (a.pasted && /full code|copy all/i.test(a.said)) {
        const { reject } = a.pasted
        a.pasted = null
        this.waiting(a)
        reject(new Error(HALF))
      }
    })
    const links = new Promise<void>((resolve) =>
      child.stdout!.setEncoding('utf8').on('data', (d: string) => {
        if (a.links) return
        a.out = (a.out + d).slice(-OUTPUT_CAP)
        a.links = parseLinks(a.out)
        if (a.links) resolve()
      }),
    )
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.o.linksWaitMs ?? LINKS_WAIT_MS)
      signal.addEventListener('abort', () => resolve(), { once: true })
      if (signal.aborted) resolve()
    })
    await Promise.race([links, a.exited, late])
    clearTimeout(timer)
    if (a.links && !signal.aborted) return a
    await this.kill(a)
    if (signal.aborted) throw cancelled()
    log.warn(`Claude Code gave no sign-in links: ${noLinks(a.said || a.out)}`)
    throw new Error('Claude’s sign-in didn’t start. Try again.')
  }

  /** the owner's browser came back with a code */
  private async came(a: Attempt, code: string): Promise<string | null> {
    if (this.active !== a || a.state === 'finishing') return null
    this.finishing(a)
    const { port, state } = a.links!
    try {
      const r = await a.deliver(port, code, state)
      const done = claudeUrl(r.location)
      // Claude Code says the rest itself, by how it ends
      return r.status === 302 && done ? done.href : null
    } catch (e) {
      log.warn(`the answer of Claude's page didn't reach Claude Code: ${noLinks(String((e as Error)?.message ?? e))}`)
      void this.end(a, new Error(AGAIN))
      return null
    }
  }

  private waiting(a: Attempt) {
    a.state = 'waiting'
    clearTimeout(a.timer!)
    a.timer = setTimeout(() => void this.end(a, new Error('That took too long. Try again.')), Math.max(0, Date.parse(a.expiresAt) - Date.now()))
    this.o.onChange()
  }

  private finishing(a: Attempt) {
    a.state = 'finishing'
    clearTimeout(a.timer!)
    a.timer = setTimeout(() => void this.end(a, new Error(AGAIN)), this.o.finishWaitMs ?? FINISH_WAIT_MS)
    this.o.onChange()
  }

  /** Claude Code is done: it worked when it says so and its status does too */
  private async ended(a: Attempt, code: number | null) {
    if (this.active !== a) return
    if (code !== 0) {
      log.info(`Claude's sign-in failed: ${noLinks(a.said) || `exit ${code}`}`)
      return this.end(a, new Error(failure(a.said, !!a.pasted)))
    }
    if (a.state !== 'finishing') this.finishing(a)
    const account = await this.o.confirm().catch((e) => {
      log.warn('could not check the new Claude sign-in', e)
      return null
    })
    // (cancelled, they may have chosen something else by now)
    if (this.active !== a) return
    if (account) this.o.onSignedIn(account)
    await this.end(a, account ? null : new Error(AGAIN))
  }

  private async end(a: Attempt, error: Error | null, forget = false) {
    if (this.active !== a) return
    if (error && !forget) this.failed = { ...this.current()!, state: 'failed', error: error.message }
    this.active = null
    clearTimeout(a.timer!)
    if (error) a.pasted?.reject(error)
    else a.pasted?.resolve()
    this.o.onChange()
    await this.kill(a)
    if (error) this.o.onFailed()
  }

  private async kill(a: Attempt) {
    a.relay?.close()
    const { child } = a
    const running = child.pid !== undefined && child.exitCode === null && child.signalCode === null
    if (!running) return
    await a.kill().catch(() => {})
    try {
      process.kill(-child.pid!, 'SIGKILL')
    } catch {}
  }
}

/** for the log: neither links nor codes */
const noLinks = (s: string) =>
  redactTokens(s)
    .replace(/https?:\S+/g, '…')
    .trim()
    .slice(-300)
