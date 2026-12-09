// "Continue with ChatGPT": igor's own sign-in with OpenAI (OAuth for open-source apps), all of it on the Mac and apart
// from any Codex or ChatGPT login there is. The first sign-in registers igor for that account and gets a client id,
// which later ones reuse. What it earned lives in secrets/chatgpt.json and nowhere else: model calls go through igor's
// relay (chatgpt-relay.ts), which is the only one that asks for the token.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { getRequestListener } from '@hono/node-server'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { paths } from '../config'
import { logger } from '../log'
import type { BrainSignIn, SignInProgress } from './types'

const log = logger('chatgpt')

export const OPENAI_AUTH = 'https://auth.openai.com'
export const OPENAI_API = 'https://api.openai.com/v1'
/** "register me": never saved, never exchanged. The sign-in comes back with the id that counts. */
const NEW_CLIENT = 'dynamic_agent_client'
const ISSUED = /^oaiapp_/
/** using the plan is something the person can leave out on OpenAI's page */
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`
/** registered with the first sign-in: only the port may ever change */
const CALLBACK = '/auth/callback'

const WAIT_MS = 15 * 60_000
const ASK_MS = 30_000
/** a token with less left than this is renewed first */
const MARGIN_MS = 3 * 60_000

const DEAD = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])
const PASSING = new Set(['temporarily_unavailable', 'server_error'])

/** A message for the owner. */
class Told extends Error {}
/** There's no sign-in that works. */
export class SignedOut extends Told {
  constructor() {
    super('ChatGPT is signed out.')
  }
}
/** OpenAI can't be reached or has trouble: nothing is wrong with the sign-in. */
export class Unreachable extends Told {
  constructor() {
    super('Can’t reach ChatGPT right now. Try again in a moment.')
  }
}
/** OpenAI said no, or something that isn't right. */
class Refused extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

interface Registration {
  clientId: string
  /** who it belongs to: a number of theirs, good only for this client id */
  subject: string | null
  /** what it's called here: the email, or a name when there's none */
  email: string | null
  /** shows OpenAI's page who it is the next time; gone after a sign-out, so that another account can be picked */
  idToken: string | null
}

interface Tokens {
  access: string
  refresh: string
  expiresAt: number
  /** OpenAI doesn't want to be asked for new ones before this */
  refreshAfter: number | null
}

interface Saved {
  /** this igor, for OpenAI: made once and kept for good */
  hostId: string | null
  registration: Registration | null
  tokens: Tokens | null
}

interface Attempt {
  /** the registration it uses; null: it makes a new one */
  known: Registration | null
  state: string
  nonce: string
  verifier: string
  redirectUri: string
  url: string
  progress: SignInProgress['state']
  error: string | null
  expiresAt: number
  stop(): void
  over: boolean
  /** set once OpenAI's page came back, by itself or pasted */
  finish: Promise<void> | null
}

/** A server on this Mac's loopback, on any free port. `close` lets what is being answered finish, unless it's `now`. */
export async function listen(fetch: (req: Request) => Promise<Response>): Promise<{ port: number; close(now?: boolean): void }> {
  const server = createServer(getRequestListener(fetch, { overrideGlobalObjects: false }))
  // a model thinks for minutes without a word
  server.requestTimeout = server.timeout = 0
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    close(now) {
      server.close()
      if (now) server.closeAllConnections()
    },
  }
}

const secret = (bytes: number) => randomBytes(bytes).toString('base64url')

/** What OpenAI's page came back with, when it's for this sign-in. */
function answerIn(q: URLSearchParams, state: string): { code: string; clientId: string | null } | { error: string } | null {
  const one = (k: string) => (q.getAll(k).length === 1 ? q.get(k) || null : null)
  if (one('state') !== state) return null
  const [code, error] = [one('code'), one('error')]
  if (!code === !error) return null
  return error ? { error } : { code: code!, clientId: one('client_id') }
}

/** Seconds or an ISO time, OpenAI doesn't say which. */
function timeOf(v: unknown): number | null {
  const t = typeof v === 'number' ? v * 1000 : typeof v === 'string' ? (/^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v)) : NaN
  return Number.isFinite(t) ? t : null
}

export interface ChatgptAuthOptions {
  /** somebody signed in or out, or a sign-in went a step further */
  onChange: () => void
  /** the account in use is another one now, or none */
  onAccount: () => void
  /** a new sign-in is looked at before it counts: why it's no good, or null */
  refusal?: (accessToken: string) => Promise<string | null>
  /** tests: stands in for auth.openai.com */
  issuer?: string
}

export class ChatgptAuth implements BrainSignIn {
  private saved: Saved
  private attempt: Attempt | null = null
  private starting: Promise<void> | null = null
  /** what the next sign-in goes on with, when the last one got this far */
  private retry: { known: Registration; consent?: boolean } | null = null
  /** the saved registration was tried and it didn't work out (another account, say): the next one starts from scratch */
  private tried = false
  /** the API doesn't take the token, however new it is */
  private refused = false
  /** one after the other: a refresh token works once, and what it's traded for has to be saved before anybody asks again */
  private queue: Promise<unknown> = Promise.resolve()
  private stopped = false
  private keys: ReturnType<typeof createRemoteJWKSet> | null = null
  private readonly issuer: string
  private readonly file = path.join(paths.secrets, 'chatgpt.json')

  constructor(private o: ChatgptAuthOptions) {
    this.issuer = o.issuer ?? OPENAI_AUTH
    try {
      this.saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch {
      this.saved = { hostId: null, registration: null, tokens: null }
    }
  }

  // ── who it is ──
  /** whose plan it is; null when nobody is signed in or the sign-in stopped working */
  account(): { clientId: string; label: string } | null {
    const r = this.saved.registration
    if (!r || !this.saved.tokens || this.refused) return null
    return { clientId: r.clientId, label: r.email ?? 'ChatGPT account' }
  }

  /** whose threads Codex can go on with; also while OpenAI doesn't take the sign-in, which may pass */
  get clientId(): string | null {
    return this.saved.registration?.clientId ?? null
  }

  /** it was signed in, and OpenAI ended it */
  ended(): boolean {
    return !this.account() && !!this.saved.registration?.idToken
  }

  // ── the token ──
  /** one that works now, renewed when it's time. `rejected`: the API didn't take that one, so not that one again. */
  async access(rejected?: string): Promise<string> {
    const good = (margin: number) => {
      const t = this.saved.tokens
      return t && t.access !== rejected && t.expiresAt - Date.now() > margin ? t.access : null
    }
    return (
      good(MARGIN_MS) ??
      this.alone(async () => {
        const t = this.saved.tokens
        if (!t) throw new SignedOut()
        const now = good(MARGIN_MS)
        if (now) return now
        if (t.refreshAfter && t.refreshAfter > Date.now()) {
          const still = good(0)
          if (still) return still
          throw t.access === rejected ? new SignedOut() : new Unreachable()
        }
        try {
          await this.renew(t)
        } catch (e) {
          const still = e instanceof Unreachable ? good(0) : null
          if (still) return still
          throw e
        }
        return this.saved.tokens!.access
      })
    )
  }

  /** the API said no to it twice: somebody has to sign in again */
  refuse(token: string) {
    if (this.refused || this.saved.tokens?.access !== token) return
    log.warn('ChatGPT no longer takes the sign-in')
    this.refused = true
    this.o.onChange()
  }

  /** …or it was a passing thing */
  works() {
    if (!this.refused) return
    this.refused = false
    this.o.onChange()
  }

  private async renew(t: Tokens) {
    const { clientId } = this.saved.registration!
    let r: Record<string, unknown>
    try {
      r = await this.ask('token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: t.refresh, resource: OPENAI_API })
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      log.warn(`renewing the ChatGPT sign-in: ${e.message}`)
      // anything else (invalid_client) is no reason to throw a sign-in away
      if (!DEAD.has(e.code)) throw new Unreachable()
      this.save({ ...this.saved, tokens: null })
      this.o.onAccount()
      this.o.onChange()
      throw new SignedOut()
    }
    this.save({ ...this.saved, tokens: tokensFrom(r, t.refresh) })
  }

  // ── signing in ──
  async start(): Promise<SignInProgress> {
    if (this.stopped) throw new Told('igor is stopping. Try again when it’s back.')
    if (!this.attempt || this.attempt.progress === 'failed') {
      this.starting ??= this.begin().finally(() => (this.starting = null))
      await this.starting
    }
    return this.current()!
  }

  private async begin() {
    if (!this.saved.hostId) this.save({ ...this.saved, hostId: `urn:uuid:${randomUUID()}` })
    const retry = this.retry
    this.retry = null
    // while somebody is signed in, it's for another account
    const known = retry?.known ?? (this.account() || this.tried ? null : this.saved.registration)
    if (known && known === this.saved.registration) this.tried = true

    const [state, nonce, verifier] = [secret(32), secret(32), secret(64)]
    const server = await listen((req) => this.cameBack(a, req))
    const redirectUri = `http://127.0.0.1:${server.port}${CALLBACK}`
    const q = new URLSearchParams({
      client_id: known?.clientId ?? NEW_CLIENT,
      ...(known ? {} : { agent_name_hint: 'igor' }),
      ext_agent_host_id: this.saved.hostId!,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES,
      resource: OPENAI_API,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      ...(known?.idToken ? { id_token_hint: known.idToken } : {}),
      ...(known?.idToken && known.email?.includes('@') ? { login_hint: known.email } : {}),
      ...(retry?.consent ? { prompt: 'consent' } : {}),
    })
    const timer = setTimeout(() => !a.finish && this.fail(a, 'That took too long.'), WAIT_MS)
    const a: Attempt = {
      known,
      state,
      nonce,
      verifier,
      redirectUri,
      url: `${this.issuer}/api/accounts/authorize?${q}`,
      progress: 'waiting',
      error: null,
      expiresAt: Date.now() + WAIT_MS,
      over: false,
      finish: null,
      stop() {
        a.over = true
        clearTimeout(timer)
        // (a page that is being answered still gets its answer)
        server.close()
      },
    }
    if (this.stopped) a.stop()
    this.attempt = a
  }

  current(): SignInProgress | null {
    const a = this.attempt
    // the same page either way: elsewhere it ends on an address that doesn't load there, which is what's pasted
    return a && { here: a.url, elsewhere: a.url, state: a.progress, error: a.error, expiresAt: new Date(a.expiresAt).toISOString() }
  }

  /** the address the other browser ended on */
  async submit(text: string): Promise<void> {
    const a = this.attempt
    if (!a || a.progress === 'failed') throw new Told(a?.error ?? 'That sign-in is over. Start again.')
    const said = text.replace(/\s+/g, '').replace(/#.*$/, '')
    const q = new URLSearchParams(said.slice(said.indexOf('?') + 1))
    if (!q.get('state') || (!q.get('code') && !q.get('error'))) throw new Told('That’s not the whole address. Copy all of it.')
    if (q.get('state') !== a.state) throw new Told('That’s from another try. Open ChatGPT’s page again from here.')
    const done = this.finish(a, q)
    if (!done) throw new Told('That’s not the whole address. Copy all of it.')
    await done
  }

  async cancel(): Promise<void> {
    await this.starting?.catch(() => {})
    this.attempt?.stop()
    this.attempt = null
  }

  async signOut(): Promise<void> {
    await this.cancel()
    const was = await this.alone(async () => {
      const { registration: r, tokens: t } = this.saved
      if (!r) return null
      // the registration stays: signing in again is then the same igor for OpenAI, not a second one
      this.save({ ...this.saved, registration: { clientId: r.clientId, subject: r.subject, email: null, idToken: null }, tokens: null })
      this.refused = this.tried = false
      this.retry = null
      this.o.onAccount()
      this.o.onChange()
      return t && { clientId: r.clientId, refresh: t.refresh }
    })
    if (was && !(await this.revoke(was.clientId, was.refresh))) throw new Told('Signed out here, but ChatGPT couldn’t be told. You can also disconnect igor in ChatGPT’s settings.')
  }

  /** The service goes down: what was asked for is still saved. */
  async stop() {
    this.stopped = true
    await this.cancel()
    await this.queue
  }

  /** A browser on this Mac came back from OpenAI's page. Assistants reach this port, too: only the right answer counts. */
  private async cameBack(a: Attempt, req: Request): Promise<Response> {
    const url = new URL(req.url)
    const done = req.method === 'GET' && url.pathname === CALLBACK ? this.finish(a, url.searchParams) : null
    if (!done) return page(400, 'Nothing here', 'Go back to igor and try again.')
    return done.then(
      () => page(200, 'ChatGPT is connected', 'You can close this and go back to igor.'),
      () => page(400, 'That didn’t work', 'Go back to igor and try again.'),
    )
  }

  /** null: that's not an answer to this sign-in, which goes on */
  private finish(a: Attempt, q: URLSearchParams): Promise<void> | null {
    const said = answerIn(q, a.state)
    if (!said) return null
    // the same page loaded again, or pasted after it got here by itself
    if (a.finish) return a.finish
    if (a.over) return null
    a.progress = 'finishing'
    a.finish = this.complete(a, said)
      .then(() => {
        a.stop()
        if (this.attempt === a) this.attempt = null
        this.o.onChange()
      })
      .catch((e) => {
        const why = e instanceof Told ? e.message : 'ChatGPT didn’t finish the sign-in.'
        if (!(e instanceof Told)) log.warn(`ChatGPT sign-in failed: ${e instanceof Refused ? e.message : ((e as { code?: string })?.code ?? (e as Error)?.name)}`)
        this.fail(a, why)
        throw new Told(why)
      })
    a.finish.catch(() => {})
    this.o.onChange()
    return a.finish
  }

  private fail(a: Attempt, why: string) {
    a.stop()
    a.progress = 'failed'
    a.error = why
    this.o.onChange()
  }

  private async complete(a: Attempt, said: NonNullable<ReturnType<typeof answerIn>>) {
    if ('error' in said) {
      if (said.error === 'access_denied') throw new Told('ChatGPT wasn’t connected.')
      throw new Refused(said.error)
    }
    const clientId = a.known?.clientId ?? said.clientId
    if (!clientId || !ISSUED.test(clientId) || (said.clientId && said.clientId !== clientId)) throw new Refused('no client id')
    const known = a.known ?? { clientId, subject: null, email: null, idToken: null }
    // OpenAI has igor registered from here on: trying again goes on with that
    this.retry = { known }

    const r = await this.ask('token', { grant_type: 'authorization_code', client_id: clientId, code: said.code, code_verifier: a.verifier, redirect_uri: a.redirectUri, resource: OPENAI_API })
    const tokens = tokensFrom(r)
    try {
      this.keys ??= createRemoteJWKSet(new URL(`${this.issuer}/.well-known/jwks.json`))
      const { payload } = await jwtVerify(String(r.id_token), this.keys, {
        issuer: this.issuer,
        audience: clientId,
        algorithms: ['RS256'],
        clockTolerance: 5,
        requiredClaims: ['exp', 'sub'],
      })
      if (payload.nonce !== a.nonce) throw new Refused('another nonce')
      if (known.subject && payload.sub !== known.subject) {
        // the registration is the other account's
        this.retry = null
        throw new Told('That’s another ChatGPT account. Try again to use it.')
      }
      const email = typeof payload.email === 'string' && payload.email ? payload.email : typeof payload.name === 'string' && payload.name ? payload.name : null
      const registration = { clientId, subject: payload.sub!, email, idToken: String(r.id_token) }
      if (
        !String(r.scope ?? '')
          .split(' ')
          .includes(PLAN_SCOPE)
      ) {
        this.retry = { known: registration, consent: true }
        throw new Told('igor needs your OK to use your ChatGPT plan.')
      }
      const no = await this.o.refusal?.(tokens.access)
      if (no) {
        // the next try is for another account
        this.retry = null
        this.tried = true
        throw new Told(no)
      }
      await this.alone(async () => {
        if (a.over) throw new Told('That sign-in was cancelled.')
        const before = this.saved
        this.save({ ...before, registration, tokens })
        this.refused = this.tried = false
        this.retry = null
        log.info('signed in to ChatGPT')
        this.o.onAccount()
        if (before.tokens && before.registration && before.registration.clientId !== clientId) void this.revoke(before.registration.clientId, before.tokens.refresh)
      })
    } catch (e) {
      void this.revoke(clientId, tokens.refresh)
      throw e
    }
  }

  // ── OpenAI ──
  private async ask(what: 'token' | 'revoke', form: Record<string, string>, ms = ASK_MS): Promise<Record<string, unknown>> {
    let res: Response
    let body: Record<string, unknown>
    try {
      res = await fetch(`${this.issuer}/api/accounts/oauth/${what}`, { method: 'POST', body: new URLSearchParams(form), redirect: 'error', signal: AbortSignal.timeout(ms) })
      const text = await res.text()
      body = text.startsWith('{') ? JSON.parse(text) : {}
    } catch {
      throw new Unreachable()
    }
    if (res.ok) return body
    const e = body.error as string | { code?: string } | undefined
    const code = (typeof e === 'string' ? e : e?.code) || `HTTP ${res.status}`
    if (res.status === 408 || res.status === 429 || res.status >= 500 || PASSING.has(code)) throw new Unreachable()
    throw new Refused(code)
  }

  /** false: OpenAI didn't say that it's done */
  private async revoke(clientId: string, refresh: string): Promise<boolean> {
    for (const pause of [250, 1_000, 0]) {
      try {
        await this.ask('revoke', { token: refresh, token_type_hint: 'refresh_token', client_id: clientId }, 10_000)
        return true
      } catch (e) {
        if (e instanceof Refused || !pause) log.warn(`could not end a sign-in at OpenAI: ${(e as Error).message}`)
        if (e instanceof Refused) break
        await new Promise((r) => setTimeout(r, pause))
      }
    }
    return false
  }

  private alone<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn)
    this.queue = run.catch(() => {})
    return run
  }

  /** all or nothing: half a file, or the token before this one, would mean signing in again */
  private save(next: Saved) {
    this.saved = next
    const tmp = `${this.file}.new`
    try {
      fs.mkdirSync(paths.secrets, { recursive: true, mode: 0o700 })
      fs.rmSync(tmp, { force: true })
      const fd = fs.openSync(tmp, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, JSON.stringify(next, null, 2))
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, this.file)
    } catch (e) {
      // it works on until igor starts again
      log.error('could not save the ChatGPT sign-in', e)
    }
  }
}

function tokensFrom(r: Record<string, unknown>, refresh?: string): Tokens {
  const next = typeof r.refresh_token === 'string' && r.refresh_token ? r.refresh_token : refresh
  if (typeof r.access_token !== 'string' || !r.access_token || !next || String(r.token_type).toLowerCase() !== 'bearer') throw new Refused('no usable token')
  return { access: r.access_token, refresh: next, expiresAt: Date.now() + (Number(r.expires_in) || 3600) * 1000, refreshAfter: timeOf(r.earliest_refresh_at) }
}

/** What the browser shows at the end. The address had the code in it, so that goes first. */
function page(status: number, title: string, text: string): Response {
  const nonce = secret(16)
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style nonce="${nonce}">:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;padding:24px;box-sizing:border-box;font:15px/1.5 -apple-system,system-ui,sans-serif;background:light-dark(#fff,#111);color:light-dark(#111,#eee)}h1{font-size:22px;font-weight:600;margin:0 0 6px}p{margin:0;opacity:.6}</style>
<h1>${title}</h1><p>${text}</p><script nonce="${nonce}">history.replaceState(null,'',location.pathname)</script></html>`
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      connection: 'close',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    },
  })
}
