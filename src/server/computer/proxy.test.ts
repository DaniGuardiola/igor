import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import WebSocket, { WebSocketServer } from 'ws'
import { settings, updateSettings } from '../config'
import { createProxy, frameAncestors, isViewPath, originAllowed, safeSetCookie, stripAccessCookies, whoAnswers } from './proxy'

// fake Selkies: echoes request headers/body over HTTP, echoes WebSocket messages
let upstream: http.Server
let wss: WebSocketServer
let front: http.Server
let proxy: ReturnType<typeof createProxy>
let frontPort = 0
const AUTH = 'Basic aWdvcjpw'
let lastWsHeaders: http.IncomingHttpHeaders = {}

// deployment settings (empty by default): the public host and the live view's own host
updateSettings({
  publicUrl: 'https://igor.example.org',
  computer: { ...settings().computer, viewOrigin: 'https://igor-computer.example.org' },
})

const listen = (srv: http.Server) => new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as AddressInfo).port)))

before(async () => {
  upstream = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.url === '/computer/') {
        res.setHeader('content-type', 'text/html')
        res.setHeader('etag', '"x"')
        return res.end(`<html><body>${req.headers['accept-encoding'] ?? 'plain'} ${req.headers['if-none-match'] ?? 'fresh'}</body></html>`)
      }
      res.setHeader('content-type', 'application/json')
      res.setHeader('set-cookie', ['a=1', 'b=2; Domain=igor.example.org; Path=/', 'CF_Authorization=evil; Domain=.example.org', 'igor_key=x'])
      res.setHeader('x-frame-options', 'DENY')
      res.setHeader('content-security-policy', 'frame-ancestors *')
      res.setHeader('clear-site-data', '"cookies"')
      res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }))
    })
  })
  wss = new WebSocketServer({ server: upstream })
  wss.on('connection', (ws, req) => {
    lastWsHeaders = req.headers
    ws.send(`hello ${req.url}`)
    ws.on('message', (m) => ws.send(`echo ${m}`))
  })
  const upPort = await listen(upstream)

  proxy = createProxy({ stream: () => ({ port: upPort, authorization: AUTH, origin: 'http://igor.invalid' }) })
  const app = new Hono()
  app.route('/', proxy.routes())
  app.get('/other', (c) => c.text('other'))
  front = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as unknown as http.Server
  front.on('upgrade', (req, socket, head) => {
    if (!proxy.handleUpgrade(req, socket, head)) socket.destroy()
  })
  await new Promise((r) => front.once('listening', r))
  frontPort = (front.address() as AddressInfo).port
})

after(async () => {
  proxy.stop()
  wss.close()
  await new Promise((r) => front.close(r))
  await new Promise((r) => upstream.close(r))
})

test('helpers', () => {
  assert.equal(stripAccessCookies('CF_Authorization=x; a=1; CF_AppSession=y'), 'a=1')
  assert.equal(stripAccessCookies('CF_Authorization=x'), null)
  assert.equal(stripAccessCookies('igor_key=k; theme=dark'), 'theme=dark')
  assert.equal(safeSetCookie('a=1; Path=/; Domain=igor.example.org; HttpOnly'), 'a=1; Path=/; HttpOnly')
  assert.equal(safeSetCookie('CF_Authorization=x; Domain=example.org'), null)
  assert.equal(safeSetCookie('igor_key=x'), null)
  const view = 'https://igor-computer.example.org'
  assert.equal(originAllowed(undefined, 'igor-computer.example.org', view), true)
  // the iframe document's own origin
  assert.equal(originAllowed('https://igor-computer.example.org', 'igor-computer.example.org', view), true)
  assert.equal(originAllowed('https://igor-computer.example.org', '127.0.0.1:7420', view), true)
  // local development: the page's own host
  assert.equal(originAllowed('http://localhost:5173', 'localhost:5173', view), true)
  assert.equal(originAllowed('http://localhost:5173', '127.0.0.1:7420', view), false)
  assert.equal(originAllowed('https://igor.example.org', 'igor-computer.example.org', view), false)
  assert.equal(originAllowed('https://evil.com', 'igor-computer.example.org', view), false)
  assert.equal(originAllowed('nonsense', 'igor-computer.example.org', view), false)
  assert.equal(isViewPath('/computer/api/websockets'), true)
  assert.equal(isViewPath('/computer'), true)
  assert.equal(isViewPath('/computerx'), false)
  assert.equal(isViewPath('/api/x'), false)
})

test('HTTP: path kept, Host kept, Access credentials and the local key stripped, set-cookie made host-only', async () => {
  const res = await fetch(`http://127.0.0.1:${frontPort}/computer/assets/x.js?v=1`, {
    headers: { cookie: 'CF_Authorization=secret; igor_key=k; theme=dark', 'cf-access-jwt-assertion': 'jwt', 'x-igor-key': 'k', 'x-forwarded-proto': 'https' },
  })
  assert.equal(res.status, 200)
  const j: any = await res.json()
  assert.equal(j.url, '/computer/assets/x.js?v=1')
  assert.equal(j.headers.host, `127.0.0.1:${frontPort}`)
  assert.equal(j.headers.cookie, 'theme=dark')
  assert.equal(j.headers['cf-access-jwt-assertion'], undefined)
  assert.equal(j.headers['x-igor-key'], undefined)
  assert.equal(j.headers['x-forwarded-proto'], 'https')
  assert.deepEqual(res.headers.getSetCookie(), ['a=1', 'b=2; Path=/'])
})

test('HTTP: only igor may frame the live view', async () => {
  const res = await fetch(`http://127.0.0.1:${frontPort}/computer/`)
  await res.arrayBuffer()
  assert.equal(res.headers.get('x-frame-options'), null)
  assert.equal(res.headers.get('clear-site-data'), null, 'igor’s cookies would go, too')
  const csp = res.headers.get('content-security-policy')!
  assert.equal(csp, frameAncestors())
  assert.match(csp, /^frame-ancestors /)
  assert.ok(csp.includes(new URL(settings().publicUrl).origin))
  assert.ok(csp.includes(`http://localhost:${settings().port}`))
  assert.ok(!csp.includes('*'))
})

test('HTTP: POST bodies are streamed through', async () => {
  const res = await fetch(`http://127.0.0.1:${frontPort}/computer/upload`, { method: 'POST', body: 'x'.repeat(100_000) })
  const j: any = await res.json()
  assert.equal(j.method, 'POST')
  assert.equal(j.body.length, 100_000)
})

test('HTTP: exact /computer is left to the web app, other paths untouched', async () => {
  const r = await fetch(`http://127.0.0.1:${frontPort}/computer?x=1`, { redirect: 'manual' })
  assert.notEqual(r.status, 301)
  assert.equal(await (await fetch(`http://127.0.0.1:${frontPort}/other`)).text(), 'other')
})

test('WebSocket: piped both ways, credentials stripped, closed cleanly', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${frontPort}/computer/api/websockets`, {
    headers: { cookie: 'CF_Authorization=secret; igor_key=k', 'cf-access-jwt-assertion': 'jwt', 'x-igor-key': 'k' },
    origin: `http://127.0.0.1:${frontPort}`,
  })
  const msgs: string[] = []
  await new Promise<void>((resolve, reject) => {
    ws.on('message', (m) => {
      msgs.push(String(m))
      if (msgs.length === 1) ws.send('ping')
      if (msgs.length === 2) resolve()
    })
    ws.on('error', reject)
  })
  assert.deepEqual(msgs, ['hello /computer/api/websockets', 'echo ping'])
  assert.equal(lastWsHeaders.cookie, undefined)
  assert.equal(lastWsHeaders['cf-access-jwt-assertion'], undefined)
  assert.equal(lastWsHeaders['x-igor-key'], undefined)
  // the container knows only igor's proxy
  assert.equal(lastWsHeaders.authorization, AUTH)
  assert.equal(lastWsHeaders.origin, 'http://igor.invalid')
  assert.ok(proxy.openSockets() > 0)
  ws.close()
  await new Promise((r) => ws.on('close', r))
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(proxy.openSockets(), 0)
})

test('WebSocket: the live view origin is accepted', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${frontPort}/computer/api/websockets`, { origin: settings().computer.viewOrigin })
  const first = await new Promise<string>((resolve, reject) => {
    ws.on('message', (m) => resolve(String(m)))
    ws.on('error', reject)
  })
  assert.equal(first, 'hello /computer/api/websockets')
  ws.close()
  await new Promise((r) => ws.on('close', r))
})

test('WebSocket: foreign origin refused', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${frontPort}/computer/api/websockets`, { origin: 'https://evil.example' })
  const status = await new Promise<number>((resolve) => {
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    ws.on('error', () => resolve(-1))
  })
  assert.equal(status, 403)
})

test('upstream down: friendly 503 page and refused upgrade, nothing left open', async () => {
  const dead = createProxy({ stream: () => ({ port: 1, authorization: AUTH, origin: 'x' }) }) // nothing listens on port 1
  const app = new Hono()
  app.route('/', dead.routes())
  const res = await app.request('http://x/computer/', { headers: { accept: 'text/html' } })
  assert.equal(res.status, 503)
  assert.equal(res.headers.get('content-security-policy'), frameAncestors())
  assert.match(await res.text(), /The computer is starting/)

  const srv = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as unknown as http.Server
  srv.on('upgrade', (req, socket, head) => dead.handleUpgrade(req, socket, head))
  await new Promise((r) => srv.once('listening', r))
  const port = (srv.address() as AddressInfo).port
  const ws = new WebSocket(`ws://127.0.0.1:${port}/computer/api/websockets`)
  const status = await new Promise<number>((resolve) => {
    ws.on('unexpected-response', (_req, r) => resolve(r.statusCode ?? 0))
    ws.on('error', () => resolve(-1))
  })
  assert.equal(status, 503)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(dead.openSockets(), 0)
  dead.stop()
  await new Promise((r) => srv.close(r))
})

test("the client's page gets igor's touch buttons, whole and never cached", async () => {
  const res = await fetch(`http://127.0.0.1:${frontPort}/computer/`, { headers: { 'if-none-match': '"x"', 'accept-encoding': 'gzip' } })
  const html = await res.text()
  assert.match(html, /^<html><body>plain fresh<style>/)
  assert.match(html, /id="igor-keyboard".*<\/script><\/body><\/html>$/s)
  assert.equal(res.headers.get('etag'), null)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('content-security-policy'), frameAncestors())
})

test("the password is the proxy's own: never the browser's, and never a question to it", async () => {
  const j: any = await (await fetch(`http://127.0.0.1:${frontPort}/computer/x`, { headers: { authorization: 'Bearer mine', origin: `http://127.0.0.1:${frontPort}` } })).json()
  assert.equal(j.headers.authorization, AUTH)
  assert.equal(j.headers.origin, 'http://igor.invalid')
  const wrong = http.createServer((_req, res) => res.writeHead(401, { 'www-authenticate': 'Basic' }).end())
  const port = await listen(wrong)
  const p = createProxy({ stream: () => ({ port, authorization: AUTH, origin: 'x' }) })
  const res = await p.routes().request('http://x/computer/')
  assert.equal(res.status, 503)
  assert.equal(res.headers.get('www-authenticate'), null)
  p.stop()
  await new Promise((r) => wrong.close(r))
})

test("nothing is shown while igor doesn't know the screen is its own", async () => {
  const p = createProxy({ stream: () => null })
  assert.equal((await p.routes().request('http://x/computer/')).status, 503)
  p.stop()
})

test("whose screen answers on the port: only the computer that has igor's password", async () => {
  const at = async (answer: (auth: string | undefined) => number) => {
    const srv = http.createServer((req, res) => res.writeHead(answer(req.headers.authorization)).end())
    const port = await listen(srv)
    const who = await whoAnswers({ port, authorization: AUTH, origin: 'x' })
    srv.closeAllConnections()
    await new Promise((r) => srv.close(r))
    return who
  }
  assert.equal(await at((auth) => (auth === AUTH ? 200 : 401)), 'ours')
  assert.equal(await at((auth) => (auth === 'another igor' ? 200 : 401)), 'other')
  assert.equal(await at(() => 200), 'other', 'a web server of somebody')
  assert.equal(await at(() => 404), 'other')
  assert.equal(await at((auth) => (auth ? 502 : 401)), 'none', 'still starting')
  assert.equal(await whoAnswers({ port: 1, authorization: AUTH, origin: 'x' }), 'none')
})
