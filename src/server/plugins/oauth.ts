// Signing in on a service's own page (OAuth), for connectors that are an MCP server at an address. The SDK does the
// protocol: finding the page, registering igor there, PKCE, the tokens. Here is what's igor's: what the owner sees, the
// way back, where a sign-in is kept, and that parallel calls don't lose it.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { auth, extractWWWAuthenticateParams, selectClientAuthMethod, UnauthorizedError, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import { InvalidClientError, OAuthError, ServerError, UnauthorizedClientError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { OAuthClientInformationMixed, OAuthMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import type { Manifest } from '@shared/plugin'
import { settings } from '../config'
import { errMsg, writePrivateJson } from '../connectors/common'
import { FlowStopped, type ConnectFlow } from '../flow'
import { logger } from '../log'

const log = logger('oauth')

/** The service's page sends the browser here. */
export const BACK_PATH = '/api/connect/back'

export interface SignInTo {
  url: string
  name: string
  /** where the sign-in is kept: ~/.igor/connectors/<id>/oauth.json */
  file: string
  oauth: NonNullable<Manifest['oauth']>
  /** the owner's own (`oauth.own`); none: the project's (`oauth.clientId`), or igor registers itself there */
  client?: { id: string; secret?: string }
}

interface Kept {
  url: string
  /** which sign-in this is: one that's replaced or gone while it's being renewed stays that way */
  at: number
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  discovery?: OAuthDiscoveryState
}

const readKept = (file: string): Kept | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** what the SDK reads and writes, as it hands it over */
const keeping = (read: () => Partial<Kept>, write: (patch: Partial<Kept>) => void) => ({
  clientInformation: () => read().client,
  saveClientInformation: (client: OAuthClientInformationMixed) => write({ client }),
  tokens: () => read().tokens,
  saveTokens: (tokens: OAuthTokens) => write({ tokens }),
  discoveryState: () => read().discovery,
  saveDiscoveryState: (discovery: OAuthDiscoveryState) => write({ discovery }),
})

// ── the way back ──
/** by the random `state` in the page's address */
const waiting = new Map<string, (query: URLSearchParams) => void>()

/** a browser came back from the service's page; false: nobody waits for it (any more) */
export function cameBack(query: URLSearchParams): boolean {
  const state = query.get('state') ?? ''
  const take = waiting.get(state)
  waiting.delete(state)
  take?.(query)
  return !!take
}

/** Shows the page's button until the browser is back. `paste`: from where the owner is it can't come back by itself. */
async function comeBack(flow: ConnectFlow, state: string, page: URL, o: { name: string; paste: boolean; wrong?: string }): Promise<URLSearchParams> {
  const title = `Sign in to ${o.name}`
  const action = { label: `Open ${o.name}`, url: page.href }
  const came = new Promise<URLSearchParams>((resolve, reject) => {
    waiting.set(state, resolve)
    flow.signal.addEventListener('abort', () => reject(new FlowStopped()), { once: true })
  })
  came.catch(() => {}) // `you` and `ask` throw by themselves when it was cancelled already
  const pasted = async () => {
    for (let error = o.wrong; ; error = 'That’s another address.') {
      const fields = [{ key: 'address', label: 'The address it ended on', kind: 'text' as const, placeholder: 'http://localhost…' }]
      const { address } = await flow.ask({ title, detail: 'The last page won’t load. That’s fine: paste its address here.', action, fields, error })
      const query = new URLSearchParams(address.slice(address.indexOf('?') + 1))
      if (query.get('state') === state) return query
    }
  }
  try {
    if (o.paste) return await Promise.race([came, pasted()])
    flow.you(o.wrong ? { title: 'That didn’t work', detail: o.wrong, action } : { title, action })
    return await came
  } finally {
    waiting.delete(state)
  }
}

// ── signing in ──
/** asks, waits, and returns what makes it the sign-in (`save`); until then the old one works */
export async function signIn(flow: ConnectFlow, to: SignInTo): Promise<{ provider: OAuthClientProvider; save(): void }> {
  const { name, oauth } = to
  const client = to.client ?? (oauth.clientId ? { id: oauth.clientId } : null)
  const home = new URL(flow.home)
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(home.hostname)
  const onThisMac = `http://localhost:${here ? home.port : settings().port}${BACK_PATH}`
  // Where the page may send the browser. Some services take no public address; nobody registered the owner's for a client that's there already.
  const backs = here || client ? [onThisMac] : [home.origin + BACK_PATH, onThisMac]

  let kept: Kept = { url: to.url, at: Date.now(), ...(client && { client: { client_id: client.id, client_secret: client.secret } }) }
  let state = ''
  let verifier = ''
  let page: URL | null = null
  const provider: OAuthClientProvider = {
    ...keeping(
      () => kept,
      (patch) => (kept = { ...kept, ...patch }),
    ),
    get redirectUrl() {
      return backs[0]!
    },
    get clientMetadata() {
      const ways = kept.discovery?.authorizationServerMetadata?.token_endpoint_auth_methods_supported
      return {
        client_name: 'igor',
        redirect_uris: [backs[0]!],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: !ways || ways.includes('none') ? 'none' : undefined,
      }
    },
    state: () => (state = randomBytes(32).toString('base64url')),
    saveCodeVerifier: (v) => void (verifier = v),
    codeVerifier: () => verifier,
    redirectToAuthorization: (url) => void (page = url),
    invalidateCredentials: (what) => {
      if (what === 'all' || what === 'tokens') kept = { ...kept, tokens: undefined }
      if (what === 'all' && !client) kept = { ...kept, client: undefined }
    },
  }

  const request = (url: string | URL, init?: RequestInit) => fetch(url, { ...init, signal: AbortSignal.any([flow.signal, AbortSignal.timeout(20_000)]) })
  const about = await whereToSignIn(to.url, request).catch((e) => {
    if (flow.signal.aborted) throw new FlowStopped()
    log.warn(`${name}: ${errMsg(e)}`)
    throw new Error(`Couldn’t reach ${name}.`)
  })
  const options = { serverUrl: to.url, resourceMetadataUrl: about.resourceMetadataUrl, scope: oauth.scope ?? about.scope, fetchFn: request }

  /** the address of its page; the first time igor registers itself there */
  async function open(): Promise<URL> {
    for (;;) {
      try {
        await auth(provider, options)
        for (const [key, value] of Object.entries(oauth.params ?? {})) page!.searchParams.set(key, value)
        return page!
      } catch (e) {
        if (flow.signal.aborted) throw new FlowStopped()
        log.warn(`${name}: no sign-in with ${backs[0]}: ${errMsg(e)}`)
        if (kept.client || backs.length === 1) throw new Error(`${name} doesn’t let igor sign in.`)
        backs.shift()
      }
    }
  }

  for (let wrong: string | undefined; ;) {
    const url = await open()
    const query = await comeBack(flow, state, url, { name, paste: !here && backs[0] === onThisMac, wrong })
    flow.working('Signing in')
    const code = query.get('code')
    if (!code) {
      wrong = query.get('error_description')?.slice(0, 200) || `${name} said no.`
      continue
    }
    try {
      // an answer from another service than the one that was asked
      const [from, asked] = [query.get('iss'), kept.discovery?.authorizationServerMetadata?.issuer]
      if (from && asked && new URL(from).href !== new URL(asked).href) throw new Error(`${from} answered instead of ${asked}`)
      await auth(provider, { ...options, authorizationCode: code })
      return { provider, save: () => writePrivateJson(to.file, kept) }
    } catch (e) {
      if (flow.signal.aborted) throw new FlowStopped()
      log.warn(`${name}: signing in failed: ${errMsg(e)}`)
      if (client && (e instanceof InvalidClientError || e instanceof UnauthorizedClientError)) throw new Error(`${name} doesn’t take that client ID and secret.`)
      wrong = e instanceof OAuthError && !(e instanceof ServerError) && e.message ? e.message.slice(0, 200) : `${name} didn’t finish the sign-in.`
    }
  }
}

/** a service says it when it's asked without a sign-in, unless it keeps to the usual places */
async function whereToSignIn(url: string, request: (url: string, init: RequestInit) => Promise<Response>) {
  const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'igor', version: '0.1.0' } } }
  const r = await request(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(hello) })
  await r.body?.cancel()
  return extractWWWAuthenticateParams(r)
}

// ── using it ──
type Answer = { status: number; headers: Headers; body: string }
/** by refresh token: most services take one only once, and calls in parallel all find out at the same time that they need it */
const renewing = new Map<string, Promise<Answer>>()

async function renewOnce(token: string, ask: () => Promise<Response>): Promise<Response> {
  let going = renewing.get(token)
  if (!going) {
    going = ask()
      .then(async (r) => ({ status: r.status, headers: r.headers, body: await r.text() }))
      // after everybody has it, and has stored what's in it
      .finally(() => setTimeout(() => renewing.delete(token)))
    renewing.set(token, going)
  }
  const { body, ...init } = await going
  return new Response(body, init)
}

/** the sign-in that's kept, and the `fetch` to use with it; null: there is none */
export function savedProvider(to: SignInTo, onSignedOut: () => void): { provider: OAuthClientProvider; fetch: typeof fetch } | null {
  const first = readKept(to.file)
  if (!first?.tokens || first.url !== to.url) return null
  const read = () => {
    const kept = readKept(to.file)
    return kept?.at === first.at ? kept : null
  }
  const write = (patch: Partial<Kept>) => {
    const kept = read()
    if (kept) writePrivateJson(to.file, { ...kept, ...patch })
  }
  /** the service couldn't renew it just now, which says nothing about the sign-in */
  let unwell = false
  const signedOut = (): never => {
    if (unwell) throw new Error(`${to.name} couldn’t renew the sign-in. Try again in a moment.`)
    if (read()?.tokens) {
      write({ tokens: undefined })
      onSignedOut()
    }
    throw new UnauthorizedError()
  }
  const provider: OAuthClientProvider = {
    ...keeping(() => read() ?? {}, write),
    // only ever used to sign in, which doesn't happen here: without one the SDK would ask for tokens in its own name
    redirectUrl: `http://localhost${BACK_PATH}`,
    clientMetadata: { redirect_uris: [] },
    saveCodeVerifier() {},
    codeVerifier: () => '',
    redirectToAuthorization: signedOut,
    invalidateCredentials: () => {
      unwell = false // it said no
      signedOut()
    },
  }

  const request = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const token = init?.body instanceof URLSearchParams && init.body.get('grant_type') === 'refresh_token' && init.body.get('refresh_token')
    if (token) {
      unwell = true
      const r = await renewOnce(token, () => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }))
      unwell = r.status >= 500 || r.status === 429
      return r
    }
    const r = await fetch(url, init)
    if (r.status !== 401) return r
    // another call renewed it while this one was on its way
    const headers = new Headers(init?.headers)
    const now = read()?.tokens && `Bearer ${read()!.tokens!.access_token}`
    if (!now || !headers.get('authorization')?.startsWith('Bearer ') || headers.get('authorization') === now) return r
    await r.body?.cancel()
    headers.set('authorization', now)
    return fetch(url, { ...init, headers })
  }
  return { provider, fetch: request as typeof fetch }
}

/** tell the service that it's over, if it wants to know; gives up after 5 seconds and never throws */
export async function revoke(to: SignInTo): Promise<void> {
  const { client, tokens, discovery } = readKept(to.file) ?? {}
  const service = discovery?.authorizationServerMetadata as OAuthMetadata | undefined
  if (!client || !tokens || !service?.revocation_endpoint) return
  const [kind, token] = tokens.refresh_token ? ['refresh_token', tokens.refresh_token] : ['access_token', tokens.access_token]
  const body = new URLSearchParams({ token, token_type_hint: kind, client_id: client.client_id })
  const headers: Record<string, string> = {}
  const how = selectClientAuthMethod(client, service.revocation_endpoint_auth_methods_supported ?? service.token_endpoint_auth_methods_supported ?? [])
  if (how === 'client_secret_basic') headers.authorization = `Basic ${btoa(`${client.client_id}:${client.client_secret}`)}`
  else if (how === 'client_secret_post') body.set('client_secret', client.client_secret!)
  try {
    const r = await fetch(service.revocation_endpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(5_000) })
    if (!r.ok) log.debug(`${to.name}: revoking answered ${r.status}`)
  } catch (e) {
    log.debug(`${to.name}: revoking failed: ${errMsg(e)}`)
  }
}
