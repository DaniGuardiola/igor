import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { setHost } from '@client/host'
import type { StreamStatus } from '@client/stream'
import { openSharedAppEvents } from './app-events'

/** igor's side of each stream that is open */
let streams: ReadableStreamDefaultController<Uint8Array>[]
let inFront: boolean
let look: Set<(awake: boolean) => void>
const real = { fetch: globalThis.fetch, locks: Object.getOwnPropertyDescriptor(navigator, 'locks') }

/** one lock, as browsers hand it out */
function fakeLocks() {
  type Asked = { run: () => Promise<void>; done: () => void; fail: (e: Error) => void }
  let held: Asked | null = null
  const queue: Asked[] = []
  const next = () => {
    const a = (held = queue.shift() ?? null)
    if (a) void a.run().then(() => held === a && (a.done(), next()))
  }
  return {
    request: (_: string, o: { steal?: boolean; signal?: AbortSignal }, run: () => Promise<void>) =>
      new Promise<void>((done, fail) => {
        const mine = { run, done, fail }
        if (o.steal) {
          held?.fail(new DOMException('stolen', 'AbortError'))
          queue.unshift(mine)
          return next()
        }
        queue.push(mine)
        o.signal?.addEventListener('abort', () => {
          if (held === mine || !queue.includes(mine)) return
          queue.splice(queue.indexOf(mine), 1)
          fail(new DOMException('aborted', 'AbortError'))
        })
        if (!held) next()
      }),
  }
}

const tabs: { heard: string[]; close(): void }[] = []
function tab() {
  const heard: string[] = []
  const { close } = openSharedAppEvents({
    onEvent: (data, name) => heard.push(name === 'message' ? (data as { type: string }).type : name),
    onStatus: (s: StreamStatus) => heard.push(s),
    onReconnect: () => heard.push('missed'),
  })
  const t = { heard, close }
  tabs.push(t)
  return t
}
const settle = () => new Promise((r) => setTimeout(r, 30))
const say = (type: string) => streams.at(-1)!.enqueue(new TextEncoder().encode(`event: message\ndata: {"type":"${type}"}\n\n`))

beforeEach(() => {
  streams = []
  inFront = true
  look = new Set()
  setHost({
    address: '',
    headers: () => ({}),
    awake: () => inFront,
    onAwake: (fn) => (look.add(fn), () => look.delete(fn)),
    error() {},
    undo() {},
    removed() {},
    cache: null,
    store: { get: () => null, set() {} },
  })
  Object.defineProperty(navigator, 'locks', { configurable: true, value: fakeLocks() })
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        streams.push(c)
        init.signal!.addEventListener('abort', () => {
          streams = streams.filter((x) => x !== c)
          c.error(init.signal!.reason)
        })
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
})
afterEach(() => {
  for (const t of tabs.splice(0)) t.close()
  mock.timers.reset()
  globalThis.fetch = real.fetch
  if (real.locks) Object.defineProperty(navigator, 'locks', real.locks)
  else Reflect.deleteProperty(navigator, 'locks')
})

test('three tabs, one stream: what it says reaches all of them', async () => {
  const all = [tab(), tab(), tab()]
  await settle()
  assert.equal(streams.length, 1)
  say('agents.changed')
  await settle()
  for (const t of all) assert.deepEqual(t.heard.slice(-2), ['open', 'agents.changed'])
})

test('one that comes later asks how it goes', async () => {
  tab()
  await settle()
  const late = tab()
  await settle()
  assert.deepEqual(late.heard, ['open'])
})

test('the tab that listened is closed: the next one does, and everything is asked for again', async () => {
  const [first, second, third] = [tab(), tab(), tab()]
  await settle()
  first.close()
  await settle()
  assert.equal(streams.length, 1)
  say('brains.changed')
  await settle()
  for (const t of [second, third]) assert.deepEqual(t.heard.slice(-2), ['missed', 'brains.changed'])
  assert.equal(first.heard.includes('missed'), false)
})

test('the tab that listens has fallen asleep: one in front takes over', async () => {
  const asleep = tab()
  await settle()
  const front = tab()
  await settle()
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 46_000 })
  for (const fn of look) fn(true)
  await settle()
  assert.equal(streams.length, 1)
  assert.equal(front.heard.at(-1), 'missed')
  say('brains.changed')
  await settle()
  assert.equal(front.heard.at(-1), 'brains.changed')
  // and it's next in line, not deaf
  assert.equal(asleep.heard.at(-1), 'brains.changed')
})

test('a page that is being left can have no lock, and doesn’t ask for it for ever', async () => {
  let asked = 0
  // as WebKit says it; asked again each time, nothing else in the browser gets its turn
  const request = async () => {
    if (++asked < 100) throw new DOMException('Context’s document is not fully active', 'InvalidStateError')
  }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
  tab()
  await settle()
  assert.equal(asked, 1)
})
