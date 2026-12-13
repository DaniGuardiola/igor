import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { setHost } from './host'
import { openStream, type Stream, type StreamStatus } from './stream'

/** igor, as far as a stream sees it */
let asked: string[]
let connections: { send(event: string, data: unknown): void; end(): void; gone: boolean }[]
let up = true
let awake: (a: boolean) => void
let isAwake = true
let stream: Stream
const realFetch = globalThis.fetch

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
const pass = async (ms: number) => {
  mock.timers.tick(ms)
  await settle()
}

beforeEach(() => {
  asked = []
  connections = []
  up = isAwake = true
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  setHost({
    address: 'https://igor.example.com',
    headers: () => ({ authorization: 'Bearer t' }),
    awake: () => isAwake,
    onAwake(fn) {
      awake = fn
      return () => (awake = () => {})
    },
    error() {},
    undo() {},
    store: { get: () => null, set() {} },
  })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push(url)
    assert.equal((init.headers as Record<string, string>).authorization, 'Bearer t')
    if (!up) throw new TypeError('offline')
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const conn = {
          send: (event: string, data: unknown) => c.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
          end: () => c.close(),
          gone: false,
        }
        connections.push(conn)
        init.signal!.addEventListener('abort', () => {
          conn.gone = true
          c.error(init.signal!.reason)
        })
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
  }) as typeof fetch
})
afterEach(() => {
  stream.close()
  mock.timers.reset()
  globalThis.fetch = realFetch
})

test('events with their names; connected again with pauses that grow, from where it was', async () => {
  const got: unknown[] = []
  const status: StreamStatus[] = []
  let after = 0
  let missed = 0
  stream = openStream({ path: () => `/s?after=${after}`, onEvent: (data, name) => got.push([name, data]), onStatus: (s) => status.push(s), onReconnect: () => missed++ })
  await settle()
  connections[0].send('message', { seq: 1 })
  connections[0].send('ready', {})
  await settle()
  assert.deepEqual(got, [
    ['message', { seq: 1 }],
    ['ready', {}],
  ])
  after = 1
  up = false
  connections[0].end()
  await settle()
  await pass(500)
  await pass(999)
  assert.equal(asked.length, 2)
  await pass(1)
  assert.equal(asked.length, 3)
  up = true
  await pass(2000)
  assert.equal(asked.at(-1), 'https://igor.example.com/s?after=1')
  assert.equal(missed, 1)
  assert.deepEqual([...new Set(status)], ['connecting', 'open', 'reconnecting'])
  assert.equal(status.at(-1), 'open')
})

test('back in front, or the network is back: at once, not after the pause', async () => {
  stream = openStream({ path: () => '/s', onEvent() {} })
  await settle()
  up = false
  connections[0].end()
  for (const ms of [0, 500, 1000, 2000]) await pass(ms)
  up = true
  const before = asked.length
  awake(true)
  await settle()
  assert.equal(asked.length, before + 1)
  // it has one, from the network before: who knows
  awake(true)
  await settle()
  assert.equal(asked.length, before + 2)
  assert.equal(connections[0].gone || connections[1].gone, true)
})

test('in front again after half a minute: connected anew, whatever the old one says', async () => {
  const status: StreamStatus[] = []
  let missed = 0
  stream = openStream({ path: () => '/s', onEvent() {}, onStatus: (s) => status.push(s), onReconnect: () => missed++ })
  await settle()
  awake(false)
  await pass(20_000)
  awake(true)
  await settle()
  assert.equal(asked.length, 1)
  connections[0].send('ping', {})
  await settle()
  awake(false)
  await pass(31_000)
  awake(true)
  await settle()
  assert.equal(asked.length, 2)
  assert.equal(connections[0].gone, true)
  assert.equal(missed, 1)
  // until it's there, nobody knows
  assert.deepEqual(status, ['connecting', 'open', 'reconnecting', 'open'])
})

test('a connection that has gone quiet is dead', async () => {
  const status: StreamStatus[] = []
  let missed = 0
  stream = openStream({ path: () => '/s', onEvent() {}, onStatus: (s) => status.push(s), onReconnect: () => missed++ })
  await settle()
  for (let i = 0; i < 5; i++) {
    await pass(40_000)
    connections[0].send('ping', {})
    await settle()
  }
  assert.equal(asked.length, 1)
  await pass(45_000)
  assert.equal(connections[0].gone, true)
  assert.equal(asked.length, 2)
  assert.deepEqual(status, ['connecting', 'open', 'reconnecting', 'open'])
  assert.equal(missed, 1)
})

test('not there at first: what was asked for meanwhile has to be asked for again', async () => {
  let missed = 0
  up = false
  stream = openStream({ path: () => '/s', onEvent() {}, onReconnect: () => missed++ })
  await settle()
  up = true
  await pass(500)
  assert.equal(connections.length, 1)
  assert.equal(missed, 1)
})

test('a page instead of a stream is no stream (signed out)', async () => {
  globalThis.fetch = (async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
  const status: StreamStatus[] = []
  stream = openStream({ path: () => '/s', onEvent() {}, onStatus: (s) => status.push(s) })
  await settle()
  assert.deepEqual(status, ['connecting', 'reconnecting'])
})

test('it says how long nothing was heard', async () => {
  const away: number[] = []
  stream = openStream({ path: (ms) => (away.push(ms), '/s'), onEvent() {} })
  await settle()
  await pass(40_000)
  connections[0].send('ping', {})
  await settle()
  await pass(44_000)
  connections[0].end()
  await settle()
  await pass(500)
  assert.deepEqual(away, [0, 44_500])
})

test('restWhenHidden: nobody looks for a moment, and it lets go until they do', async () => {
  stream = openStream({ path: () => '/s', onEvent() {}, restWhenHidden: true })
  await settle()
  awake(false)
  await pass(4_000)
  awake(true)
  await pass(4_000)
  assert.equal(connections[0].gone, false)
  awake(false)
  await pass(5_000)
  assert.equal(connections[0].gone, true)
  await pass(60_000)
  assert.equal(asked.length, 1)
  awake(true)
  await settle()
  assert.equal(asked.length, 2)
})

test('restWhenHidden: also when the connection was lost meanwhile', async () => {
  stream = openStream({ path: () => '/s', onEvent() {}, restWhenHidden: true })
  await settle()
  awake(false)
  await pass(1_000)
  connections[0].end()
  await settle()
  await pass(500)
  assert.equal(connections.length, 2)
  await pass(4_000)
  assert.equal(connections[1].gone, true)
})

test('restWhenHidden: a tab opened behind the others waits until it is seen', async () => {
  isAwake = false
  stream = openStream({ path: () => '/s', onEvent() {}, restWhenHidden: true })
  await pass(60_000)
  assert.equal(asked.length, 0)
  awake((isAwake = true))
  await settle()
  assert.equal(asked.length, 1)
})

test('closed is closed, also while it connects', async () => {
  let let_in!: (path: string) => void
  stream = openStream({ path: () => new Promise((r) => (let_in = r)), onEvent() {} })
  stream.close()
  let_in('/s')
  await settle()
  await pass(60_000)
  assert.equal(asked.length, 0)
})
