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
let isUp: boolean
let answersGetLost: boolean
let streams: { after: number; send(event: string, data: unknown): void; end(): void }[]
let reads: number
let awake: (a: boolean) => void
let chat: Chat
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
  isUp = true
  answersGetLost = false
  streams = []
  reads = 0
  setHost({
    address: '',
    headers: () => ({}),
    awake: () => true,
    onAwake(fn) {
      awake = fn
      return () => {}
    },
    error() {},
    store: { get: () => null, set() {} },
  })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url, 'http://igor')
    if (!isUp) throw new TypeError('offline')
    if (u.pathname.endsWith('/stream')) return new Response(stream(Number(u.searchParams.get('after')), init.signal!), { headers: { 'content-type': 'text/event-stream' } })
    if (u.pathname === '/api/approvals') return Response.json(approvals.filter((a) => a.status === 'pending'))
    if (u.pathname === '/api/computer') return Response.json({ takeover: null })
    if (init.method === 'POST') {
      const p = JSON.parse(init.body as string) as { id: string; text: string }
      posts.push(p)
      let m = messages.find((x) => x.id === p.id)
      if (!m) m = write(p.id, 'user')
      if (answersGetLost) throw new TypeError('offline')
      return Response.json(m)
    }
    reads++
    const before = u.searchParams.get('before')
    const limit = Number(u.searchParams.get('limit'))
    const list = messages.filter((m) => !before || m.createdAt < before)
    const start = isRunning ? log.findLast((e) => e.type === 'RUN_STARTED')?.seq : undefined
    return Response.json({ messages: list.slice(-limit), hasMore: list.length > limit, running: isRunning, lastSeq: start ? start - 1 : seq })
  }) as typeof fetch
  chat = new Chat('t', { agentId: 'a' })
})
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
