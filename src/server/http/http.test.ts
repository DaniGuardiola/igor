import { makeServices, sleep, testHome, waitFor } from '../threads/testkit'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import http, { type Server } from 'node:http'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { bus, type AppEvent } from '../bus'
import { getDb, kvGet } from '../db'
import { createScheduler } from '../scheduler/scheduler'
import { paths, settings, updateSettings, writeSecret } from '../config'
import { createApp, startHttp } from './server'
import { startLocalView, viewFor, viewUrlFor } from './view'
import { createAccessVerifier, localKey, type AccessVerifier } from './auth'
import { noKeyError, unauthorizedPage } from './unauthorized'
import { signInLink, takeCode } from './sign-in-link'
import { openStreams } from './sse'
import { pushKey } from '../push'
import type { Agent, AgentUpdates, Message, ThreadEvent } from '@shared/types'
import { HarnessError, type Harness } from '../brains/harness'

const TEAM = 'https://team.example.cloudflareaccess.com'
const AUD = 'test-aud'
let k: ReturnType<typeof makeServices>
let server: Server
let base = ''
let signToken: (aud?: string, who?: Record<string, string>) => Promise<string>
let verifier: AccessVerifier
let keys: ReturnType<typeof createLocalJWKSet>
/** the local key (~/.igor/secrets/local-key in the test home): how local callers get in */
const KEY = localKey()
const K = { 'x-igor-key': KEY }
const VIEW = 'igor-computer.example.org'

// deployment settings (empty by default): the public host and the live view's own host
updateSettings({
  publicUrl: 'https://igor.example.org',
  computer: { ...settings().computer, viewOrigin: `https://${VIEW}` },
})

before(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  keys = createLocalJWKSet({ keys: [jwk] })
  signToken = (aud = AUD, who = { email: 'owner@example.com' }) =>
    new SignJWT(who).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(TEAM).setAudience(aud).setIssuedAt().setExpirationTime('5m').sign(privateKey)
  k = makeServices({ brain: { chunkDelayMs: 2 } })
  verifier = createAccessVerifier({ teamDomain: TEAM, aud: AUD, jwks: keys })
  server = await startHttp(k.s, 0, { verifier })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  await k.dispose()
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

/** JSON request via node:http (fetch can't set Host). Sends the local key unless `'x-igor-key': ''`. */
const api = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; json: any; text: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined
    const h: Record<string, string> = { ...K, ...headers }
    if (!h['x-igor-key']) delete h['x-igor-key']
    const req = http.request(base + p, { method, headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}), ...h } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (d) => (text += d))
      res.on('end', () => {
        let json: any = null
        try {
          json = JSON.parse(text)
        } catch {}
        resolve({ status: res.statusCode ?? 0, json, text, headers: res.headers })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })

/** Read SSE frames until `until` returns true or the timeout passes. */
async function readSse(p: string, until: (frames: { event: string; data: any; id?: string }[]) => boolean, headers: Record<string, string> = {}) {
  const ac = new AbortController()
  const res = await fetch(base + p, { headers: { ...K, ...headers }, signal: ac.signal })
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const frames: { event: string; data: any; id?: string }[] = []
  const timer = setTimeout(() => ac.abort(), 5000)
  try {
    while (!until(frames)) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const f: { event: string; data: any; id?: string } = { event: 'message', data: null }
        const data: string[] = []
        for (const line of raw.split('\n')) {
          if (line.startsWith('event: ')) f.event = line.slice(7)
          else if (line.startsWith('data: ')) data.push(line.slice(6))
          else if (line.startsWith('id: ')) f.id = line.slice(4)
        }
        if (!data.length) continue
        f.data = JSON.parse(data.join('\n'))
        frames.push(f)
      }
    }
  } finally {
    clearTimeout(timer)
    ac.abort()
  }
  return frames
}

const listeners = (threadId: string) => (bus as any).ee.listenerCount(`thread:${threadId}`) as number

const NOKEY = { 'x-igor-key': '' }

/** Send a WebSocket upgrade; resolves with the HTTP status, or -1 when the socket is just closed. */
const upgrade = (p: string, headers: Record<string, string> = {}, at = base) =>
  new Promise<number>((resolve) => {
    const req = http.request(at + p, {
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    })
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('upgrade', (_res, socket) => {
      socket.destroy()
      resolve(101)
    })
    req.on('error', () => resolve(-1))
    req.end()
  })

test('local requests need the local key; remote ones a valid Access token', async () => {
  assert.equal((await api('GET', '/api/agents')).status, 200)
  assert.equal((await api('GET', '/api/agents', undefined, { cookie: `a=b; igor_key=${encodeURIComponent(KEY)}`, ...NOKEY })).status, 200)
  // being on this Mac proves nothing: the computer container reaches 127.0.0.1 and can send any Host
  for (const host of [undefined, 'localhost', 'localhost:7420', '127.0.0.1']) {
    const r = await api('GET', '/api/agents', undefined, { ...NOKEY, ...(host ? { host } : {}) })
    assert.equal(r.status, 401, `Host ${host}`)
  }
  assert.equal((await api('GET', '/api/agents', undefined, { 'x-igor-key': 'wrong' })).status, 401)
  assert.equal((await api('GET', '/api/agents', undefined, { cookie: 'igor_key=wrong', ...NOKEY })).status, 401)
  assert.equal((await api('POST', '/api/approvals/x', { approved: true }, NOKEY)).status, 401)
  assert.equal((await api('PATCH', '/api/connectors/mail', { enabled: true }, { host: 'localhost', ...NOKEY })).status, 401)
  assert.equal((await api('GET', '/', undefined, NOKEY)).status, 401)
  assert.equal(fs.statSync(path.join(testHome, 'secrets', 'local-key')).mode & 0o777, 0o600)
  const remote = { host: 'igor.example.org', ...NOKEY }
  const r1 = await api('GET', '/api/agents', undefined, remote)
  assert.equal(r1.status, 401)
  assert.match(r1.json.error, /Cloudflare Access/)
  assert.equal(r1.json.code, 'sign-in', 'how an app knows that it is igor who says no')
  assert.equal((await api('GET', '/api/agents', undefined, { ...remote, 'cf-access-jwt-assertion': await signToken() })).status, 200)
  assert.equal((await api('GET', '/api/agents', undefined, { ...remote, cookie: `a=b; CF_Authorization=${await signToken()}` })).status, 200)
  assert.equal((await api('GET', '/api/agents', undefined, { ...remote, 'cf-access-jwt-assertion': await signToken('other') })).status, 401)
  assert.equal((await api('GET', '/api/agents', undefined, { ...remote, 'cf-access-jwt-assertion': 'garbage' })).status, 401)
  assert.equal((await api('GET', '/api/agents', undefined, { 'cf-ray': 'abc', ...NOKEY })).status, 401)
  assert.equal((await api('GET', '/', undefined, remote)).status, 401)
})

test('no answer of the API, and no picture, leads somewhere else: the phone would take its sign-in along', async () => {
  const paths = createApp(k.s, { verifier }).routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes('*'))
  assert.ok(paths.length > 40)
  for (const headers of [K, {}])
    for (const path of [...paths.map((r) => r.path.replace(/:\w+(\{.*?\})?/g, 'x')), '/avatars/x/y.svg', '/avatars/']) {
      const res = await fetch(base + path, { headers, redirect: 'manual' })
      await res.body?.cancel()
      assert.ok(res.status < 300 || res.status >= 400, `${path}: ${res.status}`)
    }
})

test('no route of the API answers without a sign-in, but for the ways back from somebody else’s page', async () => {
  const back = ['GET /api/connect/back', 'GET /api/matrix/setup/back/:key']
  const routes = createApp(k.s, { verifier }).routes.filter((r) => r.path.startsWith('/api/') && !r.path.includes('*'))
  assert.ok(routes.length > 100)
  for (const { method, path } of routes) {
    const [open, at] = [back.includes(`${method} ${path}`), path.replace(/:\w+(\{.*?\})?/g, 'x')]
    for (const host of ['localhost:7420', 'igor.example.org']) {
      const { status } = await api(method === 'ALL' ? 'POST' : method, at, undefined, { host, ...NOKEY })
      if (open) assert.notEqual(status, 401, `${method} ${path}`)
      else assert.equal(status, 401, `${method} ${path}`)
    }
  }
  for (const route of back)
    assert.ok(
      routes.some((r) => `${r.method} ${r.path}` === route),
      route,
    )
})

test('no request is kept in memory without end', async () => {
  const picture = (bytes: number) => api('PATCH', '/api/agents/nope', { avatar: `data:image/png;base64,${'A'.repeat(bytes)}` })
  assert.equal((await picture(7_000_000)).status, 404, 'a picture fits')
  assert.equal((await picture(10_000_000)).status, 413)
  assert.equal((await api('PUT', '/api/memory/file', { path: 'shared/x.md', content: '', was: 'x'.repeat(10_000_000) })).status, 413)
})

test('a service token is nobody: Access lets it through, igor doesn’t', async () => {
  // what Access signs for one: the token's name instead of an email
  const whos: Record<string, string>[] = [{ common_name: 'phones.access' }, { common_name: 'phones.access', email: '' }]
  for (const who of whos) {
    const token = await signToken(AUD, who)
    const ways: Record<string, string>[] = [{ 'cf-access-jwt-assertion': token }, { cookie: `CF_Authorization=${token}` }]
    for (const signed of ways) {
      assert.equal((await api('GET', '/api/agents', undefined, { host: 'igor.example.org', ...NOKEY, ...signed })).status, 401)
      assert.equal((await api('GET', '/computer/', undefined, { host: VIEW, ...NOKEY, ...signed })).status, 401)
      assert.equal(await upgrade('/computer/websockets', { host: VIEW, ...signed }), 401)
      assert.equal(await upgrade('/api/computer/terminal', { host: 'igor.example.org', ...signed }), 401)
    }
  }
})

test('a sign-in link gives a browser on this Mac its cookie, once, and nobody else anything', async () => {
  const link = async () => new URL((await api('POST', '/api/service/sign-in-link')).json.url)
  const url = await link()
  assert.doesNotMatch(url.href, new RegExp(KEY), 'the key is never in an address')
  const here = { host: 'localhost:7420', ...NOKEY }
  // not through the tunnel: the code would work for a stranger
  const tunnel = await api('GET', url.pathname + url.search, undefined, { host: 'igor.example.org', ...NOKEY })
  assert.equal(tunnel.status, 401)
  assert.equal(tunnel.headers['set-cookie'], undefined)
  const r = await api('GET', url.pathname + url.search, undefined, here)
  assert.equal(r.status, 302)
  assert.equal(r.headers.location, '/')
  const cookie = r.headers['set-cookie']![0]
  assert.match(cookie, /^igor_key=.*HttpOnly.*SameSite=Strict/)
  assert.equal((await api('GET', '/api/agents', undefined, { cookie: cookie.split(';')[0], ...NOKEY })).status, 200)
  // used, made up, too late
  assert.equal((await api('GET', url.pathname + url.search, undefined, here)).status, 401)
  assert.equal((await api('GET', '/?code=wrong', undefined, here)).status, 401)
  assert.equal((await api('GET', `/?key=${encodeURIComponent(KEY)}`, undefined, here)).status, 401)
  const late = new URL(signInLink(Date.now() - 61_000)).searchParams.get('code')!
  assert.equal(takeCode(late), false)
  // somebody who is in already just goes on (the link was opened twice)
  assert.equal((await api('GET', url.pathname + url.search, undefined, { host: 'localhost:7420' })).headers.location, '/')
})

test('the recovery key is shown again only on this Mac', async () => {
  assert.equal((await api('POST', '/api/backups/key')).status, 404)
  writeSecret('backup-key', 'K7QM-2XPA-9RDT-HW4C-0VBN-83JE')
  try {
    assert.deepEqual((await api('POST', '/api/backups/key')).json, { key: 'K7QM-2XPA-9RDT-HW4C-0VBN-83JE' })
    assert.deepEqual((await api('POST', '/api/backups/key', undefined, { host: 'localhost:7420' })).json, { key: 'K7QM-2XPA-9RDT-HW4C-0VBN-83JE' })
    const away: Record<string, string>[] = [
      { host: 'igor.example.org', ...NOKEY, 'cf-access-jwt-assertion': await signToken() },
      { host: 'localhost:7420', 'cf-ray': 'abc' },
      { host: 'igor.example.org' },
    ]
    for (const headers of away) {
      const r = await api('POST', '/api/backups/key', undefined, headers)
      assert.equal(r.status, 403)
      assert.doesNotMatch(r.text, /K7QM/)
    }
    assert.equal((await api('GET', '/api/backups/key')).status, 404, 'not by a link')
  } finally {
    fs.rmSync(path.join(paths.secrets, 'backup-key'), { force: true })
  }
})

test('the live view host serves only the live view, behind Access', async () => {
  const view = { host: VIEW, ...NOKEY }
  const token = await signToken()
  // no Access token: nothing, not even with the local key
  assert.equal((await api('GET', '/computer/', undefined, view)).status, 401)
  assert.equal((await api('GET', '/computer/', undefined, { host: VIEW })).status, 401)
  assert.equal((await api('GET', '/api/agents', undefined, { host: VIEW })).status, 401)
  const signed = { ...view, 'cf-access-jwt-assertion': token }
  assert.equal((await api('GET', '/computer/', undefined, signed)).status, 503, 'proxied to the (stub) computer')
  assert.equal((await api('GET', '/computer/', undefined, { ...view, cookie: `CF_Authorization=${token}` })).status, 503)
  const root = await api('GET', '/', undefined, signed)
  assert.equal(root.status, 302)
  assert.equal(root.headers.location, '/computer/')
  // nothing of igor there
  for (const p of ['/api/agents', '/agents/juniper', '/avatars/x.png', '/assets/index.js', '/nope/abc']) {
    const r = await api('GET', p, undefined, signed)
    assert.equal(r.status, 404, p)
  }
  assert.equal((await api('POST', '/api/agents', { name: 'X' }, signed)).status, 404)
  assert.equal((await api('POST', '/computer/x', {}, { ...signed, origin: 'https://evil.example' })).status, 403)
  // its page says whether it can read the sign-in, for Settings (web-access.ts)
  assert.equal((await api('POST', '/sign-in', { readable: true }, view)).status, 401)
  assert.equal((await api('POST', '/sign-in', { readable: true }, signed)).status, 204)
  assert.equal(kvGet('web-access.screen-reads'), true)
})

test('with an application of its own, each address takes only its own sign-in', async () => {
  const other = 'view-aud'
  const apart = createApp(k.s, { verifier: createAccessVerifier({ teamDomain: TEAM, aud: AUD, viewAud: other, jwks: keys }) })
  const ask = async (host: string, path: string, aud: string) => (await apart.request(`http://${host}${path}`, { headers: { host, 'cf-access-jwt-assertion': await signToken(aud) } })).status
  assert.equal(await ask('igor.example.org', '/api/agents', AUD), 200)
  assert.equal(await ask('igor.example.org', '/api/agents', other), 401)
  assert.equal(await ask(VIEW, '/computer/', other), 503, 'proxied to the (stub) computer')
  assert.equal(await ask(VIEW, '/computer/', AUD), 401)
})

test('the live view is not served on igor’s host', async () => {
  const token = await signToken()
  assert.equal((await api('GET', '/computer/', undefined, { host: 'igor.example.org', ...NOKEY, 'cf-access-jwt-assertion': token })).status, 404)
  assert.equal((await api('GET', '/computer/', undefined, { host: 'localhost:7420' })).status, 404)
  assert.equal((await api('GET', '/computer/vnc.html')).status, 404)
  // exact /computer is the web app's Computer page
  assert.equal((await api('GET', '/computer', undefined, { host: 'igor.example.org', ...NOKEY, 'cf-access-jwt-assertion': token })).status, 200)
})

test('on this Mac the live view has a port of its own, with the local key', async () => {
  const from = (host: string) => (name: string) => (name === 'host' ? host : undefined)
  const view = (await startLocalView(k.s, 0))!
  const port = (view.address() as AddressInfo).port
  const get = async (p: string, headers: Record<string, string> = {}) => (await fetch(`http://127.0.0.1:${port}${p}`, { headers, redirect: 'manual' })).status
  try {
    const cookie = `igor_key=${encodeURIComponent(KEY)}`
    assert.equal(await get('/computer/', { cookie }), 503, 'proxied to the (stub) computer')
    assert.equal(await get('/computer/'), 401)
    assert.equal(await get('/computer/', { cookie: 'igor_key=wrong' }), 401)
    // a page on that port can add a cookie of the same name: the real one still counts
    assert.equal(await get('/computer/', { cookie: `igor_key=tossed; ${cookie}` }), 503)
    assert.equal(await get('/computer/', { cookie, 'cf-ray': 'x' }), 401, 'not through the tunnel')
    for (const p of ['/api/agents', '/nope/abc', '/settings']) assert.equal(await get(p, { cookie }), 404, p)
    // the socket has the keyboard and the mouse
    const socket = (headers: Record<string, string>) => upgrade('/computer/websockets', headers, `http://127.0.0.1:${port}`)
    assert.equal(await socket({}), 401)
    assert.equal(await socket({ cookie: 'igor_key=wrong' }), 401)
    assert.equal(await socket({ cookie, 'cf-ray': 'x' }), 401)
    assert.equal(await socket({ cookie, host: VIEW }), 401)
    assert.equal(await socket({ cookie }), -1, 'handed to the computer (the stub closes it)')

    // the app embeds it from where the browser is
    const st = (host: string, extra = {}) => api('GET', '/api/computer', undefined, { host, ...extra }).then((r) => r.json.viewUrl)
    assert.equal(await st('localhost:7420'), `http://localhost:${port}/computer/`)
    assert.equal(await st('igor.example.org', { ...NOKEY, 'cf-access-jwt-assertion': await signToken() }), `https://${VIEW}/computer/`)
    assert.equal(viewFor(from('localhost:7420')).noView, null)

    // a taken port costs the Screen tab, not igor
    assert.equal(await startLocalView(k.s, port), null)
  } finally {
    view.closeAllConnections()
    await new Promise((r) => view.close(r))
  }
  updateSettings({ computer: { viewOrigin: '' } })
  assert.equal(
    viewUrlFor(() => 'localhost:7420'),
    null,
    'nothing to embed, instead of a page that is not there',
  )
  assert.equal(viewFor(from('localhost:7420')).noView, 'port')
  assert.equal(viewFor(from('igor.example.org')).noView, 'address')
  updateSettings({ computer: { viewOrigin: `https://${VIEW}` } })
})

test('a browser without the key is told how to get in', async () => {
  const html = { accept: 'text/html,*/*', ...NOKEY }
  const local = await api('GET', '/settings?x=1', undefined, { ...html, host: 'localhost:7420' })
  assert.equal(local.status, 401)
  assert.match(local.text, /bun igor open/)
  const ip = await api('GET', '/settings?x=1', undefined, { ...html, host: '127.0.0.1:7420' })
  assert.equal(ip.status, 302)
  assert.equal(ip.headers.location, 'http://localhost:7420/settings?x=1')
  const remote = await api('GET', '/', undefined, { ...html, host: 'igor.example.org' })
  assert.equal(remote.status, 401)
  assert.doesNotMatch(remote.text, /bun igor/)
  // in the app nobody has a folder to run bun in
  assert.match(await unauthorizedPage(true, true).text(), /Open in Browser/)
  assert.match((await unauthorizedPage(true, true, true).text()) + noKeyError(true, true), /igor open --browser.*igor open --browser/s)
  assert.doesNotMatch((await unauthorizedPage(true, true, false).text()) + noKeyError(true, false), /igor open/, 'nobody without the command is told to run it')
  assert.doesNotMatch((await unauthorizedPage(true, true).text()) + noKeyError(true), /bun igor/)
})

test('pages of other origins get nothing with the owner’s cookies, and can’t frame igor', async () => {
  for (const site of ['same-site', 'cross-site']) {
    assert.equal((await api('GET', '/api/agents', undefined, { 'sec-fetch-site': site, 'sec-fetch-mode': 'no-cors' })).status, 403)
    assert.equal((await api('GET', '/api/agents', undefined, { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate' })).status, 200, 'a link')
    assert.equal((await api('GET', '/api/agents', undefined, { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).status, 200)
    for (const dest of ['iframe', 'embed', 'object'])
      assert.equal((await api('GET', '/api/agents', undefined, { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': dest })).status, 403, dest)
  }
  assert.equal((await api('GET', '/api/agents', undefined, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })).status, 200)
})

test('live view WebSockets follow the same host rule', async () => {
  const token = await signToken()
  assert.equal(await upgrade('/computer/websockets', { host: VIEW }), 401)
  assert.equal(await upgrade('/computer/websockets', { host: VIEW, ...K }), 401)
  // signed in: handed to the computer (the stub refuses it by closing the socket)
  assert.equal(await upgrade('/computer/websockets', { host: VIEW, 'cf-access-jwt-assertion': token }), -1)
  assert.equal(await upgrade('/computer/websockets', { host: 'igor.example.org', 'cf-access-jwt-assertion': token }), 404)
  assert.equal(await upgrade('/computer/websockets', { host: 'localhost:7420', ...K }), 404, 'production: not on igor’s host')
  assert.equal(await upgrade('/api/events', { host: VIEW, 'cf-access-jwt-assertion': token }), -1)
})

test('unknown paths are refused, through the tunnel and on this Mac', async () => {
  const remote = { host: 'igor.example.org', ...NOKEY }
  assert.equal((await api('POST', '/nope/abc', {}, remote)).status, 401)
  assert.equal((await api('POST', '/nope/abc', {}, { ...remote, 'cf-access-jwt-assertion': await signToken() })).status, 404)
  assert.equal((await api('POST', '/nope/abc', {}, NOKEY)).status, 401)
  assert.equal((await api('POST', '/nope/abc', {})).status, 404)
})

test('cross-site writes are refused', async () => {
  const r = await api('POST', '/api/agents', { name: 'X' }, { origin: 'https://evil.example' })
  assert.equal(r.status, 403)
})

let agent: Agent

test('agents: create, read, update, list tasks', async () => {
  const bad = await api('POST', '/api/agents', { name: '' })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error, /needs a name/)
  const r = await api('POST', '/api/agents', { name: 'Juniper', description: 'Chief of staff', instructions: '', brain: 'claude' })
  assert.equal(r.status, 201)
  agent = r.json
  assert.equal(agent.slug, 'juniper')
  const d = await api('GET', `/api/agents/${agent.id}`)
  assert.equal(d.json.agent.id, agent.id)
  assert.ok(d.json.instructions.length > 50)
  assert.equal(d.json.matrix, null)
  const u = await api('PATCH', `/api/agents/${agent.id}`, { description: 'Runs the team', effort: 'high' })
  assert.equal(u.json.agent.description, 'Runs the team')
  assert.equal(u.json.agent.effort, 'high')
  assert.equal((await api('PATCH', `/api/agents/${agent.id}`, { effort: 'max' })).status, 400)
  assert.equal((await api('GET', '/api/agents/nope')).status, 404)
  assert.deepEqual((await api('GET', `/api/agents/${agent.id}/tasks`)).json, [])
  assert.deepEqual((await api('GET', `/api/agents/${agent.id}/schedules`)).json, [])
  assert.deepEqual((await api('GET', `/api/agents/${agent.id}/watches`)).json, [])
  assert.deepEqual((await api('GET', `/api/agents/${agent.id}/todos`)).json, [])
})

test('cancelling a schedule from the drawer is the same as from chat', async () => {
  const tools = createScheduler(k.s).tools(agent)
  const run = async (name: string, args: unknown) => ((await tools.find((t) => t.name === name)!.run(args, {} as any)).content[0] as { text: string }).text
  const add = async () => (await run('schedule', { title: 'Water the plants', task: 'Remind Sam to water the plants on the balcony.', when: '2099-01-01T09:00' })).match(/s-\w+/)![0]
  const [viaTool, viaHttp] = [await add(), await add()]
  assert.equal((await api('GET', `/api/agents/${agent.id}/schedules`)).json.length, 2)
  await run('cancel_schedule', { id: viaTool })
  const events: AppEvent[] = []
  const off = bus.on((e) => events.push(e))
  assert.deepEqual((await api('DELETE', `/api/schedules/${viaHttp}`)).json, { ok: true })
  off()
  const row = (id: string) => getDb().prepare('SELECT enabled, next_run_at, last_run_at FROM schedule WHERE id = ?').get(id)
  assert.deepEqual(row(viaHttp), row(viaTool))
  assert.deepEqual(events, [{ type: 'thread.changed', threadId: agent.mainThreadId, agentId: agent.id }])
  assert.deepEqual((await api('GET', `/api/agents/${agent.id}/schedules`)).json, [])
  assert.equal((await api('DELETE', `/api/schedules/${viaHttp}`)).status, 200, 'already cancelled')
  assert.equal((await api('DELETE', '/api/schedules/nope')).status, 404)
})

test('owner profile: unknown until saved, validated', async () => {
  assert.ok((await api('GET', '/api/timezones')).json.includes('Asia/Tokyo'))
  assert.equal((await api('GET', '/api/profile')).json, null)
  assert.equal((await api('PUT', '/api/profile', { name: '   ' })).status, 400)
  assert.equal((await api('PUT', '/api/profile', { name: 'x'.repeat(61) })).status, 400)
  assert.equal((await api('PUT', '/api/profile', { name: 'Sam', timezone: 'Mars/Olympus' })).status, 400)
  assert.equal((await api('PUT', '/api/profile', { name: 'Sam', about: 'x'.repeat(16_001) })).status, 400)
  const saved = await api('PUT', '/api/profile', { name: '  Sam  ', timezone: 'Asia/Tokyo', about: 'Likes trains.' })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.json, { name: 'Sam', timezone: 'Asia/Tokyo', about: 'Likes trains.', matrixUserId: null, showsWork: false })
  assert.deepEqual((await api('GET', '/api/profile')).json, saved.json)
  // a later save without about/timezone keeps them
  const renamed = await api('PUT', '/api/profile', { name: 'Sammy' })
  assert.deepEqual(renamed.json, { name: 'Sammy', timezone: 'Asia/Tokyo', about: 'Likes trains.', matrixUserId: null, showsWork: false })

  // the owner's Matrix ID: validated, saved, cleared with null
  assert.match((await api('PUT', '/api/profile', { name: 'Sammy', matrixUserId: 'a@b@c' })).json.error, /doesn’t look like a Matrix ID/)
  assert.equal((await api('PUT', '/api/profile', { name: 'Sammy', matrixUserId: 'sam' })).json.matrixUserId, '@sam:matrix.org', 'no server: matrix.org')
  assert.equal((await api('PUT', '/api/profile', { name: 'Sammy', matrixUserId: '@sam:beeper.com' })).json.matrixUserId, '@sam:beeper.com')
  assert.equal((await api('PUT', '/api/profile', { name: 'Sammy' })).json.matrixUserId, '@sam:beeper.com', 'absent keeps it')
  assert.equal((await api('PUT', '/api/profile', { name: 'Sammy', matrixUserId: null })).json.matrixUserId, null)
  assert.equal((await api('PUT', '/api/profile', { name: 'Sammy', showsWork: true })).json.showsWork, true)
  assert.equal((await api('PUT', '/api/profile', { name: 'Sam', timezone: 'Europe/Madrid' })).json.showsWork, true, 'what else is saved doesn’t drop it')

  updateSettings({ owner: { name: '', timezone: '' } })
  assert.equal((await api('GET', '/api/profile')).json, null)
})

test('posting a message streams the run live and the stream cleans up after itself', async () => {
  const thread = agent.mainThreadId
  const baseline = listeners(thread)
  const page0 = await api('GET', `/api/threads/${thread}/messages`)
  assert.equal(page0.json.lastSeq, 0)
  const streamed = readSse(`/api/threads/${thread}/stream?after=0`, (fs) => fs.some((f) => f.data?.data?.name === 'igor.run' && f.data.data.value.status === 'done'))
  await waitFor(() => listeners(thread) === baseline + 1, 2000, 'subscriber')
  const posted = await api('POST', `/api/threads/${thread}/messages`, { text: 'hello igor' })
  assert.equal(posted.status, 200)
  assert.equal(posted.json.role, 'user')
  const frames = await streamed
  const events = frames.filter((f) => f.event === 'message').map((f) => f.data as ThreadEvent)
  assert.equal(events[0].type, 'CUSTOM')
  assert.equal(events[0].data.name, 'igor.user_message')
  assert.ok(events.some((e) => e.type === 'TOOL_CALL_START'))
  assert.deepEqual(events.find((e) => e.data.name === 'igor.sent')?.data.value, (await api('GET', `/api/threads/${thread}/messages`)).json.messages[1])
  assert.deepEqual(
    frames.filter((f) => f.event === 'message').map((f) => Number(f.id)),
    events.map((e) => e.seq),
  )
  await waitFor(() => listeners(thread) === baseline && openStreams() === 0, 2000, 'stream cleanup')

  const page = await api('GET', `/api/threads/${thread}/messages`)
  // what they wrote, what it told them, and how it got there
  assert.deepEqual(
    page.json.messages.map((m: Message) => [m.role, m.parts.map((p) => (p.type === 'text' ? p.text : p.type))]),
    [
      ['user', ['hello igor']],
      ['assistant', ['You said: hello igor']],
      ['assistant', ['tool', 'interjection']],
    ],
  )
  assert.equal(page.json.running, false)
  assert.equal(page.json.lastSeq, events.at(-1)!.seq)

  // reconnecting replays only what came after
  const replay = await readSse(`/api/threads/${thread}/stream`, (fs) => fs.some((f) => f.event === 'ready'), { 'last-event-id': String(events.at(-3)!.seq) })
  assert.deepEqual(
    replay.filter((f) => f.event === 'message').map((f) => f.data.seq),
    events.slice(-2).map((e) => e.seq),
  )
  // a client ahead of the log is told to reset
  const ahead = await readSse(`/api/threads/${thread}/stream?after=99999`, (fs) => fs.some((f) => f.event === 'ready'))
  assert.equal(ahead[0].event, 'reset')
  // and one that was away for longer than events are kept: what it missed is gone
  const last = events.at(-1)!.seq
  getDb().prepare('DELETE FROM event WHERE thread_id = ? AND seq < ?').run(thread, last)
  const first = async (after: number) => (await readSse(`/api/threads/${thread}/stream?after=${after}`, (fs) => fs.some((f) => f.event === 'ready')))[0]
  assert.equal((await first(last - 3)).event, 'reset')
  assert.equal((await first(last - 1)).event, 'message', 'nothing is missing')
  assert.equal((await first(last)).event, 'ready')
  await waitFor(() => listeners(thread) === baseline && openStreams() === 0, 2000, 'stream cleanup')

  assert.equal((await api('POST', `/api/threads/${thread}/messages`, { text: ' ' })).status, 400)
  assert.equal((await api('GET', '/api/threads/nope/stream')).status, 404)
  assert.equal((await api('POST', `/api/threads/${thread}/interrupt`)).json.ok, true)
})

test('answering a message and reacting to it', async () => {
  const thread = `/api/threads/${agent.mainThreadId}/messages`
  const { messages } = (await api('GET', thread)).json
  const [mine, theirs] = [messages.find((m: { role: string }) => m.role === 'user'), messages.find((m: { role: string }) => m.role === 'assistant')]
  const react = (id: string, body: unknown) => api('PUT', `${thread}/${id}/reaction`, body)
  const on = await react(theirs.id, { emoji: '❤', on: true })
  assert.deepEqual([on.json.id, on.json.parts.at(-1)], [theirs.id, { type: 'reaction', emoji: '❤️', part: 0 }])
  assert.deepEqual((await react(theirs.id, { emoji: '❤️', on: false })).json.parts, theirs.parts)
  for (const [id, body] of [
    [mine.id, { emoji: '👍', on: true }],
    ['nope', { emoji: '👍', on: true }],
    [theirs.id, { emoji: 'ok', on: true }],
    [theirs.id, { emoji: '👍' }],
    [theirs.id, { emoji: '👍', on: true, part: -1 }],
  ] as const)
    assert.equal((await react(id, body)).status, 400, JSON.stringify(body))
  const posted = await api('POST', thread, { text: 'this one', replyTo: { id: theirs.id } })
  assert.partialDeepStrictEqual(posted.json.parts[0], { type: 'reply', messageId: theirs.id, mine: false })
  await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 3000, 'the answer')
})

test('the same message sent twice is one message', async () => {
  const thread = `/api/threads/${agent.mainThreadId}/messages`
  const count = async () => (await api('GET', thread)).json.messages.filter((m: any) => m.role === 'user').length
  const before = await count()
  const body = { id: 'm1abc234-x7k2p9', text: 'only once' }
  const [a, b] = await Promise.all([api('POST', thread, body), api('POST', thread, body)])
  assert.equal(a.json.id, body.id)
  assert.deepEqual(b.json, a.json)
  assert.equal(await count(), before + 1)
  for (const id of ['short', 'With-Capitals', 'x'.repeat(65), '../../../etc']) assert.equal((await api('POST', thread, { id, text: 'x' })).status, 400, id)
  await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 5000, 'the answer')
})

test('app events stream and unsubscribe', async () => {
  const before = (bus as any).ee.listenerCount('app')
  const got = readSse('/api/events', (fs) => fs.some((f) => f.data?.type === 'agents.changed'))
  await waitFor(() => (bus as any).ee.listenerCount('app') === before + 1)
  bus.publish({ type: 'agents.changed' })
  const frames = await got
  assert.equal(frames[0].event, 'ready')
  await waitFor(() => (bus as any).ee.listenerCount('app') === before, 2000, 'app listener cleanup')
})

test('files upload, download with safe headers, and the size cap', async () => {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }), 'Bill (march).pdf')
  const up = await fetch(base + '/api/files', { method: 'POST', body: form, headers: K })
  const file = await up.json()
  assert.equal(up.status, 200)
  assert.equal(file.name, 'Bill (march).pdf')
  assert.equal(file.size, 3)
  // a phone can't put every letter in the name of a part
  form.append('name', 'Año nuevo.pdf')
  assert.equal((await (await fetch(base + '/api/files', { method: 'POST', body: form, headers: K })).json()).name, 'Año nuevo.pdf')
  const down = await fetch(base + `/api/files/${file.id}`, { headers: K })
  assert.equal(down.headers.get('content-type'), 'application/pdf')
  assert.match(down.headers.get('content-disposition')!, /^inline; filename\*=UTF-8''Bill%20\(march\)\.pdf$/)
  // the browser's viewer doesn't work in a sandbox
  assert.equal(down.headers.get('content-security-policy'), null)
  assert.deepEqual([...new Uint8Array(await down.arrayBuffer())], [1, 2, 3])
  for (const [range, part, bytes] of [
    ['bytes=1-', '1-2/3', [2, 3]],
    ['bytes=0-1', '0-1/3', [1, 2]],
    ['bytes=-1', '2-2/3', [3]],
  ] as const) {
    const r = await fetch(base + `/api/files/${file.id}`, { headers: { ...K, range } })
    assert.deepEqual([r.status, r.headers.get('content-range'), [...new Uint8Array(await r.arrayBuffer())]], [206, `bytes ${part}`, bytes])
  }
  assert.equal((await fetch(base + `/api/files/${file.id}`, { headers: { ...K, range: 'bytes=9-' } })).status, 200)
  assert.equal((await fetch(base + `/api/files/${file.id}`, { method: 'HEAD', headers: K })).headers.get('content-length'), '3')
  const kinds: [string, string, string, RegExp][] = [
    ['x.html', 'text/html', 'text/html;charset=utf-8', /^inline/],
    ['x.md', '', 'text/plain; charset=utf-8', /^inline/],
    ['x.csv', 'text/csv', 'text/plain; charset=utf-8', /^inline/],
    ['x.json', 'application/json', 'text/plain; charset=utf-8', /^inline/],
    ['x.svg', 'image/svg+xml', 'image/svg+xml', /^attachment/],
    ['x.zip', 'application/zip', 'application/zip', /^attachment/],
  ]
  for (const [name, type, as, how] of kinds) {
    const one = new FormData()
    one.append('file', new Blob(['<script>alert(1)</script>'], { type }), name)
    const { id } = await (await fetch(base + '/api/files', { method: 'POST', body: one, headers: K })).json()
    const { headers } = await fetch(base + `/api/files/${id}`, { headers: K })
    assert.equal(headers.get('content-type'), as, name)
    assert.match(headers.get('content-disposition')!, how, name)
    assert.match(headers.get('content-security-policy')!, /^sandbox; default-src 'none'/, name)
  }
  const big = new FormData()
  big.append('file', new Blob([new Uint8Array(26 * 1024 * 1024)]), 'big.bin')
  const r = await fetch(base + '/api/files', { method: 'POST', body: big, headers: K })
  assert.equal(r.status, 413)
  assert.match((await r.json()).error, /25 MB/)
  assert.equal((await api('GET', '/api/files/nope')).status, 404)
  assert.equal((await fetch(base + '/api/transcribe', { method: 'POST', body: form, headers: K })).status, 503)
  assert.deepEqual((await api('GET', '/api/voice-notes')).json, { isSetUp: false })
  assert.deepEqual((await api('PUT', '/api/voice-notes', { key: 'gsk_x' })).json, { isSetUp: false })
  assert.equal((await api('PUT', '/api/voice-notes', {})).status, 400)
})

test('memory files: list, read, write, delete, and no escaping the memory folders', async () => {
  const p = `agents/${agent.slug}/memory/travel.md`
  const w = await api('PUT', '/api/memory/file', { path: p, content: '# Travel\naisle seat\n' })
  assert.equal(w.status, 200)
  assert.equal(w.json.title, 'Travel')
  assert.equal(w.json.scope, 'agent')
  await api('PUT', '/api/memory/file', { path: 'shared/USER.md', content: '# Sam\n' })
  const list = await api('GET', `/api/memory?agentId=${agent.id}`)
  assert.deepEqual(
    list.json.map((f: any) => f.path),
    ['shared/USER.md', p],
  )
  assert.equal((await api('GET', `/api/memory/file?path=${encodeURIComponent(p)}`)).json.content, '# Travel\naisle seat\n')
  for (const bad of ['../secrets/x.md', 'shared/../../x.md', 'agents/juniper/AGENTS.md', '/etc/passwd', 'shared/memory/.hidden.md', 'secrets/groq-key']) {
    const r = await api('PUT', '/api/memory/file', { path: bad, content: 'x' })
    assert.equal(r.status, 400, bad)
  }
  assert.equal(fs.existsSync(path.join(testHome, 'x.md')), false)
  assert.equal((await api('DELETE', `/api/memory/file?path=${encodeURIComponent(p)}`)).json.ok, true)
  assert.equal((await api('GET', `/api/memory/file?path=${encodeURIComponent(p)}`)).status, 404)
})

test('igor says what it is and where, and from elsewhere only does what works there', async () => {
  assert.equal((await fetch(base + '/api/service')).status, 401)
  const { json } = await api('GET', '/api/service')
  assert.deepEqual(
    { ...json, version: '', machine: { ...json.machine, name: '' } },
    {
      api: 1,
      version: '',
      build: null,
      install: 'source',
      pid: process.pid,
      background: false,
      startsAtLogin: null,
      machine: { name: '', os: process.platform === 'darwin' ? 'mac' : 'other', here: true },
      address: 'http://localhost:7420',
      publicUrl: 'https://igor.example.org',
      viewUrl: `https://${VIEW}/computer/`,
      working: false,
      busy: null,
      setUp: true,
      pushKey: pushKey(),
    },
  )
  assert.ok(json.version && json.machine.name)
  // an update would end it
  const { busy } = k.s.voice
  k.s.voice.busy = () => true
  assert.equal((await api('GET', '/api/service')).json.busy, 'somebody is in a call')
  k.s.voice.busy = busy
  const away = { host: 'igor.example.org', 'cf-ray': 'x', 'cf-access-jwt-assertion': await signToken(), ...NOKEY }
  assert.equal((await api('GET', '/api/service', undefined, away)).json.machine.here, false)
  assert.equal((await api('POST', '/api/service/sign-in-link', {}, away)).status, 403)
  assert.equal((await api('POST', '/api/service/open-browser', {}, away)).status, 403)
  assert.ok((await api('GET', '/api/web-access')).json.lastVisitAt, 'that was a visit from outside')
  // nothing starts an igor somebody runs in a terminal
  assert.equal((await api('PATCH', '/api/service', { startsAtLogin: false })).status, 409)
  assert.equal((await api('GET', '/api/service/command')).json, null)
  assert.equal((await api('PUT', '/api/web-access', { publicUrl: 'igor.example.org', teamDomain: '', aud: '', viewUrl: '' })).status, 400)
})

test('the news: what waits for an OK, and what assistants wrote by themselves', async () => {
  assert.deepEqual((await api('GET', '/api/news')).json, [])
  const reply = (text: string) => k.s.conversation.deliver(agent.mainThreadId, { role: 'assistant', parts: [{ type: 'text', text }], source: 'schedule' })
  const { id, createdAt } = reply(`Call the **dentist**.\n\n${'x'.repeat(400)}`)
  const pending = k.s.approvals.pending
  const asked = { id: 'a1', agentId: agent.id, title: 'Send an email to Ana', createdAt: '2999-01-01T00:00:00.000Z' }
  k.s.approvals.pending = () => [asked, { ...asked, agentId: 'deleted' }] as any
  try {
    const { slug } = k.s.agents.get(agent.id)!
    const [message, approval, ...more] = (await api('GET', '/api/news')).json
    assert.deepEqual({ ...message, text: message.text.slice(0, 20) }, { id, kind: 'message', from: agent.name, text: 'Call the dentist. xx', path: `/a/${slug}?m=${id}`, at: createdAt })
    assert.equal(message.text.length, 300)
    assert.deepEqual(approval, { id: 'a1', kind: 'approval', from: agent.name, text: 'Send an email to Ana', path: `/a/${slug}`, at: asked.createdAt })
    assert.deepEqual(more, [])
  } finally {
    k.s.approvals.pending = pending
  }
  for (let i = 0; i < 30; i++) reply(`${i}`)
  const all = (await api('GET', '/api/news')).json
  assert.deepEqual([all.length, all.at(-1).text], [20, '29'])
})

test('igor is told to stop, with or without its computer, after it answered', async () => {
  const asked: unknown[] = []
  k.s.stop = (o) => void asked.push(o)
  assert.equal((await api('POST', '/api/service/stop', {})).status, 400)
  assert.equal((await api('POST', '/api/service/stop', { computer: true })).status, 200)
  await waitFor(() => asked.length > 0)
  assert.deepEqual(asked, [{ computer: true }])
})

test('stubs for approvals, connectors, brains, computer and takeovers answer sensibly', async () => {
  assert.deepEqual((await api('GET', '/api/approvals')).json, [])
  assert.equal((await api('POST', '/api/approvals/x', { approved: true })).status, 404)
  assert.deepEqual((await api('GET', '/api/connectors')).json, [])
  assert.equal((await api('PATCH', '/api/connectors/mail', { enabled: true })).status, 404)
  assert.equal((await api('GET', '/api/brains')).json.length, 2)
  assert.equal((await api('GET', '/api/computer')).json.state, 'unavailable')
  assert.equal((await api('POST', '/api/computer/rollback', {})).status, 409)
  assert.equal((await api('POST', '/api/computer/apply-vm-config', {})).status, 409)
  assert.equal((await api('GET', '/api/takeovers/x')).status, 404)
  assert.equal((await api('GET', '/api/nope')).status, 404)
  assert.equal((await api('GET', '/computer/')).status, 404, 'the live view is on its own host')
})

test('Claude Code and Codex updates: looking, updating, going back, and when', async () => {
  assert.equal((await api('POST', '/api/brains/check')).status, 404, 'a build without a computer has none')
  const called: string[] = []
  let schedule: AgentUpdates = 'daily'
  k.s.brains.harness = {
    check: async () => void called.push('check'),
    update: async (cli: string) => {
      called.push(`update ${cli}`)
      if (cli === 'codex') throw new HarnessError('There’s no update.')
    },
    rollback: async (cli: string) => void called.push(`rollback ${cli}`),
    schedule: () => schedule,
    setSchedule: (to: AgentUpdates) => void (schedule = to),
  } as unknown as Harness
  try {
    assert.equal((await api('POST', '/api/brains/check')).json.length, 2)
    assert.equal((await api('POST', '/api/brains/claude/update')).json.id, 'claude')
    const none = await api('POST', '/api/brains/chatgpt/update')
    assert.deepEqual([none.status, none.json.error], [409, 'There’s no update.'])
    assert.equal((await api('POST', '/api/brains/chatgpt/rollback')).status, 200)
    assert.equal((await api('POST', '/api/brains/gemini/update')).status, 404)
    assert.deepEqual(called, ['check', 'update claude', 'update codex', 'rollback codex'])
    assert.deepEqual((await api('GET', '/api/brains/updates')).json, { schedule: 'daily' })
    assert.equal((await api('PUT', '/api/brains/updates', { schedule: 'hourly' })).status, 400)
    assert.deepEqual((await api('PUT', '/api/brains/updates', { schedule: 'manual' })).json, { schedule: 'manual' })
    assert.equal(schedule, 'manual')
    // only with igor's key
    assert.equal((await api('PUT', '/api/brains/updates', { schedule: 'daily' }, { 'x-igor-key': '' })).status, 401)
  } finally {
    delete k.s.brains.harness
  }
})

test('avatars and the web app are served', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const u = await api('PATCH', `/api/agents/${agent.id}`, { avatar: png })
  const url: string = u.json.agent.avatar
  const r = await fetch(base + url, { headers: K })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/png')
  assert.equal((await fetch(base + '/avatars/nobody.png', { headers: K })).status, 404)
  const page = await fetch(base + '/agents/juniper', { headers: K })
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type')!, /text\/html/)
  assert.equal((await fetch(base + '/assets/missing.js', { headers: K })).status, 404)
})

test('deleting an agent through the API', async () => {
  const r = await api('POST', '/api/agents', { name: 'Temp', brain: 'chatgpt' })
  assert.equal((await api('DELETE', `/api/agents/${r.json.id}`)).json.ok, true)
  assert.equal((await api('GET', `/api/agents/${r.json.id}`)).status, 404)
  await sleep(10)
})

test('a new assistant says hello, is edited and renamed; pictures and Matrix accounts', async () => {
  assert.equal((await api('POST', '/api/agents', { name: 'Bo', brain: 'gemini' })).status, 400)
  assert.equal((await api('POST', '/api/agents', { name: ' ' })).status, 400)
  const r = await api('POST', '/api/agents', { name: 'Bo', brain: 'claude', hello: true })
  assert.equal(r.status, 201)
  const made: Agent = r.json
  await waitFor(() => k.s.threads.messages(made.mainThreadId).messages.length > 0, 3000, 'hello')
  assert.equal(k.s.threads.messages(made.mainThreadId).messages[0].role, 'assistant')

  assert.equal((await api('PATCH', `/api/agents/${made.id}`, { name: '' })).status, 400)
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const named = await api('PATCH', `/api/agents/${made.id}`, { name: 'Mo', avatar: png, matrixBotId: null })
  assert.equal(named.status, 200)
  assert.equal(named.json.agent.slug, 'mo')
  const pic = await fetch(base + named.json.agent.avatar, { headers: K })
  assert.equal(pic.status, 200)
  assert.equal(pic.headers.get('content-type'), 'image/png')
  assert.equal(pic.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
  assert.equal(pic.headers.get('x-content-type-options'), 'nosniff')
  const avatars = await api('GET', `/api/agents/${made.id}/avatars`)
  assert.deepEqual(
    avatars.json.map((a: any) => [a.url, a.current]),
    [[named.json.agent.avatar, true]],
  )
  assert.equal((await api('GET', '/api/agents/nope/avatars')).status, 404)

  const renamed = await api('PATCH', `/api/agents/${made.id}`, { name: 'Moira' })
  assert.deepEqual([renamed.json.agent.slug, renamed.json.agent.previousSlugs], ['moira', ['mo', 'bo']])
  // a note named after the old slug lands in the agent's folder
  const note = await api('PUT', '/api/memory/file', { path: 'agents/mo/memory/plants.md', content: '# Plants\n' })
  assert.equal(note.json.path, `agents/${made.slug}/memory/plants.md`)
  assert.ok((await api('GET', `/api/memory?agentId=${made.id}`)).json.some((f: any) => f.path === note.json.path))

  assert.deepEqual((await api('GET', '/api/matrix/accounts')).json, [])
  assert.equal((await api('DELETE', '/api/agents/' + made.id)).json.ok, true)
})

test('the terminal WebSocket: the owner only, same origin only, never on the live view host', async () => {
  const token = await signToken()
  const T = '/api/computer/terminal?cols=80&rows=24'
  assert.equal(await upgrade(T, { host: '127.0.0.1:7420' }), 401)
  assert.equal(await upgrade(T, { host: 'igor.example.org', 'cf-access-jwt-assertion': await signToken('other-aud') }), 401)
  // a page on another site can't open it with the owner's cookies
  assert.equal(await upgrade(T, { host: 'igor.example.org', 'cf-access-jwt-assertion': token, origin: 'https://evil.example' }), 403)
  assert.equal(await upgrade(T, { host: VIEW, 'cf-access-jwt-assertion': token }), 404)
  // signed in (Access, or the local key) and same-origin: handed to the computer (the stub closes it)
  assert.equal(await upgrade(T, { host: 'igor.example.org', 'cf-access-jwt-assertion': token, origin: 'https://igor.example.org' }), -1)
  assert.equal(await upgrade(T, { host: '127.0.0.1:7420', ...K }), -1)
})

test('Files over HTTP: igor folders read and write, paths confined, previews safe, no history without git', async () => {
  const w = await api('PUT', '/api/computer/files/content', { path: 'shared/notes.md', content: '# Notes\n' })
  assert.equal(w.status, 200, w.text)
  assert.equal(w.json.path, 'shared/notes.md')
  const r = await api('GET', '/api/computer/files/content?path=shared/notes.md')
  assert.equal(r.json.content, '# Notes\n')
  assert.equal(
    (await api('GET', '/api/computer/files?path=shared')).json.entries.some((e: any) => e.name === 'notes.md'),
    true,
  )
  assert.equal((await api('GET', '/api/computer/files/content?path=shared/../secrets/local-key')).status, 400)
  assert.equal((await api('GET', '/api/computer/files/content?path=secrets/local-key')).status, 404)
  assert.equal((await api('GET', '/api/computer/files?path=workspace')).status, 503, 'no computer in tests')
  assert.equal((await api('GET', '/api/computer/files/content?path=shared/notes.md', undefined, NOKEY)).status, 401)
  assert.equal((await api('PUT', '/api/computer/files/content', { path: 'shared/x.md', content: '' }, { origin: 'https://evil.example' })).status, 403)

  await api('PUT', '/api/computer/files/content', { path: 'shared/pic.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' })
  const raw = await api('GET', '/api/computer/files/raw?path=shared/pic.svg')
  assert.equal(raw.headers['content-type'], 'image/svg+xml')
  assert.match(String(raw.headers['content-security-policy']), /sandbox/)
  assert.equal(raw.headers['x-content-type-options'], 'nosniff')
  const dl = await api('GET', '/api/computer/files/raw?path=shared/notes.md')
  assert.match(String(dl.headers['content-disposition']), /^attachment/)
  assert.equal(dl.headers['content-type'], 'application/octet-stream')

  const del = await api('DELETE', '/api/computer/files?path=shared/notes.md')
  assert.match(del.json.trashedTo, /^shared\/\.trash\//)
  assert.deepEqual((await api('GET', '/api/computer/files/history?path=shared/pic.svg')).json, { available: false, versions: [] })
  assert.equal((await api('GET', '/api/computer/files/history?path=files/x')).status, 400)
  assert.equal((await api('GET', '/api/computer/health')).status, 503)
})

test('What it sees: empty until a session opened', async () => {
  const agent = (await api('POST', '/api/agents', { name: 'Seer', description: 'x', instructions: '', brain: 'claude' })).json
  const r = await api('GET', `/api/agents/${agent.id}/sees`)
  assert.equal(r.status, 200)
  assert.equal(r.json.systemPrompt, null)
  assert.match(r.json.memoryIndex, /memory/i)
  assert.equal((await api('GET', '/api/agents/nope/sees')).status, 404)
})
