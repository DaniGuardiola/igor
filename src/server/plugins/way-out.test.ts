import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import { after, test } from 'node:test'
import { createWayOut, dial, isInside } from './way-out'

// says back what it hears
const server = net.createServer((s) => void s.on('error', () => {}).pipe(s))
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
after(() => void server.close())
const asked: string[] = []
const wayOut = createWayOut(async (host) => {
  asked.push(host)
  if (host === 'down.example.com') throw new Error('no answer')
  return net.connect((server.address() as net.AddressInfo).port, '127.0.0.1')
})

/** what the proxy says to a request, and what comes back through it */
const say = (to: URL, request: string, then = '') =>
  new Promise<string>((resolve) => {
    let got = ''
    const s = net.connect(Number(to.port), '127.0.0.1', () => s.write(`${request} HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${btoa(`${to.username}:${to.password}`)}\r\n\r\n${then}`))
    s.on('data', (d) => {
      got += d
      if (then && got.endsWith(then)) s.end()
    })
    s.on('close', () => resolve(got))
  })
const status = async (to: URL, request: string) => Number((await say(to, request)).split(' ')[1])

test('a plugin gets to its hosts, at 443, and nowhere else', async () => {
  const tides = await wayOut('tides', ['api.example.com', 'down.example.com'])
  assert.equal(await say(tides, 'CONNECT api.example.com:443', 'hello'), 'HTTP/1.1 200 Connection Established\r\n\r\nhello')
  assert.equal(await say(tides, 'CONNECT API.example.com:443', 'hello'), 'HTTP/1.1 200 Connection Established\r\n\r\nhello')
  assert.deepEqual(asked.splice(0), ['api.example.com', 'api.example.com'])
  for (const host of ['api.example.com:80', 'example.com:443', 'x.api.example.com:443', 'api.example.com.:443', 'api.example.com:443:443', '127.0.0.1:443', '[::1]:443'])
    assert.equal(await status(tides, `CONNECT ${host}`), 403, host)
  assert.equal(await status(tides, 'GET http://api.example.com/'), 403)
  assert.deepEqual(asked, [])
  assert.equal(await status(tides, 'CONNECT down.example.com:443'), 502)
})

test('all of an answer arrives, also when the plugin takes its time', async () => {
  const size = 3_000_000
  const big = net.createServer((s) => void s.on('error', () => {}).end(Buffer.alloc(size)))
  await new Promise<void>((r) => big.listen(0, '127.0.0.1', r))
  const to = await createWayOut(async () => net.connect((big.address() as net.AddressInfo).port, '127.0.0.1'))('tides', ['api.example.com'])
  const answers = Array.from({ length: 12 }, async () => {
    let got = 0
    const s = net.connect(Number(to.port), '127.0.0.1', () => s.write(`CONNECT api.example.com:443 HTTP/1.1\r\nProxy-Authorization: Basic ${btoa(`${to.username}:${to.password}`)}\r\n\r\n`))
    s.once('data', () => {
      s.pause()
      setTimeout(() => s.resume(), 500)
    })
    s.on('data', (d) => (got += d.length))
    await new Promise((r) => s.once('close', r))
    return got - 'HTTP/1.1 200 Connection Established\r\n\r\n'.length
  })
  assert.deepEqual(await Promise.all(answers), Array(12).fill(size))
  big.close()
})

test('each start of a plugin has a password of its own', async () => {
  const [tides, other] = [await wayOut('tides', ['api.example.com']), await wayOut('other', ['other.example.com'])]
  assert.equal(tides.port, other.port)
  assert.notEqual((await wayOut('tides', [])).password, tides.password)
  assert.equal(await status(other, 'CONNECT api.example.com:443'), 403)
  other.username = 'tides'
  assert.equal(await status(other, 'CONNECT api.example.com:443'), 407)
  other.password = ''
  assert.equal(await status(other, 'CONNECT api.example.com:443'), 407)
})

test('a name never leads to this Mac or its network', async () => {
  for (const a of [
    '127.0.0.1',
    '10.1.2.3',
    '172.31.0.1',
    '192.168.1.1',
    '169.254.1.1',
    '100.100.1.1',
    '0.0.0.0',
    '224.0.0.251',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'ff02::fb',
    '::ffff:192.168.1.1',
    '::ffff:7f00:1',
  ])
    assert.equal(isInside(a), true, a)
  for (const { address } of Object.values(os.networkInterfaces()).flatMap((i) => i ?? [])) assert.equal(isInside(address), true, address)
  for (const a of ['1.1.1.1', '172.32.0.1', '192.169.1.1', '2606:4700:4700::1111']) assert.equal(isInside(a), false, a)
  for (const host of ['localhost', '127.0.0.1', '10.0.0.1']) await assert.rejects(dial(host), /inside this network/)
})
