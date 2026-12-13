import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import type { ReactionInput } from '@shared/api'
import { reactionsOf, toggled, withReactions } from '@shared/reactions'
import type { Approval, Message, ReplyPart, ThreadEvent } from '@shared/types'
import { Chat, chatFor } from './chat'
import { backAgain, connection, setConnection } from './connection'
import { host, setHost } from './host'
import { bring } from './kept'

// ---- an igor with one chat ------------------------------------------------------------------------

let messages: Message[]
let log: ThreadEvent[]
let seq: number
let isRunning: boolean
let approvals: Approval[]
let posts: { id: string; text: string; fileIds?: string[]; replyTo?: { id: string; text?: string } }[]
let reacts: ReactionInput[]
/** what came as a file, and what a voice note has in it */
let uploads: string[]
let words: string
/** the files on this phone */
let onPhone: Map<string, Blob>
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
  reacts = []
  uploads = []
  words = 'water the plants'
  onPhone = new Map([
    ['file:///kept/1', new Blob(['1'])],
    ['file:///kept/2', new Blob(['2'])],
  ])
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
    removed() {},
    cache: null,
    file: (uri) => onPhone.get(uri) ?? null,
    store: { get: (key) => store.get(key) ?? null, set: (key, value) => void (value === null ? store.delete(key) : store.set(key, value)) },
  })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url, 'http://igor')
    if (!isUp) throw new TypeError('offline')
    if (u.pathname.endsWith('/stream')) return new Response(stream(Number(u.searchParams.get('after')), init.signal!), { headers: { 'content-type': 'text/event-stream' } })
    if (u.pathname === '/api/approvals') return Response.json(approvals.filter((a) => a.status === 'pending'))
    if (u.pathname === '/api/computer') return Response.json({ takeover: null })
    if (init.body instanceof FormData) {
      const name = String(init.body.get('name') ?? (init.body.get('file') as File).name)
      uploads.push(name)
      return Response.json(u.pathname === '/api/transcribe' ? { text: words } : { id: `igor-${uploads.length}`, name, mime: 'image/jpeg', size: 1 })
    }
    if (init.method === 'PUT') {
      const input = JSON.parse(init.body as string) as ReactionInput
      reacts.push(input)
      const m = messages.find((x) => u.pathname === `/api/threads/t/messages/${x.id}/reaction`)
      if (!m || input.emoji === '🚫') return Response.json({ error: 'That message is gone.' }, { status: 400 })
      const reactions = toggled(reactionsOf(m.parts), input.emoji, input.part, input.on)
      messages = messages.map((x) => (x === m ? withReactions(m, reactions) : x))
      custom('igor.reaction', { messageId: m.id, reactions })
      return Response.json(withReactions(m, reactions))
    }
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

test('a message is there once: sent, its answer lost, sent again by itself', async () => {
  await open()
  answersGetLost = true
  for (const s of streams) s.end()
  chat.send('hello')
  await settle()
  const { id, status } = chat.look().pending[0]
  assert.equal(status, 'waiting')
  answersGetLost = false
  await pass(3_000)
  assert.deepEqual(chat.look().pending, [])
  await pass(600)
  await pass(100)
  assert.deepEqual(shown(), [id])
  assert.deepEqual(
    posts.map((p) => p.id),
    [id, id],
  )
})

test('what it answers goes along, also after a restart', async () => {
  const reply: ReplyPart = { type: 'reply', messageId: 'a1', part: 1, mine: false, text: '**Where** to?' }
  await open()
  isUp = false
  chat.send('home', [], reply)
  await settle()
  assert.deepEqual(new Chat('t', { agentId: 'a' }).look().pending[0].reply, reply)
  isUp = true
  await pass(3_000)
  chat.send('now')
  await pass(100)
  assert.deepEqual(
    posts.map((p) => [p.text, p.replyTo]),
    [
      ['home', { id: 'a1', part: 1 }],
      ['now', undefined],
    ],
  )
})

test('a reaction is there at once, goes one after the other, and is taken back when igor doesn’t take it', async () => {
  write('a1')
  await open()
  const on = () => reactionsOf(chat.look().state.messages[0].parts).map((r) => r.emoji)
  chat.react('a1', '👍')
  chat.react('a1', '❤️')
  chat.react('a1', '👍')
  assert.deepEqual(on(), ['❤️'])
  await pass(100)
  assert.deepEqual(on(), ['❤️'])
  assert.deepEqual(
    reacts.map((r) => [r.emoji, r.on]),
    [
      ['👍', true],
      ['❤️', true],
      ['👍', false],
    ],
  )
  chat.react('a1', '🚫')
  assert.deepEqual(on(), ['❤️', '🚫'])
  await pass(100)
  assert.deepEqual([on(), told], [['❤️'], ['That message is gone.']])
  // one that isn't here, or isn't stored yet
  chat.react('a2', '👍')
  chat.react('live:r1', '👍')
  await pass(100)
  assert.equal(reacts.length, 4)
})

test('a reaction that’s on its way stays while igor says what it had before', async () => {
  write('a1')
  await open()
  const ask = globalThis.fetch
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    if (args[1]?.method === 'PUT') await new Promise((r) => setTimeout(r, 500))
    return ask(...args)
  }) as typeof fetch
  for (const emoji of ['❤️', '😂', '😢']) chat.react('a1', emoji)
  const seen = new Set<string>()
  const off = chat.watch(() =>
    seen.add(
      reactionsOf(chat.look().state.messages[0].parts)
        .map((r) => r.emoji)
        .join(' '),
    ),
  )
  for (let i = 0; i < 20; i++) await pass(100)
  off()
  assert.equal(reacts.length, 3)
  assert.deepEqual([...seen], ['❤️ 😂 😢'])
})

test('what igor doesn’t take waits for the person, and nothing waits for it', async () => {
  await open()
  const ask = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) =>
    String(init.body).includes('too long') ? Response.json({ error: 'That is too long.' }, { status: 400 }) : ask(url, init)) as typeof fetch
  chat.send('too long')
  chat.send('hello')
  await pass(100)
  assert.deepEqual(
    chat.look().pending.map((p) => [p.text, p.status, p.refused, p.error]),
    [['too long', 'failed', true, 'That is too long.']],
  )
  globalThis.fetch = ask
  chat.retry(chat.look().pending[0].id)
  await pass(100)
  assert.deepEqual([chat.look().pending, posts.map((p) => p.text)], [[], ['hello', 'too long']])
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

test('what couldn’t be sent goes after a restart, in order, unless it’s thrown away', async () => {
  await open()
  isUp = false
  for (const text of ['one', 'two', 'never mind', 'three']) chat.send(text)
  await settle()
  chat.discard(chat.look().pending[2].id)
  leave()
  chat = new Chat('t', { agentId: 'a' })
  assert.deepEqual(
    chat.look().pending.map((p) => [p.text, p.status]),
    [
      ['one', 'waiting'],
      ['two', 'waiting'],
      ['three', 'waiting'],
    ],
  )
  isUp = true
  await open()
  await pass(100)
  assert.deepEqual([chat.look().pending, posts.map((p) => p.text), [...store.keys()]], [[], ['one', 'two', 'three'], []])
})

test('signed out: it waits, and goes once when igor is back', async () => {
  await open()
  const ask = globalThis.fetch
  globalThis.fetch = (async () => new Response('<h1>401</h1>', { status: 401 })) as unknown as typeof fetch
  chat.send('after the sign-in')
  await pass(10_000)
  assert.deepEqual([chat.look().pending[0].status, connection()], ['waiting', 'signed-out'])
  globalThis.fetch = ask
  setConnection('open')
  backAgain()
  await pass(100)
  assert.deepEqual([posts.filter((p) => p.text === 'after the sign-in').length, chat.look().pending], [1, []])
})

test('an app that keeps what it showed has it in the first frame, then reads it again', async () => {
  const cache = new Map<string, string>()
  host.cache = { get: (key) => cache.get(key) ?? null, set: (key, value) => void cache.set(key, value!) }
  approvals = [{ id: 'ok', agentId: 'a', threadId: 't', runId: null, status: 'pending', createdAt: new Date().toISOString() } as Approval]
  chat = new Chat('t', { agentId: 'a', isMain: true })
  for (let i = 0; i < 50; i++) write(`m${i}`)
  await open()
  await chat.loadOlder()
  isRunning = true
  emit('RUN_STARTED', {}, 'r')
  emit('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'One ' }, 'r')
  await pass(100)
  leave()
  // a new start
  isUp = false
  chat = new Chat('t', { agentId: 'a', isMain: true })
  const { state } = chat.look()
  assert.deepEqual([shown(), state.hasMore, state.approvals, state.live?.parts], [names(10, 50), true, [], [{ type: 'text', text: 'One ' }]])
  await open()
  assert.deepEqual([shown().length, chat.look().loadError], [40, null])
  emit('TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'two' }, 'r')
  isUp = true
  await pass(500)
  await pass(100)
  assert.deepEqual([shown().length, chat.look().state.live?.parts], [40, [{ type: 'text', text: 'One two' }]])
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

const photo = (id: string, n: number) => ({ id, name: `Día ${n}.jpg`, mime: 'image/jpeg', size: 1, uri: `file:///kept/${n}` })
const voice = { ...photo('v', 2), name: 'Voice note.m4a', mime: 'audio/mp4', isVoice: true }

test('what this phone has goes to igor before the message, also after a restart', async () => {
  await open()
  isUp = false
  chat.send('look', [photo('a', 1), voice])
  await settle()
  leave()
  chat = new Chat('t', { agentId: 'a' })
  assert.deepEqual([chat.look().pending[0].status, chat.look().pending[0].files.length], ['waiting', 2])
  isUp = true
  await open()
  await pass(100)
  assert.deepEqual(uploads, ['Día 1.jpg', 'Voice note.m4a'])
  assert.deepEqual([posts.map((p) => [p.text, p.fileIds]), chat.look().pending], [[['look water the plants', ['igor-1']]], []])
})

test('a file that’s on its way already when the message is sent goes once', async () => {
  await open()
  const file = photo('b', 1)
  void bring(file)
  chat.send('', [file])
  await pass(100)
  assert.deepEqual([uploads.length, posts.map((p) => p.fileIds)], [1, [['igor-1']]])
})

test('a voice note without words and a file that’s gone wait for the person; nothing else waits for them', async () => {
  await open()
  words = ' '
  chat.send('', [{ ...voice, id: 'w' }])
  onPhone.delete('file:///kept/1')
  chat.send('', [photo('c', 1)])
  chat.send('next')
  await pass(100)
  assert.deepEqual(
    chat.look().pending.map((p) => p.error),
    ['Didn’t catch anything in that recording.', 'Día 1.jpg is gone from this phone.'],
  )
  assert.deepEqual(
    posts.map((p) => p.text),
    ['next'],
  )
  words = 'now it did'
  chat.retry(chat.look().pending[0].id)
  await pass(100)
  assert.equal(posts.at(-1)?.text, 'now it did')
})
