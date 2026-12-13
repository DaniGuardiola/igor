import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import list from '@shared/address.json'
import { answer, complaint, look, pageAt, typed } from './address'

const words: Record<string, string> = list.words

test('what somebody types', () => {
  for (const c of list.typed) {
    const is = c.phone ?? c.is
    assert.deepEqual(typed(c.typed), words[is] ? { problem: words[is] } : { address: is }, c.typed)
  }
})

test('what an address says', () => {
  for (const c of list.answers) {
    const { is, ...found } = answer(
      c.asked ?? 'https://igor.example.com/api/service',
      c.status,
      new Headers(c.headers as Record<string, string>),
      typeof c.body === 'string' ? c.body : JSON.stringify(c.body ?? ''),
    )
    assert.equal(is, c.is, c.what)
    assert.equal('to' in found ? found.to : undefined, c.to, c.what)
  }
})

test('looking at an address: what is sent, where it leads to, and nobody there', async (t) => {
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(`${req.headers['x-requested-with']} ${req.headers.cookie}`)
    res.writeHead(req.url === '/api/service' ? 302 : 200, { location: 'https://elsewhere.example/api/service' }).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const client = { headers: (address: string) => ({ cookie: `for=${address}` }), isOnline: async () => true }
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // nobody is asked again after the last hop
  const found = await look(address, client, 0)
  assert.equal(found.found.is, 'other')
  assert.deepEqual(asked, [`XMLHttpRequest for=${address}`])
  const nobody = { address: 'http://127.0.0.1:9', found: { is: 'nobody' } }
  assert.deepEqual(await look('http://127.0.0.1:9', client), nobody)
  assert.deepEqual(await look('http://127.0.0.1:9', { ...client, isOnline: async () => false }), { ...nobody, found: { is: 'offline' } })
})

test('a certificate that isn’t right, as Android says it', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('fetch failed: javax.net.ssl.SSLHandshakeException: Trust anchor for certification path not found.')
  })
  const { address, found } = await look('https://igor.example.com:8443', { headers: () => ({}), isOnline: async () => true })
  assert.equal(complaint(address, found), words.unsafe.replace('{name}', 'igor.example.com:8443'))
})

test('no answer at all, as Android says it', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('fetch failed: java.net.SocketTimeoutException: failed to connect to igor.example.com/192.0.2.1 (port 443) after 10000ms')
  })
  const { address, found } = await look('https://igor.example.com', { headers: () => ({}), isOnline: async () => true })
  assert.equal(complaint(address, found), words.silent.replace('{name}', 'igor.example.com'))
})

test('a page of igor’s, and nothing else', () => {
  const at = (path: string) => pageAt('https://igor.example.com', path)
  assert.equal(at('/settings/phones?a=1'), 'https://igor.example.com/settings/phones?a=1')
  assert.equal(at('@evil.com'), 'https://igor.example.com/@evil.com')
  assert.equal(at('computer'), 'https://igor.example.com/computer')
  const wrong = ['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)', '/api/service', '/x/../api/phones']
  const out = ['/cdn-cgi/access/logout', '//igor.example.com//cdn-cgi/access/logout', '/%63dn-cgi/access/logout', '/CDN-CGI/access/logout', '/%']
  for (const path of [...wrong, ...out]) assert.equal(at(path), null, path)
})
