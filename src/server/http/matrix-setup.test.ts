// Adding a Matrix account over HTTP: who may start it from where, and the way back from the server's sign-in page.
import { makeServices } from '../threads/testkit'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http, { type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { updateSettings } from '../config'
import { localKey } from './auth'
import { startHttp } from './server'

let k: ReturnType<typeof makeServices>
let server: Server
let port = 0

before(async () => {
  updateSettings({ publicUrl: 'https://igor.example.org' })
  k = makeServices()
  server = await startHttp(k.s, 0)
  port = (server.address() as AddressInfo).port
})
after(async () => {
  await k.dispose()
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

/** node:http, as fetch can't set Host */
const ask = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method, path, headers: { host: `localhost:${port}`, 'x-igor-key': localKey(), ...headers } }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (d) => (text += d))
      res.on('end', () => resolve({ status: res.statusCode!, text, headers: res.headers }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })

test('the sign-in page may only send people back to igor itself', async () => {
  const started: unknown[][] = []
  k.matrix.setup.start = (...a) => {
    started.push(a)
    return { step: null, added: null }
  }
  const here = `http://localhost:${port}`
  const away = { host: 'igor.example.org', 'cf-ray': 'x' }
  for (const origin of ['https://evil.example', 'http://localhost:1', `${here}/`, 'https://igor.example.org', 'nonsense'])
    assert.equal((await ask('POST', '/api/matrix/setup', { origin })).status, 400, origin)
  assert.equal((await ask('POST', '/api/matrix/setup', { origin: here }, away)).status, 400)
  assert.equal((await ask('POST', '/api/matrix/setup', { origin: here })).status, 200)
  assert.equal((await ask('POST', '/api/matrix/setup', { origin: 'https://igor.example.org', again: 'matrix-1', name: 'Wren' }, away)).status, 200)
  assert.deepEqual(started, [
    [here, {}],
    ['https://igor.example.org', { again: 'matrix-1', name: 'Wren' }],
  ])
})

test('coming back hands over the sign-in and says where to go on', async () => {
  const got: string[][] = []
  k.matrix.setup.back = (key, token) => {
    got.push([key, token])
    return key === 'right'
  }
  const ok = await ask('GET', '/api/matrix/setup/back/right?loginToken=abc')
  assert.equal(ok.status, 200)
  assert.match(ok.text, /go back to igor/)
  assert.ok(!ok.text.includes('abc'))
  assert.equal(ok.headers['cache-control'], 'no-store')
  assert.equal((await ask('GET', '/api/matrix/setup/back/wrong')).status, 404)
  assert.deepEqual(got, [
    ['right', 'abc'],
    ['wrong', ''],
  ])
})

test('the way back needs no key, and nothing else does without', async () => {
  k.matrix.setup.back = (key) => key === 'right'
  const none = { 'x-igor-key': '', accept: 'text/html', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }
  assert.equal((await ask('GET', '/api/matrix/setup/back/right?loginToken=abc', undefined, none)).status, 200)
  assert.equal((await ask('GET', '/api/matrix/setup/back/wrong', undefined, none)).status, 404)
  for (const p of ['/api/matrix/setup', '/api/matrix/setup/back', '/api/matrix/setup/back/../../accounts', '/api/matrix/setup/back/%2e%2e/%2e%2e/accounts', '/api/agents'])
    assert.equal((await ask('GET', p, undefined, none)).status, 401, p)
  assert.equal((await ask('POST', '/api/matrix/setup/back/right', {}, none)).status, 401)
})
