import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import type { Approval, Message, ThreadEvent } from '@shared/types'
import { Chat, chatFor } from './chat'
import { setHost } from './host'

// ---- an igor with one chat ------------------------------------------------------------------------

let messages: Message[]
let log: ThreadEvent[]
let seq: number
let isRunning: boolean
let approvals: Approval[]
let posts: { id: string; text: string }[]
let readTo: string[]
let isUp: boolean
let answersGetLost: boolean
let streams: { after: number; send(event: string, data: unknown): void; end(): void }[]
let reads: number
let awake: (a: boolean) => void
let chat: Chat
let store: Map<string, string>
let told: string[]
let leave: () => void
const realFetch = globalThis.fetch
globalThis.requestAnimationFrame = (draw) => Number(setTimeout(draw, 16))
globalThis.cancelAnimationFrame = (n) => clearTimeout(n)

const message = (id: string, role: Message['role'] = 'assistant', runId: string | null = null): Message => {
  mock.timers.tick(1)
  return { id, threadId: 't', role, parts: [{ type: 'text', text: id }], source: 'web', runId, taskId: null, fromAgent: null, context: null, createdAt: new Date().toISOString() }
}
const emit = (type: string, data: Record<string, unknown>, runId: string | null = null) => {
  const e: ThreadEvent = { seq: ++seq, runId, type, data: { type, ...data } }
  log.push(e)
  for (const s of streams) s.send('message', e)
}
const custom = (name: string, value: unknown, runId: string | null = null) => emit('CUSTOM', { name, value }, runId)
const write = (id: string, role: Message['role'] = 'assistant') => {
  const m = message(id, role)
  messages.push(m)
  custom(role === 'user' ? 'igor.user_message' : 'igor.message', m)
  return m
}
/** what the server does after two days: only the newest event is kept */
const prune = () => void (log = log.slice(-1))

function stream(after: number, signal: AbortSignal) {
  return new ReadableStream<Uint8Array>({
    start(c) {
      let over = false
      const s = {
        after,
        send: (event: string, data: unknown) => void (over || c.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))),
        end() {
          if (over) return
          over = true
          streams = streams.filter((x) => x !== s)
          c.close()
        },
      }
      signal.addEventListener('abort', () => s.end())
      streams.push(s)
      if (after > seq || after + 1 < (log[0]?.seq ?? 0)) {
        s.send('reset', {})
        after = 0
      }
      for (const e of log) if (e.seq > after) s.send('message', e)
      s.send('ready', { lastSeq: seq })
    },
  })
}

const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve()
}
const pass = async (ms: number) => {
  await settle()
  mock.timers.tick(ms)
  await settle()
}
const shown = () => chat.look().state.messages.map((m) => m.id)

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 6, 10) })
  messages = []
  log = []
  seq = 0
  isRunning = false
  approvals = []
  posts = []
  readTo = []
  isUp = true
  answersGetLost = false
  streams = []
  reads = 0
  store = new Map()
  told = []
  setHost({
    address: '',
    headers: () => ({}),
    awake: () => true,
    onAwake(fn) {
      awake = fn
      return () => {}
    },
    error: (m) => void told.push(m),
    undo() {},
    store: { get: (key) => store.get(key) ?? null, set: (key, value) => void (value === null ? store.delete(key) : store.set(key, value)) },
  })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url, 'http://igor')
    if (!isUp) throw new TypeError('offline')
    if (u.pathname.endsWith('/stream')) return new Response(stream(Number(u.searchParams.get('after')), init.signal!), { headers: { 'content-type': 'text/event-stream' } })
    if (u.pathname === '/api/approvals') return Response.json(approvals.filter((a) => a.status === 'pending'))
    if (u.pathname === '/api/computer') return Response.json({ takeover: null })
    if (init.method === 'POST') {
      const p = JSON.parse(init.body as string) as { id: string; text: string; at?: string }
      if (u.pathname.endsWith('/read')) return Response.json({ ok: !!readTo.push(p.at!) })
      posts.push(p)
      if (p.text.length > 100) return Response.json({ error: 'That’s too long for one message.' }, { status: 400 })
      let m = messages.find((x) => x.id === p.id)
      if (!m) m = write(p.id, 'user')
      if (answersGetLost) throw new TypeError('offline')
      return Response.json(m)
    }
    reads++
    const around = u.searchParams.get('around')
    if (around) {
      const at = messages.findIndex((m) => m.id === around)
      if (at < 0) return Response.json({ error: 'No such message.' }, { status: 404 })
      return Response.json({ ...TURNS, messages: messages.slice(Math.max(0, at - 5), at + 6), hasMore: at > 5, hasNewer: at + 6 < messages.length, running: isRunning, lastSeq: seq })
    }
    const before = u.searchParams.get('before')
    const after = u.searchParams.get('after')
    const limit = Number(u.searchParams.get('limit'))
    if (after) {
      const list = messages.filter((m) => m.createdAt > after)
      return Response.json({ ...TURNS, messages: list.slice(0, limit), hasMore: true, hasNewer: list.length > limit, running: isRunning, lastSeq: seq })
    }
    const list = messages.filter((m) => !before || m.createdAt < before)
    const start = isRunning ? log.findLast((e) => e.type === 'RUN_STARTED')?.seq : undefined
    return Response.json({ ...TURNS, messages: list.slice(-limit), hasMore: list.length > limit, hasNewer: false, running: isRunning, lastSeq: start ? start - 1 : seq })
  }) as typeof fetch
  chat = new Chat('t', { agentId: 'a' })
})

const TURNS = { approvals: [], outcomes: {} }
afterEach(() => {
  leave()
  mock.timers.reset()
  globalThis.fetch = realFetch
})

const open = async () => {
  leave = chat.watch(() => {})
  await pass(100)
}

test('its messages, then what happens', async () => {
  write('one')
  await open()
  assert.deepEqual(shown(), ['one'])
  write('two')
  await pass(100)
  assert.deepEqual(shown(), ['one', 'two'])
})

test('left and opened again it is there at once, and goes on where it was', async () => {
  write('one')
  await open()
  leave()
  await settle()
  assert.equal(streams.length, 0, 'only the chat on screen follows igor')
  write('two')
  leave = chat.watch(() => {})
  assert.deepEqual(shown(), ['one'])
  await pass(100)
  assert.deepEqual(shown(), ['one', 'two'])
  assert.equal(reads, 1)
})

test('back after more than a minute: the newest page, joined to what is shown', async () => {
  for (let i = 0; i < 60; i++) write(`m${i}`)
  await open()
  await chat.loadOlder()
  assert.equal(shown().length, 60)
  leave()
  await pass(61_000)
  for (let i = 60; i < 70; i++) write(`m${i}`)
  await open()
  assert.equal(reads, 3)
  assert.deepEqual(
    shown(),
    Array.from({ length: 70 }, (_, i) => `m${i}`),
  )
  assert.equal(chat.look().state.hasMore, false)
  // away for so long that the page doesn't reach what was shown: no hole in the middle
  leave()
  await pass(61_000)
  for (let i = 70; i < 120; i++) write(`m${i}`)
  await open()
  assert.deepEqual(
    shown(),
    Array.from({ length: 40 }, (_, i) => `m${80 + i}`),
  )
  assert.equal(chat.look().state.hasMore, true)
})

test('what was missed is gone from igor’s log: nothing is lost', async () => {
  write('one')
  write('two')
  await open()
  // igor is out of reach for a moment, and it's the moment its log is cut
  isUp = false
  for (const s of streams) s.end()
  await settle()
  for (const id of ['three', 'four', 'five']) write(id)
  prune()
  isUp = true
  await pass(500)
  await pass(100)
  assert.deepEqual(shown(), ['one', 'two', 'three', 'four', 'five'])
  assert.equal(streams.at(-1)!.after, seq)
  write('six')
  await pass(100)
  assert.equal(shown().at(-1), 'six')
})

test('igor’s log started over: what comes now counts', async () => {
  for (let i = 0; i < 9; i++) write(`m${i}`)
  await open()
  isUp = false
  for (const s of streams) s.end()
  await settle()
  log = []
  seq = 0
  write('new')
  isUp = true
  await pass(500)
  await pass(100)
  assert.equal(shown().at(-1), 'new')
  write('newer')
  await pass(100)
  assert.equal(shown().at(-1), 'newer')
})

test('back in the middle of an answer: it never goes away, and nothing is there twice', async () => {
  await open()
  isRunning = true
  emit('RUN_STARTED', {}, 'r')
  emit('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'One ' }, 'r')
  await pass(100)
  leave()
  await pass(120_000)
  emit('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'two ' }, 'r')
  const seen: string[] = []
  const text = () => (chat.look().state.live?.parts ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('')
  leave = chat.watch(() => seen.push(text()))
  await pass(100)
  emit('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'three' }, 'r')
  await pass(100)
  assert.deepEqual([...new Set(seen)], ['One ', 'One two ', 'One two three'])
})

test('an OK given somewhere else while this was closed isn’t asked for again', async () => {
  const a = { id: 'ok', agentId: 'a', threadId: 't', runId: null, status: 'pending', createdAt: new Date().toISOString() } as Approval
  approvals = [a]
  await open()
  assert.equal(chat.look().state.approvals.length, 1)
  leave()
  approvals = []
  await pass(61_000)
  await open()
  assert.deepEqual(chat.look().state.approvals, [])
})

test('a message igor refuses says so, unlike one that didn’t get there', async () => {
  await open()
  chat.send('long '.repeat(40))
  isUp = true
  await settle()
  isUp = false
  chat.send('hello')
  await settle()
  assert.deepEqual(
    chat.look().pending.map((p) => [p.status, p.refused, p.error]),
    [
      ['failed', true, 'That’s too long for one message.'],
      ['failed', false, 'Can’t reach igor'],
    ],
  )
})

test('a message is there once: sent, its answer lost, sent again', async () => {
  await open()
  answersGetLost = true
  for (const s of streams) s.end()
  isUp = true
  chat.send('hello')
  await settle()
  assert.deepEqual(
    chat.look().pending.map((p) => p.status),
    ['failed'],
  )
  const { id } = chat.look().pending[0]
  answersGetLost = false
  chat.retry(id)
  await settle()
  assert.deepEqual(chat.look().pending, [])
  assert.deepEqual(shown(), [id])
  await pass(600)
  await pass(100)
  assert.deepEqual(shown(), [id])
  assert.deepEqual(
    posts.map((p) => p.id),
    [id, id],
  )
})

test('the last ten chats are kept, and the one on screen', async () => {
  const first = chatFor('c0', {})
  leave = first.watch(() => {})
  const second = chatFor('c1', {})
  for (let i = 2; i < 12; i++) chatFor(`c${i}`, {})
  assert.equal(chatFor('c0', {}), first)
  assert.notEqual(chatFor('c1', {}), second)
  awake(false)
})

const names = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `m${from + i}`)

test('an old message opens in one request, and it goes on from there to now', async () => {
  for (let i = 0; i < 100; i++) write(`m${i}`)
  chat.goTo('m20')
  await open()
  assert.deepEqual(shown(), names(15, 26))
  assert.deepEqual([reads, streams.length, chat.look().found?.id], [1, 0, 'm20'])
  await chat.loadOlder()
  await chat.loadNewer()
  assert.deepEqual(shown(), names(0, 66))
  assert.equal(chat.look().state.hasNewer, true)
  await chat.loadNewer()
  await pass(100)
  assert.deepEqual([shown().length, chat.look().state.hasNewer, streams.length], [100, false, 1])
  // the end of it is the chat as always
  write('m100')
  await pass(100)
  assert.equal(shown().at(-1), 'm100')
})

test('from an old message to the latest in one step; one that’s here already asks for nothing', async () => {
  for (let i = 0; i < 100; i++) write(`m${i}`)
  chat.goTo('m20')
  await open()
  await chat.latest()
  await pass(100)
  assert.deepEqual([shown().at(-1), streams.length, reads], ['m99', 1, 2])
  chat.goTo('m90')
  assert.deepEqual([chat.look().found?.id, reads], ['m90', 2])
})

test('a message that’s gone: the chat as it is, and it says so', async () => {
  write('one')
  chat.goTo('no')
  await open()
  assert.deepEqual([shown(), told, streams.length], [['one'], ['That message is gone.'], 1])
})

test('writing under an old message goes back to now', async () => {
  for (let i = 0; i < 100; i++) write(`m${i}`)
  chat.goTo('m20')
  await open()
  chat.send('hello')
  await pass(100)
  assert.deepEqual([chat.look().state.hasNewer, shown().at(-1), chat.look().pending.length], [false, posts[0].id, 0])
})

test('it goes back to now without a gap, also when the message arrives before the page does', async () => {
  for (let i = 0; i < 100; i++) write(`m${i}`)
  chat.goTo('m20')
  await open()
  const ask = globalThis.fetch
  let letGo = () => {}
  const wait = new Promise<void>((r) => (letGo = r))
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url.includes('limit=')) await wait
    return ask(url, init)
  }) as typeof fetch
  chat.send('hello')
  // the list is scrolled to its end meanwhile
  void chat.loadNewer()
  await pass(100)
  letGo()
  await pass(100)
  assert.deepEqual([shown(), chat.look().state.hasNewer, streams.length], [[...names(61, 100), posts[0].id], false, 1])
})

test('what couldn’t be sent is still there after a reload, until it’s sent or thrown away', async () => {
  await open()
  isUp = false
  chat.send('hello')
  chat.send('never mind')
  await settle()
  leave()
  chat = new Chat('t', { agentId: 'a' })
  assert.deepEqual(
    chat.look().pending.map((p) => [p.text, p.status]),
    [
      ['hello', 'failed'],
      ['never mind', 'failed'],
    ],
  )
  isUp = true
  await open()
  chat.retry(chat.look().pending[0].id)
  chat.discard(chat.look().pending[1].id)
  await pass(100)
  assert.deepEqual([chat.look().pending, posts.map((p) => p.text), [...store.keys()]], [[], ['hello'], []])
})

test('read up to the last thing the assistant said, once', async () => {
  chat = new Chat('t', { agentId: 'a', isMain: true })
  const one = write('one')
  await open()
  chat.markRead()
  chat.markRead()
  write('mine', 'user')
  await pass(100)
  chat.markRead()
  assert.deepEqual(readTo, [one.createdAt])
  const two = write('two')
  await pass(100)
  chat.markRead()
  assert.deepEqual(readTo, [one.createdAt, two.createdAt])
})

test('the main chat also has the OKs its background tasks wait for', async () => {
  const a = { id: 'ok', agentId: 'a', threadId: 'task', runId: null, status: 'pending', createdAt: new Date().toISOString() } as Approval
  approvals = [a]
  await open()
  assert.equal(chat.look().state.approvals.length, 0)
  leave()
  chat = new Chat('t', { agentId: 'a', isMain: true })
  await open()
  assert.equal(chat.look().state.approvals.length, 1)
})
