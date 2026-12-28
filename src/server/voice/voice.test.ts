// The service around a call, through the real HTTP server and a real conversation; only the brain, the models and the download are pretended.
import { makeServices, newAgent, waitFor, sleep } from '../threads/testkit'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import type { CallToClient, CallToServer, VoiceStatus } from '@shared/voice'
import { paths } from '../config'
import { localKey } from '../http/auth'
import { startHttp } from '../http/server'
import { follow, isFollowed } from '../push'
import { pretendEngine } from './testkit'
import { createVoice } from './voice'

const dir = path.join(paths.home, 'voice')
const K = { 'x-igor-key': localKey() }
let k: ReturnType<typeof makeServices>
let server: Server
let base = ''
let engines: (ReturnType<typeof pretendEngine> & { closed?: boolean; voice: string })[] = []
let download: { fail?: string; hold?: Promise<unknown> } = {}
let startFails = false
let startsAfter: Promise<void> | null = null

const here = () => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'pack.json'), '{"version":1}')
}
const start = async (voice: string) => {
  if (startFails) throw new Error('no')
  await startsAfter
  const e = Object.assign(Object.create(null), { voice })
  const engine = pretendEngine()
  Object.defineProperties(e, Object.getOwnPropertyDescriptors(engine))
  // what it does goes through itself
  Object.defineProperty(e, 'onSpeech', {
    get: () => engine.onSpeech,
    set(fn) {
      engine.onSpeech = fn
    },
  })
  e.close = async () => void (e.closed = true)
  engines.push(e)
  return e
}

before(async () => {
  k = makeServices({ brain: { chunkDelayMs: 1 } })
  k.s.voice = createVoice(k.s, {
    dir,
    cannot: () => null,
    warmMs: 150,
    backMs: 200,
    start: start as never,
    async get({ progress, signal } = {}) {
      fs.mkdirSync(dir, { recursive: true })
      progress?.(5)
      await download.hold
      if (signal?.aborted) throw new Error('Stopped.')
      if (download.fail) throw new Error(download.fail)
      here()
    },
  })
  server = await startHttp(k.s, 0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(async () => {
  await k.s.voice.stop()
  await k.dispose()
  server.closeAllConnections()
  server.close()
})
beforeEach(async () => {
  await k.s.voice.turnOff()
  engines = []
  download = {}
  startFails = false
  startsAfter = null
})

const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(base + p, { method, headers: { ...K, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as VoiceStatus & { error?: string } }
}

/** a device that is on the phone: `got` is what it was told */
let calls = 0
async function dial(threadId: string, { again, phone, hold }: { again?: string; phone?: string; /** it doesn't play what it gets */ hold?: true } = {}) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/voice/call`, { headers: { ...K, ...(phone && { 'x-igor-phone': phone }) } })
  const got: CallToClient[] = []
  const audio: Buffer[] = []
  ws.on('message', (d: Buffer, isBinary: boolean) => void (isBinary ? audio.push(d) : got.push(JSON.parse(d.toString()))))
  const closed = new Promise<void>((ok) => ws.on('close', () => ok()))
  await new Promise((ok, no) => ws.on('open', ok).on('error', no))
  const send = (m: CallToServer) => ws.send(JSON.stringify(m))
  // it plays everything at once
  ws.on('message', (d: Buffer, isBinary: boolean) => {
    const m = isBinary ? null : (JSON.parse(d.toString()) as CallToClient)
    if (m?.type === 'clip-end' && !hold) send({ type: 'played', clip: m.clip, ms: 60_000, over: true })
  })
  const call = again ?? `call-${++calls}`
  send({ type: 'start', call, ...(again && { again: true }), threadId, hands: 'held' })
  const has = (type: string, state?: string) => got.some((m) => m.type === type && (!state || (m as { state?: string }).state === state))
  const ended = () => got.find((m) => m.type === 'ended')
  return {
    call,
    ws,
    got,
    audio,
    send,
    closed,
    has,
    ended,
    /** hold the button, say it, let go */
    async say(text: string) {
      await waitFor(() => has('state', 'listening'), 3000, 'the call')
      const e = engines.at(-1)!
      send({ type: 'talk', down: true })
      await waitFor(() => got.at(-1)?.type === 'state' && (got.at(-1) as { state: string }).state === 'hearing')
      e.will(text, 10)
      const before = e.at
      ws.send(Buffer.alloc(512 * 2 * 10))
      await waitFor(() => e.at > before)
      send({ type: 'talk', down: false })
    },
  }
}
const lines = (threadId: string) =>
  k.s.threads
    .messages(threadId)
    .messages.filter((m) => m.role === 'system')
    .map((m) => (m.parts[0] as { text: string }).text)
const text = (threadId: string) => k.s.threads.messages(threadId).messages.map((m) => `${m.role}: ${m.parts.map((p) => (p.type === 'text' ? p.text : p.type)).join(' ')}`)

test('off at first; turned on it’s downloaded, and turned off nothing is left', async () => {
  const { json } = await api('GET', '/api/voice')
  assert.equal(json.state, 'off')
  assert.ok(json.size > 0 && json.voices.length > 3)
  let go!: () => void
  download.hold = new Promise((ok) => (go = () => ok(null)))
  const on = (await api('POST', '/api/voice')).json
  assert.deepEqual([on.state, on.done], ['getting', 5])
  go()
  await waitFor(() => k.s.voice.status().state === 'ready')
  const off = (await api('DELETE', '/api/voice')).json
  assert.equal(off.state, 'off')
  assert.equal(fs.existsSync(dir), false)
})

test('a download that failed says why, and goes on when igor starts again; one that was cancelled is gone', async () => {
  k.s.voice.start()
  assert.equal(k.s.voice.status().state, 'off', 'nobody asked for it')
  download.fail = 'Check the internet connection.'
  await api('POST', '/api/voice')
  await waitFor(() => k.s.voice.status().state === 'off')
  assert.equal(k.s.voice.status().why, 'Check the internet connection.')
  download = {}
  k.s.voice.start()
  await waitFor(() => k.s.voice.status().state === 'ready')
  assert.equal(k.s.voice.status().why, null)

  await k.s.voice.turnOff()
  download.hold = sleep(50)
  await api('POST', '/api/voice')
  await api('DELETE', '/api/voice')
  assert.deepEqual([k.s.voice.status().state, k.s.voice.status().why, fs.existsSync(dir)], ['off', null, false])
})

test('a voice is chosen and listened to', async () => {
  assert.equal((await api('PUT', '/api/voice', { voice: 'nobody' })).status, 400)
  assert.equal((await api('GET', '/api/voice/sample/vera')).status, 404)
  here()
  assert.equal((await api('PUT', '/api/voice', { voice: 'vera' })).json.voice, 'vera')
  const res = await fetch(`${base}/api/voice/sample/vera`, { headers: K })
  assert.equal(res.headers.get('content-type'), 'audio/wav')
  assert.equal(Buffer.from(await res.arrayBuffer()).toString('latin1', 0, 4), 'RIFF')
  assert.equal(engines[0].closed, true)
  assert.equal((await api('GET', '/api/voice/sample/nobody')).status, 404)
})

test('a call: what they say is a message in the chat, the answer is audio, and the chat remembers that there was one', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId)
  await c.say('hello there')
  await waitFor(() => c.audio.length > 0, 3000, 'the answer')
  assert.equal(c.audio[0].readUInt32LE(0), 1)
  assert.equal(k.s.voice.busy(), true)
  assert.equal(k.s.voice.status().callIn, mainThreadId)
  await waitFor(() => !k.s.conversation.isRunning(mainThreadId))
  const theirs = k.s.threads.messages(mainThreadId).messages.findLast((m) => m.role === 'user')!
  assert.deepEqual(theirs.parts, [{ type: 'text', text: 'hello there', spoken: true }])
  assert.ok(k.s.threads.readAt(mainThreadId)! >= k.s.threads.messages(mainThreadId).messages.at(-1)!.createdAt, 'heard is read')
  c.send({ type: 'end' })
  await c.closed
  assert.deepEqual(c.ended(), { type: 'ended', reason: 'hung-up', why: null })
  assert.match(lines(mainThreadId).at(-1)!, /^Voice chat · \d+ s$/)
  assert.equal(k.s.voice.busy(), false)
  assert.equal(engines[0].closed, undefined, 'warm for a moment')
  await waitFor(() => engines[0].closed === true)
})

test('nothing was said: nothing is in the chat', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  c.send({ type: 'end' })
  await c.closed
  assert.deepEqual(lines(mainThreadId), [])
})

test('the line breaks: who is back soon goes on with the same call', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId)
  await c.say('hello there')
  await waitFor(() => c.audio.length > 0)
  c.ws.terminate()
  await sleep(50)
  assert.equal(k.s.voice.busy(), true, 'it waits')
  const again = await dial(mainThreadId, { again: c.call })
  await waitFor(() => again.has('state', 'listening'))
  assert.equal(engines.length, 1)
  await sleep(250)
  assert.deepEqual(lines(mainThreadId), [])
  await again.say('and goodbye')
  await waitFor(() => again.audio.length > 0)
  again.ws.terminate()
  await waitFor(() => lines(mainThreadId).length === 1)
  assert.equal(k.s.voice.busy(), false)

  const late = await dial(mainThreadId, { again: c.call })
  await late.closed
  assert.deepEqual(late.ended(), { type: 'ended', reason: 'hung-up', why: 'The call is over.' })
  assert.equal(k.s.voice.busy(), false, 'nobody may be there any more: it doesn’t begin a new one')
})

test('the line breaks in the middle of an answer: the rest is said to who is back', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId, { hold: true })
  await c.say('hello there')
  await waitFor(() => c.got.some((m) => m.type === 'clip-end'))
  const clip = c.got.find((m) => m.type === 'clip') as { text: string }
  c.ws.terminate()
  await sleep(50)
  const again = await dial(mainThreadId, { again: c.call })
  await waitFor(() => again.got.some((m) => m.type === 'clip'), 3000, 'the rest')
  assert.equal((again.got.find((m) => m.type === 'clip') as { text: string }).text, clip.text)
  again.send({ type: 'end' })
  await again.closed
})

test('the line breaks while the models load: the call is there, or ends by itself, and an old choice of hands doesn’t count', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  let go!: () => void
  startsAfter = new Promise<void>((ok) => (go = ok))
  const c = await dial(mainThreadId)
  c.send({ type: 'hands', hands: 'free' })
  await sleep(30)
  c.ws.terminate()
  await sleep(30)
  const again = await dial(mainThreadId, { again: c.call })
  await sleep(30)
  go()
  await again.say('hello there')
  await waitFor(() => again.audio.length > 0, 3000, 'the answer')
  again.send({ type: 'end' })
  await again.closed

  await waitFor(() => engines[0].closed === true)
  startsAfter = new Promise<void>((ok) => (go = ok))
  const lost = await dial(mainThreadId)
  await sleep(30)
  lost.ws.terminate()
  await sleep(30)
  go()
  await waitFor(() => engines.length === 2)
  await k.s.conversation.post(mainThreadId, { text: 'typed meanwhile', source: 'web' })
  await waitFor(() => !k.s.conversation.isRunning(mainThreadId))
  assert.deepEqual(engines[1].spoke, [], 'nobody would hear it')
  await waitFor(() => !k.s.voice.busy())
})

test('a page that has the chat open still counts after a call with a break in it', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const close = follow(mainThreadId)
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  c.ws.terminate()
  await waitFor(() => !k.s.voice.busy())
  assert.equal(isFollowed(mainThreadId), true)
  close()
  close()
  assert.equal(isFollowed(mainThreadId), false)
})

test('a device that dials again by itself doesn’t take the call from where it goes on now', async () => {
  here()
  const [a, b] = [await newAgent(k.s), await newAgent(k.s)]
  const one = await dial(a.mainThreadId)
  await waitFor(() => one.has('state', 'listening'))
  const two = await dial(a.mainThreadId)
  await one.closed
  const back = await dial(a.mainThreadId, { again: one.call })
  await back.closed
  assert.equal((back.ended() as { reason: string }).reason, 'moved')
  const other = await dial(b.mainThreadId, { again: 'some other' })
  await other.closed
  assert.equal((other.ended() as { reason: string }).reason, 'moved')
  assert.equal(two.ended(), undefined)
  two.send({ type: 'end' })
  await two.closed
})

test('the call is over when its chat is gone, and when its phone is taken off', async () => {
  here()
  const a = await newAgent(k.s)
  const c = await dial(a.mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  await k.s.agents.remove(a.id)
  await c.closed
  assert.match((c.ended() as { why: string }).why, /gone/)

  const b = await newAgent(k.s)
  const { id } = (await api('POST', '/api/phones', { name: 'Pixel' })).json as unknown as { id: string }
  const p = await dial(b.mainThreadId, { phone: id })
  await waitFor(() => p.has('state', 'listening'))
  await api('DELETE', `/api/phones/${id}`)
  await p.closed
  assert.equal(k.s.voice.busy(), false)
})

test('turned off with a call on: it ends, and none begins while it’s being removed', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  let go!: () => void
  engines[0].close = () => new Promise<void>((ok) => (go = ok))
  const off = k.s.voice.turnOff()
  await c.closed
  const next = await dial(mainThreadId)
  await next.closed
  assert.match((next.ended() as { why: string }).why, /Turn them on/)
  assert.equal(k.s.voice.turnOn().state, 'off')
  go()
  await off
  assert.equal(fs.existsSync(dir), false)
})

test('there is one call at a time: a second one takes over, and in the same chat it is the same', async () => {
  here()
  const [a, b] = [await newAgent(k.s), await newAgent(k.s)]
  const one = await dial(a.mainThreadId)
  await one.say('hello there')
  const two = await dial(a.mainThreadId)
  await one.closed
  assert.equal((one.ended() as { reason: string }).reason, 'moved')
  await waitFor(() => two.has('state', 'listening'))
  assert.deepEqual(lines(a.mainThreadId), [])
  const three = await dial(b.mainThreadId)
  await two.closed
  await waitFor(() => three.has('state', 'listening'))
  assert.equal(lines(a.mainThreadId).length, 1)
  assert.equal(k.s.voice.status().callIn, b.mainThreadId)
  three.ws.close()
  await waitFor(() => !k.s.voice.busy())
})

test('what goes wrong ends the call with words for it', async () => {
  const { mainThreadId } = await newAgent(k.s)
  const off = await dial(mainThreadId)
  await off.closed
  assert.match((off.ended() as { why: string }).why, /Turn them on in Settings/)
  here()
  const gone = await dial('nothing')
  await gone.closed
  assert.match((gone.ended() as { why: string }).why, /gone/)
  startFails = true
  const broken = await dial(mainThreadId)
  await broken.closed
  assert.match((broken.ended() as { why: string }).why, /didn’t start/)
  startFails = false
  const c = await dial(mainThreadId)
  await c.say('hello there')
  await waitFor(() => text(mainThreadId).some((t) => t.startsWith('assistant: You said')))
  engines.at(-1)!.onGone!('it crashed')
  await c.closed
  assert.match((c.ended() as { why: string }).why, /stopped working/)
  const next = await dial(mainThreadId)
  await waitFor(() => next.has('state', 'listening'))
  assert.equal(engines.length, 2, 'with new ones')
  next.ws.close()
  await waitFor(() => !k.s.voice.busy())
})

test('only for the owner, from igor’s own pages, and not from a phone that was taken off', async () => {
  const status = (headers: Record<string, string>) =>
    new Promise<number>((ok) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/api/voice/call`, { headers })
      ws.on('unexpected-response', (_req, res) => ok(res.statusCode ?? 0))
      ws.on('open', () => (ws.close(), ok(101)))
      ws.on('error', () => {})
    })
  assert.equal(await status({}), 401)
  assert.equal(await status({ ...K, origin: 'https://evil.example' }), 403)
  assert.equal(await status({ ...K, 'x-igor-phone': 'nobody' }), 401)
  assert.equal(await status({ ...K, host: 'localhost' }), 101)
})
