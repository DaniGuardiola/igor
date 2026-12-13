// Signing in on a service's own page (OAuth), for connectors that are an MCP server at an address. The SDK does the
// protocol: finding the page, registering igor there, PKCE, the tokens. Here is what's igor's: what the owner sees, the
// way back (or a code to type there, which needs none), where a sign-in is kept, and that parallel calls don't lose it.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  selectClientAuthMethod,
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import { InvalidClientError, InvalidGrantError, OAuthError, ServerError, UnauthorizedClientError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { OAuthTokensSchema, type OAuthClientInformationMixed, type OAuthMetadata, type OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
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
      const query = new URLSearchParams(address.replace(/^[^?]*\?|#.*$/g, ''))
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
    // what the SDK hands over is kept as it is
    clientInformation: () => kept.client,
    saveClientInformation: (client) => void (kept = { ...kept, client }),
    tokens: () => kept.tokens,
    saveTokens: (tokens) => void (kept = { ...kept, tokens }),
    discoveryState: () => kept.discovery,
    saveDiscoveryState: (discovery) => void (kept = { ...kept, discovery }),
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
  const save = () => writePrivateJson(to.file, kept)
  if (oauth.device) {
    kept = { ...kept, ...(await withCode(flow, name, client!.id, options)) }
    return { provider, save }
  }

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
      return { provider, save }
    } catch (e) {
      if (flow.signal.aborted) throw new FlowStopped()
      log.warn(`${name}: signing in failed: ${errMsg(e)}`)
      if (client && (e instanceof InvalidClientError || e instanceof UnauthorizedClientError)) throw new Error(`${name} doesn’t take that client ID and secret.`)
      wrong = e instanceof OAuthError && !(e instanceof ServerError) && e.message ? e.message.slice(0, 200) : `${name} didn’t finish the sign-in.`
    }
  }
}

const Code = z.object({ device_code: z.string(), user_code: z.string(), verification_uri: z.url({ protocol: /^https?$/ }), expires_in: z.number(), interval: z.number().default(5) })

/** The owner types a code on the service's page, and igor asks the service until they did (RFC 8628). */
async function withCode(
  flow: ConnectFlow,
  name: string,
  client_id: string,
  { serverUrl, scope, fetchFn, ...options }: { serverUrl: string; resourceMetadataUrl?: URL; scope?: string; fetchFn: FetchLike },
): Promise<Pick<Kept, 'discovery' | 'tokens'>> {
  const no = (why: unknown): never => {
    if (flow.signal.aborted) throw new FlowStopped()
    log.warn(`${name}: no sign-in with a code: ${errMsg(why)}`)
    throw new Error(`${name} doesn’t let igor sign in.`)
  }
  /** what's wrong is in its `error`, whatever the status; nothing in it: it couldn't be asked */
  const ask = (url: string, more: Record<string, string>): Promise<Record<string, unknown>> =>
    fetchFn(url, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams({ client_id, ...more }) })
      .then(async (r) => (await r.json()) ?? {})
      .catch(() => ({}))

  const discovery = await discoverOAuthServerInfo(serverUrl, { ...options, fetchFn }).catch(no)
  const service = discovery.authorizationServerMetadata as OAuthMetadata | undefined
  // a code that nobody typed in time is followed by another one
  for (;;) {
    const given = await ask(String(service?.device_authorization_endpoint), { ...(scope && { scope }) })
    const code = Code.safeParse(given)
    if (!code.success) return no(given.error ?? code.error)
    const { device_code, user_code, verification_uri, expires_in, interval } = code.data
    flow.you({ title: `Sign in to ${name}`, code: user_code, action: { label: `Open ${name}`, url: verification_uri } })
    const over = Date.now() + expires_in * 1000
    for (let every = interval; ;) {
      await sleep(every * 1000, undefined, { signal: flow.signal }).catch(no)
      const said = await ask(service!.token_endpoint, { device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })
      if (said.access_token) {
        flow.working('Signing in')
        return { discovery, tokens: await OAuthTokensSchema.parseAsync(said).catch(no) }
      }
      if (said.error === 'access_denied') throw new Error(`${name} said no.`)
      // whatever it calls it once the code is over; while it can't be asked, there's no other code to get either
      if (said.error === 'expired_token' || (said.error && Date.now() > over)) break
      if (said.error === 'slow_down') every += 5
      else if (said.error && said.error !== 'authorization_pending') no(said.error)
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
/** by file: calls in parallel all find out at the same time, and most services take a refresh token only once */
const renewing = new Map<string, Promise<void>>()

/** the sign-in that's kept, and the `fetch` to use with it, which renews it; null: there is none */
export function savedProvider(to: SignInTo): { provider: OAuthClientProvider; fetch: typeof fetch } | null {
  const first = readKept(to.file)
  if (!first?.tokens || first.url !== to.url) return null
  const read = () => {
    const kept = readKept(to.file)
    return kept?.at === first.at ? kept : null
  }
  const bearer = () => `Bearer ${read()?.tokens?.access_token}`

  async function renew(): Promise<void> {
    const { client, tokens, discovery } = read() ?? {}
    if (!tokens) return
    let renewed: OAuthTokens | null = null
    if (tokens.refresh_token) {
      let status = 0
      renewed = await refreshAuthorization(discovery!.authorizationServerUrl, {
        metadata: discovery!.authorizationServerMetadata,
        clientInformation: client!,
        refreshToken: tokens.refresh_token,
        resource: discovery!.resourceMetadata?.resource,
        fetchFn: async (url, init) => {
          const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
          status = r.status
          return r
        },
      }).catch((e) => {
        log.warn(`${to.name}: renewing the sign-in failed: ${status} ${e instanceof OAuthError ? e.errorCode : errMsg(e)}`)
        // anything but a clear no says nothing about the sign-in
        if ([200, 400, 401].includes(status) || e instanceof InvalidGrantError || e instanceof UnauthorizedClientError) return null
        throw new Error(`${to.name} couldn’t renew the sign-in. Try again in a moment.`)
      })
    }
    const kept = read()
    if (!kept) return
    writePrivateJson(to.file, { ...kept, tokens: renewed ? { ...tokens, ...renewed } : undefined })
  }

  const request = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    let r = await fetch(url, init)
    if (r.status === 401) {
      await r.body?.cancel()
      const headers = new Headers(init?.headers)
      // unless another call renewed it while this one was on its way
      if (headers.get('authorization') === bearer()) {
        if (!renewing.has(to.file))
          renewing.set(
            to.file,
            renew().finally(() => renewing.delete(to.file)),
          )
        await renewing.get(to.file)
      }
      if (!read()?.tokens) throw new UnauthorizedError()
      headers.set('authorization', bearer())
      r = await fetch(url, { ...init, headers })
    }
    if (r.status !== 401 && extractWWWAuthenticateParams(r).error !== 'insufficient_scope') return r
    await r.body?.cancel()
    throw r.status === 401 ? new UnauthorizedError() : new Error(`The sign-in to ${to.name} doesn’t cover that.`)
  }
  const provider: OAuthClientProvider = {
    tokens: () => read()?.tokens,
    // the SDK would sign in with these, but it never hears a 401
    redirectUrl: undefined,
    clientMetadata: { redirect_uris: [] },
    clientInformation: () => undefined,
    saveTokens() {},
    redirectToAuthorization() {},
    saveCodeVerifier() {},
    codeVerifier: () => '',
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
