// Signing in on a service's page, against a made-up service: the way back or a code, where it's kept, and calls that share one refresh.
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { FlowStep } from '@shared/types'
import { paths, settings } from '../config'
import { connectorDir, readValues } from '../connectors/common'
import { createConnectors } from '../connectors/connectors'
import { McpConnection } from '../connectors/mcp-client'
import { Flow, FlowStopped } from '../flow'
import { startHttp } from '../http/server'
import type { ConnectorsService } from '../services'
import { makeServices, waitFor } from '../threads/testkit'
import type { ToolContext } from '../tools/types'
import { createCatalogue } from './catalogue'
import { BACK_PATH, cameBack, revoke, savedProvider, signIn, type SignInTo } from './oauth'
import { pack, publisher, tempDir } from './testkit'

const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ── the service ──
const fresh = () => ({
  /** the tokens it takes now */
  access: 'a0',
  refresh: 'r0',
  n: 0,
  /** what came in */
  registered: [] as string[],
  refreshes: 0,
  revoked: [] as string[],
  calls: [] as string[],
  /** how it behaves */
  onlyLocalhost: false,
  registers: true,
  secret: null as string | null,
  tokenEndpoint: 'ok' as 'ok' | 'down' | 'nonsense' | 'blocked' | 'fine',
  /** how long an unauthorized call takes to hear it, one after the other */
  slow401: [] as number[],
  /** the same for the body of that answer, after its first line */
  slowBody: [] as number[],
  /** it wants more than the owner said yes to */
  wantsMore: false,
  /** what it says to who asks whether a code was typed, one after the other; then a token */
  typed: [] as string[],
  /** how long a code lasts, in seconds */
  codeLasts: 900,
  /** codes it gave, and how often it was asked about them */
  given: 0,
  polls: 0,
  /** its tokens end, and can be renewed */
  expiring: true,
  /** everything sent for a code or a token */
  forms: [] as Record<string, string>[],
})
let service = fresh()
/** authorization codes, with what they were made for */
const codes = new Map<string, { challenge: string; back: string }>()
let origin = ''

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, origin)
  let text = ''
  for await (const chunk of req) text += chunk
  const answer = (status: number, body: unknown = null, headers: Record<string, string> = {}) =>
    res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(body === null ? undefined : JSON.stringify(body))
  const metadata = `${origin}/where`
  if (url.pathname === '/where') return answer(200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ['all'] })
  if (url.pathname === '/.well-known/oauth-authorization-server')
    return answer(200, {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      device_authorization_endpoint: `${origin}/device`,
      registration_endpoint: service.registers ? `${origin}/register` : undefined,
      revocation_endpoint: `${origin}/revoke`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
    })
  if (url.pathname === '/register') {
    const back: string = JSON.parse(text).redirect_uris[0]
    if (service.onlyLocalhost && !back.startsWith('http://localhost:')) return answer(400, { error: 'invalid_redirect_uri', error_description: 'Only localhost.' })
    service.registered.push(back)
    return answer(201, { ...JSON.parse(text), client_id: `c${service.registered.length}` })
  }
  if (url.pathname === '/device') {
    service.forms.push(Object.fromEntries(new URLSearchParams(text)))
    const n = ++service.given
    return answer(200, { device_code: `d${n}`, user_code: `WDJB-MJH${n}`, verification_uri: `${origin}/type`, expires_in: service.codeLasts, interval: 0.02 })
  }
  if (url.pathname === '/token') {
    const q = new URLSearchParams(text)
    service.forms.push(Object.fromEntries(q))
    const id = q.get('client_id') ?? Buffer.from(req.headers.authorization!.slice(6), 'base64').toString()
    if (service.secret && id !== `own:${service.secret}`) return answer(401, { error: 'invalid_client', error_description: 'Who?' })
    if (q.get('grant_type') === 'refresh_token') {
      service.refreshes++
      await sleep(30)
      if (service.tokenEndpoint === 'down') return answer(503, { oops: true })
      if (service.tokenEndpoint === 'blocked') return answer(403, { oops: true })
      if (service.tokenEndpoint === 'nonsense') return answer(400, { oops: true })
      // as GitHub says no
      if (service.tokenEndpoint === 'fine') return answer(200, { error: 'bad_refresh_token' })
      if (q.get('refresh_token') !== service.refresh) return answer(400, { error: 'invalid_grant' })
    } else if (q.get('device_code')) {
      service.polls++
      const error = q.get('device_code') === `d${service.given}` ? service.typed.shift() : 'incorrect_device_code'
      if (error === 'down') return answer(503)
      if (error === 'half a token') return answer(200, { access_token: 'a' })
      if (error) return answer(200, { error })
    } else {
      const made = codes.get(q.get('code')!)
      codes.delete(q.get('code')!)
      if (made?.back !== q.get('redirect_uri') || made?.challenge !== createHash('sha256').update(q.get('code_verifier')!).digest('base64url'))
        return answer(400, { error: 'invalid_grant', error_description: 'That code is over.' })
    }
    service.n++
    service.access = `a${service.n}`
    service.refresh = `r${service.n}`
    return answer(200, { access_token: service.access, refresh_token: service.expiring ? service.refresh : undefined, token_type: 'bearer' })
  }
  if (url.pathname === '/revoke') {
    service.revoked.push(new URLSearchParams(text).get('token')!)
    return answer(200)
  }
  if (url.pathname !== '/mcp' || req.method !== 'POST') return answer(405)
  if (req.headers.authorization !== `Bearer ${service.access}`) {
    await sleep(service.slow401.shift() ?? 0)
    const slow = service.slowBody.shift()
    if (!slow) return answer(401, null, { 'www-authenticate': `Bearer resource_metadata="${metadata}", scope="tasks"` })
    res.writeHead(401, { 'www-authenticate': 'Bearer' }).write('who')
    await sleep(slow)
    return res.end('?')
  }
  if (service.wantsMore) return answer(403, null, { 'www-authenticate': 'Bearer error="insufficient_scope", scope="all"' })
  const m = JSON.parse(text)
  if (m.method === 'initialize')
    return answer(200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } })
  if (m.id === undefined) return answer(202)
  if (m.method === 'tools/list') return answer(200, { jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'find', inputSchema: { type: 'object' } }] } })
  service.calls.push(m.params.name)
  answer(200, { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'found' }] } })
})
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

beforeEach(() => {
  service = fresh()
  fs.rmSync(to().file, { force: true })
})
after(() => {
  server.closeAllConnections()
  server.close()
})

// ── igor ──
const HERE = 'http://127.0.0.1:7604'
const AWAY = 'https://igor.example.org'
const to = (over: Partial<SignInTo> = {}): SignInTo => ({ url: `${origin}/mcp`, name: 'Todoist', file: path.join(paths.connectors, 'todoist', 'oauth.json'), oauth: {}, ...over })
const kept = () => JSON.parse(fs.readFileSync(to().file, 'utf8'))

/** the next step the flow shows (other than "busy") */
async function stepAfter(flow: Flow, n = 0): Promise<FlowStep> {
  for (let i = 0; i < 400; i++) {
    if (flow.step && flow.step.n > n && flow.step.kind !== 'working') return flow.step
    await sleep(5)
  }
  throw new Error('no step came')
}

/** what the service's page does with a yes: the address it sends the browser to */
function sayYes(step: FlowStep): URL {
  const asked = new URL(step.action!.url!).searchParams
  const code = `code${Math.random()}`
  codes.set(code, { challenge: asked.get('code_challenge')!, back: asked.get('redirect_uri')! })
  const back = new URL(asked.get('redirect_uri')!)
  back.searchParams.set('code', code)
  back.searchParams.set('state', asked.get('state')!)
  return back
}

async function signedIn(over: Partial<SignInTo> = {}, home = HERE) {
  const flow = new Flow(0, () => {}, home, 1)
  const going = signIn(flow, to(over))
  const back = sayYes(await stepAfter(flow))
  assert.equal(cameBack(back.searchParams), true)
  const got = await going
  got.save()
  return back
}

const connection = (onSignedOut: () => void = () => {}) =>
  new McpConnection({
    id: 'todoist',
    name: 'Todoist',
    launch: () => {
      const saved = savedProvider(to())
      return { transport: 'http', url: to().url, authProvider: saved?.provider, fetch: saved?.fetch }
    },
    requestTimeoutMs: 5_000,
    log: quiet,
    onSignedOut,
  })
const ctx = { signal: new AbortController().signal } as ToolContext
const call = async (c: McpConnection) => {
  const r = await c.callTool('find', {}, ctx)
  return r.isError ? `error: ${(r.content[0] as { text: string }).text}` : (r.content[0] as { text: string }).text
}

test('signing in from this Mac: the page, the way back, and then it works', async () => {
  const flow = new Flow(0, () => {}, HERE, 1)
  const going = signIn(flow, to({ oauth: { params: { access_type: 'offline' } } }))
  const step = await stepAfter(flow)
  assert.deepEqual([step.kind, step.title, step.action!.label, step.fields], ['you', 'Sign in to Todoist', 'Open Todoist', []])
  const page = new URL(step.action!.url!)
  assert.equal(page.origin + page.pathname, `${origin}/authorize`)
  // some services take "localhost" and no other name for this machine
  assert.deepEqual(service.registered, [`http://localhost:7604${BACK_PATH}`])
  assert.deepEqual([page.searchParams.get('scope'), page.searchParams.get('access_type')], ['tasks', 'offline'], 'the scope it asks for itself')

  const back = sayYes(step).searchParams
  assert.equal(cameBack(new URLSearchParams({ code: 'x', state: 'guessed' })), false)
  assert.equal(cameBack(new URLSearchParams({ code: 'x' })), false)
  assert.equal(cameBack(back), true)
  assert.equal(cameBack(back), false, 'a state works once')
  const { save } = await going
  assert.equal(savedProvider(to()), null, 'nothing is kept until it is said')
  save()
  assert.equal(fs.statSync(to().file).mode & 0o777, 0o600)

  const c = connection()
  assert.deepEqual(
    (await c.listTools()).map((t) => t.name),
    ['find'],
  )
  assert.equal(await call(c), 'found')
  await c.stop()
  assert.equal(savedProvider(to({ url: `${origin}/other` })), null, 'a sign-in is for one address')
})

test('the browser is let in without igor’s key, once, and only there', async () => {
  const k = makeServices()
  const igor = await startHttp(k.s, 0)
  const home = `http://localhost:${(igor.address() as AddressInfo).port}`
  const flow = new Flow(0, () => {}, home, 1)
  const going = signIn(flow, to())
  const back = sayYes(await stepAfter(flow))
  assert.equal(back.origin + back.pathname, home + BACK_PATH)
  const visit = (url: string, method = 'GET') => fetch(url, { method, headers: { accept: 'text/html', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } })
  assert.equal((await visit(back.href, 'POST')).status, 401)
  for (const p of ['/api/connect', `${BACK_PATH}/x${back.search}`, '/api/connectors']) assert.equal((await visit(home + p)).status, 401, p)

  const page = await visit(back.href)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /go back to igor/)
  assert.deepEqual([page.headers.get('referrer-policy'), page.headers.get('cache-control')], ['no-referrer', 'no-store'])
  assert.equal((await visit(back.href)).status, 404, 'that page is over')
  await going
  await k.dispose()
  igor.closeAllConnections()
  igor.close()
})

test('the scope in the manifest goes before the one the service asks for', async () => {
  const flow = new Flow(0, () => {}, HERE, 1)
  const going = signIn(flow, to({ oauth: { scope: 'read' } }))
  assert.equal(new URL((await stepAfter(flow)).action!.url!).searchParams.get('scope'), 'read')
  flow.stop()
  await assert.rejects(going, FlowStopped)
})

test('from a public address it comes back there', async () => {
  const flow = new Flow(0, () => {}, AWAY, 1)
  const going = signIn(flow, to())
  const step = await stepAfter(flow)
  assert.equal(step.kind, 'you')
  assert.deepEqual(service.registered, [AWAY + BACK_PATH])
  cameBack(sayYes(step).searchParams)
  await going
})

test('from a public address the service refuses: the address it ended on is pasted', async () => {
  service.onlyLocalhost = true
  const flow = new Flow(0, () => {}, AWAY, 1)
  const going = signIn(flow, to())
  const step = await stepAfter(flow)
  assert.deepEqual(service.registered, [`http://localhost:${settings().port}${BACK_PATH}`])
  assert.deepEqual([step.kind, step.fields.map((f) => f.key)], ['ask', ['address']])
  flow.answer(step.n, { address: 'http://localhost:7420/api/connect/back?code=x&state=y' })
  const again = await stepAfter(flow, step.n)
  assert.equal(again.error, 'That’s another address.')
  assert.equal(again.action!.url, step.action!.url)
  const back = sayYes(again)
  // some services put something after it
  flow.answer(again.n, { address: `${back.href}#_=_` })
  ;(await going).save()
  assert.equal(kept().tokens.access_token, service.access)
  assert.equal(cameBack(back.searchParams), false)
})

test('there, too, the browser may come back by itself', async () => {
  service.onlyLocalhost = true
  const flow = new Flow(0, () => {}, AWAY, 1)
  const going = signIn(flow, to())
  assert.equal(cameBack(sayYes(await stepAfter(flow)).searchParams), true)
  await going
})

test('a no, and a code that is over: it asks again, and says why', async () => {
  const flow = new Flow(0, () => {}, HERE, 1)
  const going = signIn(flow, to())
  const first = await stepAfter(flow)
  const state = new URL(first.action!.url!).searchParams.get('state')!
  cameBack(new URLSearchParams({ error: 'access_denied', state }))
  const second = await stepAfter(flow, first.n)
  assert.deepEqual([second.title, second.detail], ['That didn’t work', 'Todoist said no.'])
  assert.notEqual(new URL(second.action!.url!).searchParams.get('state'), state)

  cameBack(new URLSearchParams({ code: 'old', state: new URL(second.action!.url!).searchParams.get('state')! }))
  const third = await stepAfter(flow, second.n)
  assert.equal(third.detail, 'That code is over.')

  const elsewhere = sayYes(third).searchParams
  elsewhere.set('iss', 'https://other.example.com')
  cameBack(elsewhere)
  const fourth = await stepAfter(flow, third.n)
  assert.equal(fourth.detail, 'Todoist didn’t finish the sign-in.')

  const right = sayYes(fourth).searchParams
  right.set('iss', `${origin}/`)
  cameBack(right)
  await going
  assert.equal(service.registered.length, 1, 'it registers once')
})

test('a client of the owner’s own: always this Mac’s address, and a wrong secret ends it', async () => {
  service.registers = false
  service.secret = 'right'
  for (const secret of ['wrong', 'right']) {
    const flow = new Flow(0, () => {}, AWAY, 1)
    const going = signIn(flow, to({ oauth: { own: true }, client: { id: 'own', secret } }))
    const step = await stepAfter(flow)
    assert.equal(step.kind, 'ask')
    const asked = new URL(step.action!.url!).searchParams
    assert.deepEqual([asked.get('client_id'), asked.get('redirect_uri')], ['own', `http://localhost:${settings().port}${BACK_PATH}`])
    flow.answer(step.n, { address: sayYes(step).href })
    if (secret === 'wrong') await assert.rejects(going, /doesn’t take that client ID and secret/)
    else (await going).save()
  }
  service.access = 'another'
  const c = connection()
  assert.equal(await call(c), 'found', 'it renews with the secret')
  await c.stop()
})

// ── with a code ──
const withCode: Partial<SignInTo> = { oauth: { device: true, clientId: 'app', scope: 'repo read:org' } }

test('a code: shown, asked about until it’s typed, and then it works from anywhere, without a secret', async () => {
  service.typed = ['authorization_pending', 'down', 'authorization_pending']
  const flow = new Flow(0, () => {}, AWAY, 1)
  const going = signIn(flow, to(withCode))
  const { kind, title, code, action } = await stepAfter(flow)
  assert.deepEqual([kind, title, code, action], ['you', 'Sign in to Todoist', 'WDJB-MJH1', { label: 'Open Todoist', url: `${origin}/type` }])
  ;(await going).save()
  assert.deepEqual([service.polls, service.registered], [4, []])
  assert.equal(fs.statSync(to().file).mode & 0o777, 0o600)

  const c = connection()
  assert.equal(await call(c), 'found')
  service.access = 'expired'
  assert.equal(await call(c), 'found')
  assert.equal(kept().tokens.refresh_token, 'r2', 'each is for one use')
  const grant_type = 'urn:ietf:params:oauth:grant-type:device_code'
  assert.deepEqual(service.forms, [
    { client_id: 'app', scope: 'repo read:org' },
    ...Array(4).fill({ client_id: 'app', device_code: 'd1', grant_type }),
    { client_id: 'app', grant_type: 'refresh_token', refresh_token: 'r1', resource: `${origin}/mcp` },
  ])

  service.access = 'expired'
  service.tokenEndpoint = 'fine'
  assert.match(await call(c), /Todoist needs a sign-in/)
  assert.equal(savedProvider(to()), null)
  await c.stop()
})

test('a token that doesn’t end, until it’s taken back', async () => {
  service.expiring = false
  const { save } = await signIn(new Flow(0, () => {}, HERE, 1), to(withCode))
  save()
  const c = connection()
  assert.equal(await call(c), 'found')
  service.access = 'revoked'
  assert.match(await call(c), /Todoist needs a sign-in/)
  assert.equal(service.refreshes, 0)
  await c.stop()
})

test('a code nobody typed in time: there’s another one, whether the service says so or not', async () => {
  service.typed = ['expired_token']
  const flow = new Flow(0, () => {}, HERE, 1)
  const going = signIn(flow, to(withCode))
  const first = await stepAfter(flow)
  const second = await stepAfter(flow, first.n)
  assert.deepEqual([second.kind, second.title, second.code], ['you', first.title, 'WDJB-MJH2'])
  await going

  // the Mac slept past its end, and isn't back on the network yet
  service = { ...fresh(), codeLasts: 0.01, typed: ['down', 'down', 'incorrect_device_code'] }
  await signIn(new Flow(0, () => {}, HERE, 1), to(withCode))
  assert.deepEqual([service.given, service.polls], [2, 4])

  // a yes just before the end isn't lost
  service = { ...fresh(), codeLasts: 0.01 }
  await signIn(new Flow(0, () => {}, HERE, 1), to(withCode))
  assert.equal(service.given, 1)
})

test('a no, an app the service doesn’t know, and a token that isn’t one', async () => {
  for (const [error, said] of [
    ['access_denied', /^Error: Todoist said no\.$/],
    ['device_flow_disabled', /^Error: Todoist doesn’t let igor sign in\.$/],
    ['half a token', /^Error: Todoist doesn’t let igor sign in\.$/],
  ] as const) {
    service.typed = ['authorization_pending', error]
    await assert.rejects(signIn(new Flow(0, () => {}, HERE, 1), to(withCode)), said)
  }
})

test('it asks less often when it’s told to, and not at all once it’s cancelled', async () => {
  for (const [error, polls] of [
    ['slow_down', 1],
    ['authorization_pending', 4],
  ] as const) {
    service = fresh()
    service.typed = Array(100).fill(error)
    const flow = new Flow(0, () => {}, HERE, 1)
    const going = signIn(flow, to(withCode))
    await waitFor(() => service.polls >= polls, 3_000, 'being asked')
    await sleep(error === 'slow_down' ? 150 : 0)
    flow.stop()
    await assert.rejects(going, FlowStopped)
    const before = service.polls
    if (error === 'slow_down') assert.equal(before, 1)
    await sleep(100)
    assert.equal(service.polls, before)
  }
})

test('why it can’t be done at all', async () => {
  const at = (over: Partial<SignInTo>) => signIn(new Flow(0, () => {}, AWAY, 1), to(over))
  await assert.rejects(at({ url: 'http://127.0.0.1:1/mcp' }), /Couldn’t reach Todoist/)
  service.registers = false
  await assert.rejects(at({}), /Todoist doesn’t let igor sign in/)
})

test('cancelled: nobody waits any more, and the old sign-in still works', async () => {
  await signedIn()
  const before = kept()
  const flow = new Flow(0, () => {}, HERE, 1)
  const going = signIn(flow, to())
  const back = sayYes(await stepAfter(flow))
  flow.stop()
  await assert.rejects(going, FlowStopped)
  assert.equal(cameBack(back.searchParams), false)
  assert.deepEqual(kept(), before)
  const c = connection()
  assert.equal(await call(c), 'found')
  await c.stop()
})

test('six calls on an expired sign-in: one refresh, and all of them work', async () => {
  await signedIn()
  const c = connection()
  await c.listTools()
  service.access = 'expired'
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => call(c))), Array(6).fill('found'))
  assert.equal(service.refreshes, 1)
  assert.equal(kept().tokens.refresh_token, service.refresh)
  await c.stop()
})

test('a call that hears late that its token is over takes the new one', async () => {
  await signedIn()
  const c = connection()
  await c.listTools()
  service.access = 'expired'
  service.slow401 = [0, 20, 60, 120]
  assert.deepEqual(await Promise.all(Array.from({ length: 4 }, () => call(c))), Array(4).fill('found'))
  assert.equal(service.refreshes, 1)
  await c.stop()
})

test('an answer that comes in pieces, while another call renews the sign-in', async () => {
  await signedIn()
  const c = connection()
  await c.listTools()
  service.access = 'expired'
  service.slowBody = [0, 31, 32, 33, 34, 35, 60]
  assert.deepEqual(await Promise.all(Array.from({ length: 7 }, () => call(c))), Array(7).fill('found'))
  assert.equal(service.refreshes, 1)
  await c.stop()
})

test('a service that’s down for a moment, or has a guard in front, doesn’t sign anybody out', async () => {
  await signedIn()
  let out = 0
  const c = connection(() => out++)
  await c.listTools()
  service.access = 'expired'
  for (const how of ['down', 'blocked'] as const) {
    service.tokenEndpoint = how
    assert.match(await call(c), /Todoist couldn’t renew the sign-in/)
  }
  assert.equal(out, 0)
  service.tokenEndpoint = 'ok'
  assert.equal(await call(c), 'found')
  await c.stop()
})

test('a tool that needs more than the owner said yes to: only that call fails', async () => {
  await signedIn()
  const { refresh_token: _, ...tokens } = kept().tokens
  fs.writeFileSync(to().file, JSON.stringify({ ...kept(), tokens }))
  let out = 0
  const c = connection(() => out++)
  await c.listTools()
  service.wantsMore = true
  assert.equal(await call(c), 'error: The sign-in to Todoist doesn’t cover that.')
  service.wantsMore = false
  assert.equal(await call(c), 'found')
  assert.equal(out, 0)
  await c.stop()
})

test('signed out by the service: igor hears it, and the assistant is told to ask', async () => {
  for (const how of ['refused', 'nonsense'] as const) {
    await signedIn()
    let out = 0
    const c = connection(() => out++)
    await c.listTools()
    service.access = 'revoked'
    if (how === 'refused') service.refresh = 'revoked'
    else service.tokenEndpoint = 'nonsense'
    const said = await Promise.all([call(c), call(c)])
    assert.deepEqual(said, Array(2).fill('error: Todoist needs a sign-in. Ask the owner to sign in again.'))
    assert.equal(out, 2)
    assert.equal(savedProvider(to()), null)
    await c.stop()
    service = fresh()
  }
})

test('renewing the old sign-in doesn’t touch a new one, or one that’s gone', async () => {
  await signedIn()
  const c = connection()
  await c.listTools()
  service.access = 'expired'
  const late = call(c)
  await sleep(10)
  const now = { ...kept(), at: 1, tokens: { access_token: 'new', token_type: 'bearer' } }
  fs.writeFileSync(to().file, JSON.stringify(now))
  await late
  assert.deepEqual(kept(), now)
  fs.rmSync(to().file)
  await call(c)
  assert.equal(fs.existsSync(to().file), false)
  await c.stop()
})

test('revoking tells the service, and is fine without a sign-in', async () => {
  await revoke(to())
  await signedIn()
  await revoke(to())
  assert.deepEqual(service.revoked, [service.refresh])
})

// ── as a connector ──
/** answers what connecting asks, and says yes on the service's page, until it's connected */
async function connect(c: ConnectorsService, id: string, answers: Record<string, string> = {}) {
  await c.connect(id, HERE)
  for (let n = 0; ; await sleep(5)) {
    const step = (await c.detail(id))!.link!.step
    if (!step) return
    if (step.n === n || step.kind === 'working') continue
    n = step.n
    if (step.kind === 'ask') await c.answerConnect(id, n, answers)
    else if (step.code) continue
    else if (step.kind === 'you') cameBack(sayYes(step).searchParams)
    else throw new Error(step.title)
  }
}
const find = async (c: ConnectorsService, id: string) => {
  const tool = (await c.tools([id])).find((t) => t.name === `${id}_find`)
  return tool && (await tool.run({}, ctx)).content
}

test('a plugin whose server one signs in to: signed in, signed out, in again, gone', async (t) => {
  const hub = await publisher()
  const todoist = { id: 'todoist', name: 'Todoist', hosts: undefined, server: { url: '{address}/mcp' }, oauth: {}, fields: { address: { label: 'Address' } }, tools: { find: 'read' } }
  hub.publish(1, [[pack(todoist, { 'index.ts': null }), null]])
  const catalogue = createCatalogue({ base: hub.url, own: { app: tempDir() } })
  await catalogue.refresh()
  const k = makeServices()
  const c = createConnectors(k.s, catalogue)
  t.after(async () => {
    await c.stop()
    await k.dispose()
    hub.close()
  })
  await connect(c, 'todoist', { address: origin })
  assert.deepEqual([(await c.get('todoist'))!.state, kept().tokens.access_token], ['ready', service.access])
  assert.deepEqual(await find(c, 'todoist'), [{ type: 'text', text: 'found' }])

  const [tool] = await c.tools(['todoist'])
  service.access = service.refresh = 'revoked'
  assert.match(JSON.stringify(await tool.run({}, ctx)), /Todoist needs a sign-in\. Ask the owner/)
  const out = (await c.get('todoist'))!
  assert.deepEqual([out.state, out.stateDetail, out.link!.fix], ['needs_setup', 'Signed out of Todoist.', { kind: 'connect', label: 'Sign in again' }])
  assert.equal((await c.check('todoist')).state, 'needs_setup')

  await connect(c, 'todoist', { address: origin })
  assert.deepEqual(await find(c, 'todoist'), [{ type: 'text', text: 'found' }])
  await c.disconnect('todoist')
  assert.deepEqual([service.revoked, fs.existsSync(to().file)], [[service.refresh], false])
})

test('one that wanted a token and now has a sign-in: after a yes it asks to sign in, and the token isn’t kept', async (t) => {
  const hub = await publisher()
  const address = { label: 'Address' }
  const notes = { id: 'todoist', name: 'Todoist', hosts: undefined, tools: { find: 'read' }, server: { url: '{address}/mcp' }, fields: { address } }
  const before = { ...notes, server: { ...notes.server, headers: { Authorization: 'Bearer {token}' } }, fields: { address, token: { label: 'Token', kind: 'secret' } } }
  hub.publish(1, [[pack(before, { 'index.ts': null }), null]])
  const catalogue = createCatalogue({ base: hub.url, own: { app: tempDir() } })
  await catalogue.refresh()
  const k = makeServices()
  const c = createConnectors(k.s, catalogue)
  t.after(async () => {
    await c.disconnect('todoist')
    await c.stop()
    await k.dispose()
    hub.close()
  })
  await c.start()
  await connect(c, 'todoist', { address: origin, token: service.access })
  assert.deepEqual(await find(c, 'todoist'), [{ type: 'text', text: 'found' }])

  hub.publish(2, [[pack({ ...notes, version: '1.1.0', ...withCode }, { 'index.ts': null }), null]])
  await catalogue.refresh(true)
  assert.deepEqual((await c.get('todoist'))!.update, ['Asks you to sign in'])
  assert.deepEqual(await find(c, 'todoist'), [{ type: 'text', text: 'found' }], 'until then it goes on')
  const now = await c.takeUpdate('todoist', ['Asks you to sign in'])
  assert.deepEqual([now.state, now.stateDetail, now.link!.fix?.label], ['needs_setup', 'Signed out of Todoist.', 'Sign in again'])

  await connect(c, 'todoist', { address: origin })
  assert.equal((await c.get('todoist'))!.state, 'ready')
  assert.deepEqual(await find(c, 'todoist'), [{ type: 'text', text: 'found' }])
  assert.deepEqual(readValues('todoist'), { address: origin })
})

test('the owner’s own, by its address: it says when it wants a sign-in', async (t) => {
  const k = makeServices()
  const c = createConnectors(k.s)
  t.after(async () => {
    await c.stop()
    await k.dispose()
  })
  const at = (headers: Record<string, string>) => c.test({ transport: { kind: 'url', url: `${origin}/mcp`, headers } })
  assert.deepEqual([(await at({})).signIn, (await at({ Authorization: 'Bearer wrong' })).signIn], [true, false])
  const made = await c.create({ name: 'Notes', transport: { kind: 'url', url: `${origin}/mcp`, headers: {} } })
  assert.deepEqual([made.state, made.stateDetail, made.link!.fix, made.custom], ['needs_setup', 'Notes wants you to sign in.', { kind: 'connect', label: 'Sign in' }, true])
  await connect(c, 'notes')
  assert.equal((await c.get('notes'))!.state, 'ready')
  assert.deepEqual(await find(c, 'notes'), [{ type: 'text', text: 'found' }])
  await assert.rejects(c.disconnect('notes'), /remove it instead/)

  const file = path.join(connectorDir('notes'), 'oauth.json')
  await c.update('notes', { transport: { kind: 'url', url: `${origin}/mcp`, headers: { 'X-Team': 'a' } } })
  assert.ok(fs.existsSync(file), 'the same address keeps it')
  await c.update('notes', { transport: { kind: 'url', url: `${origin}/other`, headers: {} } })
  assert.equal(fs.existsSync(file), false)

  await c.update('notes', { transport: { kind: 'url', url: `${origin}/mcp`, headers: { authorization: 'Bearer wrong' } } })
  const wrong = await c.check('notes')
  assert.deepEqual([wrong.state, wrong.stateDetail, wrong.link], ['error', 'Notes doesn’t let igor in. Look at its headers.', undefined])

  await c.update('notes', { transport: { kind: 'url', url: `${origin}/mcp`, headers: {} } })
  await connect(c, 'notes')
  await c.remove('notes')
  await waitFor(() => service.revoked.length > 0, 3_000, 'the service to know')
  assert.equal(fs.existsSync(connectorDir('notes')), false)
})
