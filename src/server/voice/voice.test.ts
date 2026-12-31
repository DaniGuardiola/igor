// The service around a call, through the real HTTP server and a real conversation; only the brain, the models and the download are pretended.
import { makeServices, newAgent, waitFor, sleep } from '../threads/testkit'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import type { CallToClient, CallToServer, Played, VoiceStatus } from '@shared/voice'
import { paths } from '../config'
import { getDb } from '../db'
import { localKey } from '../http/auth'
import { waiting } from '../http/news'
import { startHttp } from '../http/server'
import { follow, isFollowed } from '../push'
import { echoScript, type FakeStep } from '../threads/fake-brain'
import { pretendEngine } from './testkit'
import { createApprovals } from '../tools/approvals'
import { voices } from './pack'
import { createVoice } from './voice'

const dir = path.join(paths.home, 'voice')
const K = { 'x-igor-key': localKey() }
let k: ReturnType<typeof makeServices>
let server: Server
let base = ''
let engines: (ReturnType<typeof pretendEngine> & { closed?: boolean; voice: string; spanish?: string })[] = []
let download: { fail?: string; hold?: Promise<unknown>; files?: string[] } = {}
let startFails = false
let startsAfter: Promise<void> | null = null

const here = () => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'pack.json'), '{"version":1}')
}
const start = async (voice: string, { spanish }: { spanish?: string } = {}) => {
  if (startFails) throw new Error('no')
  await startsAfter
  const e = Object.assign(Object.create(null), { voice, spanish })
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
  k = makeServices({
    brain: {
      chunkDelayMs: 1,
      script: (o) => (k.s.threads.get(o.opts.threadId)!.kind === 'call' ? inCall : inChat)?.(o.input.text) ?? echoScript(o),
    },
  })
  k.s.voice = createVoice(k.s, {
    dir,
    cannot: () => null,
    warmMs: 150,
    backMs: 200,
    rings: { phoneMs: 150, ringMs: 400, unlockMs: 300 },
    start: start as never,
    async get({ progress, signal, dir: target } = {}) {
      fs.mkdirSync(dir, { recursive: true })
      progress?.(5)
      await download.hold
      if (signal?.aborted) throw new Error('Stopped.')
      if (download.fail) throw new Error(download.fail)
      if (target && target !== dir) {
        fs.mkdirSync(target, { recursive: true })
        fs.writeFileSync(path.join(target, 'pack.json'), '{"version":1}')
        for (const f of download.files ?? []) fs.writeFileSync(path.join(target, f), '')
      } else here()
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
  inCall = inChat = null
  getDb().exec('DELETE FROM phone')
})

const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(base + p, { method, headers: { ...K, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json().catch(() => null)) as VoiceStatus & { error?: string } }
}

/** a device that is on the phone: `got` is what it was told */
let calls = 0
async function dial(threadId: string, { again, phone, hold, played, ring }: { again?: string; phone?: string; ring?: string; played?: Played; /** it doesn't play what it gets */ hold?: true } = {}) {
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
  send({ type: 'start', call, ...(again && { again: true, played }), ...(ring && { ring }), threadId, hands: 'held' })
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

/** a brain that says and does this, in the call and in the chat */
type Does = (text: string) => FakeStep[]
let inCall: Does | null = null
let inChat: Does | null = null
const hand = (title: string): FakeStep => ({ tool: 'hand_over', args: { title, brief: title } })
const aloud = (words: string): FakeStep => ({ tool: 'say_in_call', args: { text: words } })
const own = (threadId: string) => k.s.threads.messages(threadId).messages
const callOf = (c: { got: CallToClient[] }) => (c.got.find((m) => m.type === 'thread') as { threadId: string }).threadId
const entry = (threadId: string) =>
  own(threadId)
    .findLast((m) => m.parts.some((p) => p.type === 'call'))
    ?.parts.find((p) => p.type === 'call')

test('a call: what they say and hear is in a thread of its own, and the chat gets one entry for it', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId)
  await c.say('hello there')
  await waitFor(() => c.audio.length > 0, 3000, 'the answer')
  const callId = callOf(c)
  assert.equal(c.audio[0].readUInt32LE(0), 1)
  assert.equal(k.s.voice.busy(), true)
  assert.equal(k.s.voice.status().callIn, mainThreadId)
  assert.equal(k.s.voice.on()?.threadId, mainThreadId)
  await waitFor(() => !k.s.conversation.isRunning(callId))
  assert.deepEqual(own(mainThreadId), [], 'nothing of it in the chat')
  assert.deepEqual(own(callId)[0].parts, [{ type: 'text', text: 'hello there', spoken: true }])
  assert.match(text(callId)[1], /^assistant: You said/)
  c.send({ type: 'end' })
  await c.closed
  assert.deepEqual(c.ended(), { type: 'ended', reason: 'hung-up', why: null })
  await waitFor(() => own(mainThreadId).length > 0)
  assert.match(lines(mainThreadId).at(-1)!, /^Call · \d+ s$/)
  assert.deepEqual({ ...entry(mainThreadId), ms: 0 }, { type: 'call', threadId: callId, ms: 0, did: [] })
  assert.equal(own(mainThreadId).length, 1)
  assert.equal(waiting(k.s, { answers: true }).filter((m) => m.agent.mainThreadId === mainThreadId).length, 0, 'which is no news to them')
  assert.equal(k.s.voice.busy(), false)
  assert.equal(engines[0].closed, undefined, 'warm for a moment')
  await waitFor(() => engines[0].closed === true)
  const answer = await api('POST', `/api/threads/${callId}/messages`, { text: 'more' })
  assert.equal(answer.status, 400, 'it is over')
})

test('work from a call: its result is heard, the entry says what it was, and what they typed goes on in the chat', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = () => [{ say: 'On it.' }, hand('Find a flight')]
  inChat = (t) => (t.includes('typed this') ? [{ say: 'Read it.' }] : [{ tool: 'get_time' }, aloud('There is one at ten.')])
  const c = await dial(mainThreadId)
  await c.say('find me a flight')
  await waitFor(() => engines[0].spoke.includes('There is one at ten.'), 3000, 'the result')
  assert.deepEqual(engines[0].spoke, ['On it.', 'There is one at ten.'])
  await k.s.conversation.post(mainThreadId, { text: 'typed this', source: 'web' })
  await waitFor(() => text(mainThreadId).includes('assistant: Read it.'))
  await sleep(50)
  assert.equal(engines[0].spoke.length, 2, 'what is written is read')
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => !!entry(mainThreadId))
  assert.deepEqual((entry(mainThreadId) as { did: string[] }).did, ['Find a flight'])
})

test('in a Spanish call the chat is told so, and what it says in English goes back to be said in Spanish', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const briefs: string[] = []
  inCall = () => [{ say: 'El vuelo, voy.' }, hand('Find a flight')]
  inChat = (t) => {
    if (t.includes('reminder')) return [{ say: 'The meeting is at ten.' }, { say: 'El aviso está puesto.' }]
    if (t.includes('typed this')) return [{ say: 'The typed answer is here.' }]
    briefs.push(t)
    return [aloud('The flight is at ten.'), aloud('El vuelo está listo.')]
  }
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  Object.defineProperty(engines[0], 'router', {
    value: { detect: (t: string, last: string) => (/\b(the|is)\b/i.test(t) ? 'en' : /\b(el|está)\b/i.test(t) ? 'es' : last), number: String },
  })
  await c.say('busca el vuelo')
  await waitFor(() => engines[0].spoke.includes('El vuelo está listo.'), 3000, 'the result')
  assert.ok(briefs.some((t) => /The call is in Spanish/.test(t)))
  await waitFor(() => !k.s.conversation.isRunning(mainThreadId))
  await k.s.conversation.post(mainThreadId, { text: 'reminder', source: 'schedule' })
  await waitFor(() => engines[0].spoke.includes('El aviso está puesto.'), 3000, 'the reminder')
  assert.ok(!text(mainThreadId).some((t) => t.includes('meeting')), 'not sent in English')
  await waitFor(() => !k.s.conversation.isRunning(mainThreadId))
  await k.s.conversation.post(mainThreadId, { text: 'typed this', source: 'web' })
  await waitFor(() => text(mainThreadId).includes('assistant: The typed answer is here.'))
  await sleep(50)
  assert.deepEqual(engines[0].spoke, ['El vuelo, voy.', 'El vuelo está listo.', 'El aviso está puesto.'])
  c.send({ type: 'end' })
  await c.closed
})

test('… and in an English call, what the chat says in Spanish goes back to be said in English', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const briefs: string[] = []
  inCall = () => [{ say: 'The flight, on it.' }, hand('Find a flight')]
  inChat = (t) => (briefs.push(t), [aloud('El vuelo está listo.'), aloud('The flight is booked.')])
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  Object.defineProperty(engines[0], 'router', {
    value: { detect: (t: string, last: string) => (/\b(the|is)\b/i.test(t) ? 'en' : /\b(el|está)\b/i.test(t) ? 'es' : last), number: String },
  })
  await c.say('find the flight')
  await waitFor(() => engines[0].spoke.includes('The flight is booked.'), 3000, 'the result')
  assert.ok(briefs.some((t) => /The call is in English/.test(t)))
  assert.deepEqual(engines[0].spoke, ['The flight, on it.', 'The flight is booked.'])
  c.send({ type: 'end' })
  await c.closed
})

test('when it’s over the entry gets the list of what happened, and the transcript shows what they didn’t hear', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const followUps: string[] = []
  inChat = (t) => {
    if (t.includes('They missed this')) followUps.push(t)
    return []
  }
  inCall = (t) => (t.includes('write the list') ? [{ text: '- Not heard yet: Two-hour stop in Rome' }] : [{ say: 'There is one at ten. It has a stop in Rome, for two hours.' }])
  const c = await dial(mainThreadId, { hold: true })
  await c.say('find me a flight')
  await waitFor(() => c.got.filter((m) => m.type === 'clip-end').length === 2)
  const first = c.got.find((m) => m.type === 'clip-end')!
  c.send({ type: 'played', clip: first.clip, ms: 60_000, over: true })
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => !!(entry(mainThreadId) as { noted?: true } | undefined)?.noted)
  assert.deepEqual((entry(mainThreadId) as { did: string[] }).did, ['Two-hour stop in Rome'])
  await waitFor(() => followUps.length > 0)
  assert.match(followUps[0], /They missed this[^]*It has a stop in Rome/)
  assert.doesNotMatch(followUps[0], /There is one at ten/)
  assert.deepEqual(toRead(mainThreadId), ['system: Call'])
  const answer = own(callOf(c)).find((m) => m.role === 'assistant')!
  assert.deepEqual(answer.parts, [{ type: 'text', text: 'There is one at ten. It has a stop in Rome, for two hours.', heard: 'There is one at ten. '.length }])
})

test('work that only wrote a note for itself isn’t called done', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = () => [{ say: 'On it.' }, hand('Find a flight')]
  inChat = () => [{ tool: 'get_time' }, { text: 'No flights at all.' }]
  const c = await dial(mainThreadId)
  await c.say('find me a flight')
  await waitFor(() => engines[0].spoke.length > 1, 3000, 'how it went')
  assert.deepEqual(engines[0].spoke, ['On it.', 'I’m through with that.'])
  c.send({ type: 'end' })
  await c.closed
})

test('work that sent something and then wrote a note: they hear that it’s in the chat', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = () => [{ say: 'On it.' }, hand('Send the list')]
  inChat = () => [{ say: 'Milk, eggs, bread' }, { text: 'Sent the list.' }]
  const c = await dial(mainThreadId)
  await c.say('send me the list')
  await waitFor(() => engines[0].spoke.length > 1, 3000, 'how it went')
  assert.match(engines[0].spoke.slice(1).join(' '), /in the chat/)
  c.send({ type: 'end' })
  await c.closed
})

test('hung up before a result was heard: the main assistant can send a shorter follow-up', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = (t) => (t.includes('find me a flight') ? [{ say: 'On it.' }, hand('Find a flight')] : [])
  inChat = (t) => (t.includes('They missed this') ? [{ say: 'The flight is at ten.' }] : [aloud('There is one at ten.')])
  const c = await dial(mainThreadId, { hold: true })
  await c.say('find me a flight')
  await waitFor(() => text(callOf(c)).includes('assistant: There is one at ten.'))
  await waitFor(() => !k.s.conversation.isRunning(mainThreadId))
  assert.equal(own(mainThreadId).flatMap((m) => m.parts.filter((p) => p.type === 'text' && !p.private)).length, 0)
  c.send({ type: 'end' })
  await c.closed
  const toRead = () => own(mainThreadId).filter((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'text' && !p.private))
  await waitFor(() => toRead().length > 0)
  assert.deepEqual(
    toRead().map((m) => m.parts),
    [[{ type: 'text', text: 'The flight is at ten.' }]],
  )
  assert.equal(waiting(k.s, { answers: true }).filter((m) => m.agent.mainThreadId === mainThreadId).length, 1)
})

/** what is to be read in the chat */
const toRead = (threadId: string) => own(threadId).flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' && !p.private ? [`${m.role}: ${p.text.replace(/ · \d+ s$/, '')}`] : [])))

test('they call back for a result, hear it and say nothing: it isn’t lost', async () => {
  for (const hold of [undefined, true as const]) {
    here()
    const { mainThreadId } = await newAgent(k.s)
    inCall = () => [{ say: 'On it.' }, hand('Find a flight')]
    inChat = (t) => (t.includes('They missed this') ? [] : [{ wait: 60_000 }, aloud('There is one at ten.')])
    const c = await dial(mainThreadId)
    await c.say('find me a flight')
    await waitFor(() => k.s.conversation.workFor(callOf(c)) !== null)
    c.send({ type: 'end' })
    await c.closed
    const again = await dial(mainThreadId, { hold })
    await waitFor(() => again.has('state', 'listening'))
    // what it says when it's there
    k.s.conversation.deliver(callOf(again), { role: 'assistant', parts: [{ type: 'text', text: 'There is one at ten.' }], source: 'call' })
    await waitFor(() => engines.at(-1)!.spoke.includes('There is one at ten.'), 3000, 'the result')
    await sleep(50)
    again.send({ type: 'end' })
    await again.closed
    await waitFor(() => (entry(mainThreadId) as { threadId: string }).threadId === callOf(again))
    await k.s.conversation.interrupt(mainThreadId)
    await sleep(20)
    assert.deepEqual(
      toRead(mainThreadId).filter((l) => l !== 'system: Stopped'),
      ['system: Call', 'system: Call'],
    )
  }
})

test('a result while the models load goes privately to the main assistant only if missed', async () => {
  for (const waits of [true, false]) {
    here()
    const { mainThreadId } = await newAgent(k.s)
    const notes: string[] = []
    inChat = (t) => {
      notes.push(t)
      return []
    }
    let load!: () => void
    startsAfter = new Promise((ok) => (load = ok))
    const c = await dial(mainThreadId)
    await waitFor(() => c.has('thread'))
    k.s.conversation.deliver(callOf(c), { role: 'assistant', parts: [{ type: 'text', text: 'There is one at ten.' }], source: 'call' })
    if (waits) {
      load()
      await waitFor(() => engines.at(-1)?.spoke.includes('There is one at ten.') === true, 3000, 'the result')
      await sleep(30)
    }
    c.send({ type: 'end' })
    await c.closed
    load()
    await waitFor(() => !!entry(mainThreadId))
    if (!waits) await waitFor(() => notes.length > 0)
    assert.equal(notes.length, waits ? 0 : 1)
    if (!waits) assert.match(notes[0], /They missed this[^]*There is one at ten/)
    assert.deepEqual(toRead(mainThreadId), ['system: Call'])
    await k.s.voice.turnOff()
    startsAfter = null
  }
})

test('a result too long to be read aloud is in the chat once, however the call ends', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const long = 'This is a sentence that goes on for a while. '.repeat(20).trim()
  inCall = (t) => (t.includes('look it up') ? [{ say: 'On it.' }, hand('Look it up')] : [])
  inChat = (t) => (t.includes('They missed this') ? [] : [aloud(long)])
  const c = await dial(mainThreadId, { hold: true })
  await c.say('look it up')
  await waitFor(() => toRead(mainThreadId).length > 0)
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => !!entry(mainThreadId))
  await sleep(50)
  assert.deepEqual(toRead(mainThreadId), [`assistant: ${long}`, 'system: Call'])
})

test('typed and handed over in one turn: each has its answer in the chat once', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = (t) => (t.includes('call a cab') ? [hand('Call a cab')] : [])
  inChat = (t) => (t.includes('They missed this') ? [{ say: 'A cab is coming.' }] : [{ wait: 250 }, { say: 'Here is the summary.' }, aloud('A cab is coming.')])
  const c = await dial(mainThreadId, { hold: true })
  await waitFor(() => c.has('state', 'listening'))
  await k.s.conversation.post(mainThreadId, { text: 'summarise this', source: 'web' })
  await waitFor(() => k.s.conversation.isRunning(mainThreadId))
  await sleep(30)
  await c.say('call a cab')
  await waitFor(() => own(callOf(c)).some((m) => m.source === 'call'))
  const answers = () => toRead(mainThreadId).filter((l) => /summary|cab is/.test(l))
  assert.deepEqual(answers(), ['assistant: Here is the summary.'])
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => !!entry(mainThreadId))
  await waitFor(() => answers().length > 1)
  assert.deepEqual(answers(), ['assistant: Here is the summary.', 'assistant: A cab is coming.'])
  assert.ok(!text(callOf(c)).some((l) => l.includes('summary')), 'what they typed is answered in the chat only')
})

test('"stop", and then the end of the call: what was handed over goes on, and comes in the chat', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = () => [{ say: 'On it.' }, hand('Find a flight')]
  inChat = () => [{ tool: 'get_time' }, { wait: 600 }, aloud('There is one at nine.')]
  const c = await dial(mainThreadId)
  await c.say('find me a flight')
  await waitFor(() => k.s.conversation.isRunning(mainThreadId))
  c.send({ type: 'stop' })
  await sleep(100)
  assert.equal(k.s.conversation.isRunning(mainThreadId), true)
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => toRead(mainThreadId).includes('assistant: There is one at nine.'))
})

test('they ask to hang up: it says goodbye and the call is over, and what was handed over goes on', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = (t) => (t.includes('end the call') ? [{ say: 'Bye.' }, { tool: 'hang_up' }] : [{ say: 'On it.' }, hand('Find a flight')])
  inChat = () => [{ tool: 'get_time' }, { wait: 1_500 }, aloud('There is one at nine.')]
  const c = await dial(mainThreadId)
  await c.say('find me a flight')
  await waitFor(() => k.s.conversation.isRunning(mainThreadId))
  await c.say('please end the call')
  await c.closed
  assert.equal(engines.at(-1)!.spoke.at(-1), 'Bye.')
  assert.deepEqual(
    c.got.findLast((m) => m.type === 'ended'),
    { type: 'ended', reason: 'hung-up', why: null },
  )
  await waitFor(() => toRead(mainThreadId).includes('assistant: There is one at nine.'))
})

test('the assistant stops what it handed over, in a turn they had typed into: the call knows that nothing is being done', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = (t) => (t.includes('call a cab') ? [hand('Call a cab')] : [{ tool: 'hand_over', args: { stop: true } }, { say: 'I stopped it.' }])
  inChat = (t) => (t.includes('said to stop') ? [{ say: 'Here is the summary.' }] : [{ tool: 'get_time' }, { wait: 3_000 }, aloud('Never said.')])
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  await k.s.conversation.post(mainThreadId, { text: 'summarise this', source: 'web' })
  await waitFor(() => k.s.threads.eventsAfter(mainThreadId, 0).some((e) => e.data.type === 'TOOL_CALL_RESULT'))
  await c.say('call a cab')
  await waitFor(() => k.s.conversation.workFor(callOf(c)) !== null)
  await waitFor(() => !k.s.conversation.isRunning(callOf(c)))
  await c.say('please do not do that any more')
  await waitFor(() => toRead(mainThreadId).includes('assistant: Here is the summary.'))
  await waitFor(() => engines.at(-1)!.spoke.includes('I stopped it.'))
  await waitFor(() => (c.got.findLast((m) => m.type === 'state') as { doing: string | null }).doing === null, 3000, 'no work')
  assert.ok(!engines.at(-1)!.spoke.some((t) => /summary|Never/.test(t)))
  c.send({ type: 'end' })
  await c.closed
})

test('they call back while the work waits for their OK, and hear that it does', async () => {
  here()
  const { id: agentId, mainThreadId } = await newAgent(k.s)
  inCall = () => [{ say: 'On it.' }, hand('Pay the plumber')]
  inChat = () => [{ tool: 'get_time' }, { wait: 5_000 }]
  const c = await dial(mainThreadId)
  await c.say('pay the plumber')
  await waitFor(() => k.s.conversation.workFor(callOf(c)) !== null)
  const runId = k.s.conversation.workFor(callOf(c))!
  const stop = new AbortController()
  const real = k.s.approvals
  k.s.approvals = createApprovals(k.s)
  try {
    const ctx = { agentId, threadId: mainThreadId, mainThreadId, runId, trigger: 'call', userInitiated: true, signal: stop.signal } as never
    const answer = k.s.approvals.request(ctx, { toolName: 'pay', title: 'Pay the plumber', detail: '', effect: 'money' })
    c.send({ type: 'end' })
    await c.closed
    const asked = () => engines.flatMap((e) => e.spoke).filter((t) => t.startsWith('I need your OK for this: Pay the plumber')).length
    const before = asked()
    const again = await dial(mainThreadId)
    await waitFor(() => asked() === before + 1, 3000, 'the OK')
    stop.abort()
    await answer
    again.send({ type: 'end' })
    await again.closed
  } finally {
    k.s.approvals = real
    await k.s.conversation.interrupt(mainThreadId)
  }
})

test('how it went after they helped on the computer is said in the call, too', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inChat = () => [{ say: 'The table is booked.' }]
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  await k.s.conversation.post(mainThreadId, { text: '', context: 'They finished on the computer: done.', source: 'takeover' })
  await waitFor(() => engines.at(-1)!.spoke.includes('The table is booked.'), 3000, 'it to be said')
  assert.deepEqual(toRead(mainThreadId), ['assistant: The table is booked.'])
  c.send({ type: 'end' })
  await c.closed
})

test('what they said last leads to work after they hung up: the entry says so, too', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  inCall = () => [{ wait: 100 }, hand('Call a cab')]
  inChat = () => [aloud('A cab is coming.')]
  const c = await dial(mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  const e = engines.at(-1)!
  c.send({ type: 'talk', down: true })
  await waitFor(() => c.has('state', 'hearing'))
  e.will('call me a cab', 10)
  c.ws.send(Buffer.alloc(512 * 2 * 10))
  c.send({ type: 'talk', down: false })
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => (entry(mainThreadId) as { did?: string[] })?.did?.[0] === 'Call a cab')
  await waitFor(() => text(mainThreadId).includes('assistant: A cab is coming.'))
  assert.equal(own(mainThreadId).filter((m) => m.parts.some((p) => p.type === 'call')).length, 1)
})

test('during a call nothing rings for what comes in its chat; what is still unseen when it ends does', async () => {
  here()
  const { mainThreadId } = await newAgent(k.s)
  const c = await dial(mainThreadId)
  await c.say('hello there')
  const news = () => waiting(k.s, { answers: true }).filter((m) => m.agent.mainThreadId === mainThreadId).length
  k.s.conversation.deliver(mainThreadId, { role: 'assistant', parts: [{ type: 'text', text: 'Your parcel is here.' }], source: 'watch', push: true })
  await waitFor(() => engines[0].spoke.includes('Your parcel is here.'), 3000, 'it is told in the call')
  assert.equal(news(), 0)
  c.send({ type: 'end' })
  await c.closed
  assert.equal(news(), 1)
})

test('igor was killed in the middle of a call: the chat still tells of it', async () => {
  here()
  const { id, mainThreadId } = await newAgent(k.s)
  const call = k.s.threads.createCall(id, mainThreadId).id
  const empty = k.s.threads.createCall(id, mainThreadId).id
  k.s.conversation.deliver(call, { role: 'assistant', parts: [{ type: 'text', text: 'Hi.' }], source: 'web' })
  k.s.voice.start()
  assert.equal((entry(mainThreadId) as { threadId: string }).threadId, call)
  assert.equal(k.s.threads.get(empty), null)
  k.s.voice.start()
  assert.equal(own(mainThreadId).length, 1, 'once')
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
  // … and again, just before the end of it
  again.ws.terminate()
  await sleep(50)
  const { clip: n } = again.got.find((m) => m.type === 'clip') as { clip: number }
  const heard = await dial(mainThreadId, { again: c.call, played: { clip: n, ms: 60_000, over: true } })
  await waitFor(() => heard.has('state', 'listening'))
  await sleep(50)
  assert.ok(!heard.got.some((m) => m.type === 'clip' && m.text === clip.text), 'the device says that it was heard')
  heard.send({ type: 'end' })
  await heard.closed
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
  await waitFor(() => lines(a.mainThreadId).length === 1)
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
  await waitFor(() => text(callOf(c)).some((t) => t.startsWith('assistant: You said')))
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

/** the assistant calls, from its chat */
const callsThem = (o: Partial<{ topic: string; opening: string; brief: string }> = {}): FakeStep => ({
  tool: 'call_user',
  args: { topic: 'Rain on Saturday', opening: 'Hi, it is about the picnic.', brief: 'Dry on Sunday, the meadow is free then.', ...o },
})
const ringing = async () => {
  await waitFor(() => !!k.s.voice.ringing(), 3000, 'it to ring')
  return k.s.voice.ringing()!
}
const outcome = (threadId: string) => {
  const m = k.s.threads.messages(threadId).messages.findLast((x) => x.parts.some((p) => p.type === 'tool' && p.name === 'call_user'))
  const part = m?.parts.find((p) => p.type === 'tool' && p.name === 'call_user')
  return part?.type === 'tool' ? (part.result ?? '') : ''
}

test('the assistant calls: they pick up, it speaks first and knows why, and its chat is told', async () => {
  here()
  const a = await newAgent(k.s, 'Marlow')
  await api('PATCH', `/api/agents/${a.id}`, { ringtone: 'porch' })
  inChat = (t) => (t.includes('look at the weather') ? [callsThem()] : [])
  let prompt = ''
  inCall = (t) => (t.includes('Sunday it is') ? [{ text: 'Sunday, then.' }] : [])
  const build = k.s.agents.buildSystemPrompt
  k.s.agents.buildSystemPrompt = (agent, o) => {
    const p = build(agent, o)
    if (o.threadKind === 'call') prompt = p
    return p
  }
  await k.s.conversation.post(a.mainThreadId, { text: 'look at the weather', source: 'web' })
  const ring = await ringing()
  assert.deepEqual({ ...ring, id: '' }, { id: '', chat: a.mainThreadId, from: 'Marlow', avatar: null, folder: 'marlow', path: '/a/marlow', topic: 'Rain on Saturday', ringtone: 'porch', isLoud: true })
  assert.deepEqual((await api('GET', '/api/voice/ring')).json, ring)
  assert.equal(k.s.voice.busy(), true)

  const c = await dial(a.mainThreadId, { ring: ring.id })
  await waitFor(() => c.got.some((m) => m.type === 'clip' && m.text === 'Hi, it is about the picnic.'))
  c.send({ type: 'connected' })
  await sleep(1250)
  assert.deepEqual(
    c.got.flatMap((m) => (m.type === 'clip' ? [m.text] : [])),
    ['Hi, it is about the picnic.'],
  )
  assert.equal(
    own(callOf(c)).some((m) => m.context?.includes('short, natural greeting')),
    false,
  )
  await waitFor(() => outcome(a.mainThreadId).startsWith('They picked up'))
  assert.equal(k.s.voice.ringing(), null)
  const late = await dial(a.mainThreadId, { ring: ring.id })
  await late.closed
  assert.match(String((late.ended() as { why: string }).why), /somewhere else/)
  assert.equal(c.ended(), undefined)

  await c.say('Sunday it is')
  await waitFor(() => c.got.some((m) => m.type === 'clip' && m.text === 'Sunday, then.'))
  k.s.agents.buildSystemPrompt = build
  assert.match(prompt, /it's you who called them.*“Rain on Saturday”[^]*the meadow is free then/)
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => lines(a.mainThreadId).length === 1)
  assert.match(lines(a.mainThreadId)[0], /^Call/)
})

test('they pick up, hear why and hang up: the chat knows that they did', async () => {
  here()
  const a = await newAgent(k.s)
  inChat = () => [callsThem()]
  await k.s.conversation.post(a.mainThreadId, { text: 'go', source: 'web' })
  const c = await dial(a.mainThreadId, { ring: (await ringing()).id })
  await waitFor(() => c.has('clip-end'))
  await sleep(30)
  c.send({ type: 'end' })
  await c.closed
  const entry = () => own(a.mainThreadId).flatMap((m) => m.parts.filter((p) => p.type === 'call'))[0]
  await waitFor(() => !!entry()?.noted)
  assert.deepEqual(entry().did, ['Rain on Saturday'])
})

test('nobody picks up, or they don’t want to: the assistant is told which', async () => {
  here()
  const a = await newAgent(k.s)
  inChat = () => [callsThem()]
  await k.s.conversation.post(a.mainThreadId, { text: 'one', source: 'web' })
  const { id } = await ringing()
  assert.equal((await api('POST', `/api/voice/ring/${id}`, { did: 'decline' })).status, 200)
  await waitFor(() => outcome(a.mainThreadId).startsWith('They declined'))
  assert.deepEqual(lines(a.mainThreadId), [])
  assert.equal((await api('POST', `/api/voice/ring/${id}`, { did: 'rings' })).status, 404)
  await waitFor(() => !k.s.conversation.isRunning(a.mainThreadId))

  for (const n of [1, 2]) {
    await k.s.conversation.post(a.mainThreadId, { text: 'again', source: 'web' })
    await waitFor(() => lines(a.mainThreadId).length === n && !k.s.conversation.isRunning(a.mainThreadId))
  }
  assert.equal(lines(a.mainThreadId)[0], 'Missed call · Rain on Saturday')
  assert.match(outcome(a.mainThreadId), /^Nobody picked up/)
  assert.equal(k.s.voice.ringing(), null)
  assert.equal(k.s.voice.busy(), false)
})

test('it doesn’t ring while they’re on the phone, and stops when the turn that calls is stopped', async () => {
  here()
  const a = await newAgent(k.s)
  const b = await newAgent(k.s)
  inChat = () => [callsThem()]
  const c = await dial(b.mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  await k.s.conversation.post(a.mainThreadId, { text: 'go', source: 'web' })
  await waitFor(() => outcome(a.mainThreadId).includes('on the phone with another'))
  c.send({ type: 'end' })
  await c.closed
  await waitFor(() => !k.s.conversation.isRunning(a.mainThreadId))
  await k.s.conversation.post(a.mainThreadId, { text: 'go on', source: 'web' })
  await ringing()
  await k.s.conversation.interrupt(a.mainThreadId)
  await waitFor(() => !k.s.voice.ringing() && !k.s.conversation.isRunning(a.mainThreadId))
  assert.deepEqual(
    lines(a.mainThreadId).filter((l) => l.startsWith('Missed')),
    [],
    'they stopped it: that’s no missed call',
  )
})

test('work from a call ends by calling them back: what it says first is what came of it', async () => {
  here()
  const a = await newAgent(k.s)
  inCall = (t) => (t.includes('call me back') ? [hand('look at the site')] : [])
  inChat = (t) => (t.includes('look at the site') ? [{ wait: 200 }, callsThem()] : [])
  const c = await dial(a.mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  await c.say('look at it and call me back')
  await waitFor(() => k.s.conversation.isRunning(a.mainThreadId))
  c.send({ type: 'end' })
  await c.closed
  const back = await dial(a.mainThreadId, { ring: (await ringing()).id })
  await waitFor(() => outcome(a.mainThreadId).startsWith('They picked up') && !k.s.conversation.isRunning(a.mainThreadId))
  await waitFor(() => back.has('clip-end'))
  await sleep(150)
  assert.deepEqual(
    back.got.flatMap((m) => (m.type === 'clip' ? [m.text] : [])),
    ['Hi, it is about the picnic.'],
  )
  back.send({ type: 'end' })
  await back.closed
  // the chat's next turn knows whose call that was
  let told = ''
  inChat = (t) => ((told = t), [])
  await k.s.conversation.post(a.mainThreadId, { text: 'and now', source: 'web' })
  await waitFor(() => told.includes('and now'))
  assert.match(told, /you two talked on the phone[^]*the call you made with call_user, about “Rain on Saturday”/)
})

test('who asks for the next call hears of it when it rings, gets loud and is over', async () => {
  here()
  const a = await newAgent(k.s)
  const ask = async (seen: string) => (await api('GET', `/api/voice/ring?seen=${encodeURIComponent(seen)}`)).json as unknown as { id: string; isLoud: boolean } | null
  const first = ask('-')
  await sleep(40)
  void k.s.voice.ring(a.mainThreadId, { topic: 'x', opening: 'y', brief: '' })
  const ring = (await first)!
  assert.equal(ring.id, k.s.voice.ringing()!.id)
  assert.equal(await ask(`${ring.id}!`), null)
})

test('ringtones: one for all, and one of their own', async () => {
  assert.equal((await api('GET', '/api/voice')).json.ringtone, 'ripple')
  assert.equal((await api('PUT', '/api/voice', { ringtone: 'orbit' })).json.ringtone, 'orbit')
  assert.equal((await api('PUT', '/api/voice', { ringtone: 'noise' })).status, 400)
  const a = await newAgent(k.s)
  assert.equal(a.ringtone, null)
  assert.equal((await api('PATCH', `/api/agents/${a.id}`, { ringtone: 'noise' })).status, 400)
  await api('PATCH', `/api/agents/${a.id}`, { ringtone: 'hop' })
  assert.equal(k.s.agents.get(a.id)!.ringtone, 'hop')
  await api('PATCH', `/api/agents/${a.id}`, { ringtone: null })
  assert.equal(k.s.agents.get(a.id)!.ringtone, null)
})

test('multilingual is opt-in, and a failed download leaves English ready', async () => {
  here()
  assert.equal(k.s.voice.status().multilingual, false)
  download.fail = 'Offline'
  await api('PUT', '/api/voice', { multilingual: true })
  await waitFor(() => k.s.voice.status().state === 'ready')
  assert.equal(k.s.voice.status().multilingual, false)
  download.fail = undefined
  await api('PUT', '/api/voice', { multilingual: true })
  await waitFor(() => k.s.voice.status().multilingual === true)
  assert.equal((await api('PUT', '/api/voice', { multilingual: false })).json.multilingual, false)
  assert.equal(k.s.voice.status().state, 'ready')
})

test('Spanish is in the chosen voice; an older install gets the missing ones by itself, and calls work meanwhile', async () => {
  here()
  const es = path.join(dir, 'multi')
  fs.mkdirSync(es)
  fs.writeFileSync(path.join(es, 'pack.json'), '{"version":1}')
  fs.writeFileSync(path.join(es, 'alba.safetensors'), '')
  const { mainThreadId } = await newAgent(k.s)
  const call = async () => {
    const c = await dial(mainThreadId)
    await waitFor(() => c.has('state', 'listening'))
    c.send({ type: 'end' })
    await c.closed
    return [engines.at(-1)!.voice, engines.at(-1)!.spanish]
  }
  await api('PUT', '/api/voice', { voice: 'jane' })
  assert.deepEqual(await call(), ['jane', undefined], 'English only')
  download.fail = 'No connection.'
  await api('PUT', '/api/voice', { multilingual: true })
  assert.deepEqual(await call(), ['jane', 'alba'])
  assert.equal(k.s.voice.status().multilingual, true)
  let go!: () => void
  download = { files: voices.map((v) => `${v.id}.safetensors`), hold: new Promise((ok) => (go = () => ok(null))) }
  assert.deepEqual(await call(), ['jane', 'alba'])
  assert.equal(k.s.voice.status().state, 'ready', 'while they come')
  go()
  await waitFor(() => fs.existsSync(path.join(es, 'jane.safetensors')))
  assert.deepEqual(await call(), ['jane', 'jane'])
  await api('PUT', '/api/voice', { voice: 'paul' })
  assert.deepEqual(await call(), ['paul', 'paul'])
  await api('PUT', '/api/voice', { voice: 'alba', multilingual: false })
  await api('PUT', '/api/voice', { voice: 'alba' })
})

test('a silent outgoing call prompts the model once without adding words from the caller', async () => {
  here()
  const a = await newAgent(k.s)
  let requests = 0
  inCall = (t) => {
    if (!t.includes('short, natural greeting')) return []
    requests++
    return [{ say: 'Good morning, what’s new?' }]
  }
  const c = await dial(a.mainThreadId)
  await waitFor(() => c.has('state', 'listening'))
  c.send({ type: 'connected' })
  c.send({ type: 'connected' })
  try {
    await waitFor(() => c.got.some((m) => m.type === 'clip' && m.text.includes('Good morning')), 3500, 'the generated greeting')
    assert.equal(requests, 1)
    assert.equal(
      own(callOf(c)).some((m) => m.role === 'user'),
      false,
    )
  } finally {
    c.send({ type: 'end' })
    await c.closed
  }
})

test('the caller interrupts a greeting still being generated without losing the first question', async () => {
  here()
  const a = await newAgent(k.s)
  let started = false
  inCall = (t) => {
    if (t.includes('first question')) return [{ say: 'Here is the answer.' }]
    if (t.includes('short, natural greeting')) {
      started = true
      return [{ wait: 1500 }, { say: 'Hello there.' }]
    }
    return []
  }
  const c = await dial(a.mainThreadId)
  try {
    await waitFor(() => c.has('state', 'listening'))
    c.send({ type: 'connected' })
    await waitFor(() => started, 3000)
    await c.say('first question')
    await waitFor(() => c.got.some((m) => m.type === 'clip' && m.text === 'Here is the answer.'), 4000)
    assert.deepEqual(
      c.got.flatMap((m) => (m.type === 'clip' ? [m.text] : [])),
      ['Here is the answer.'],
    )
  } finally {
    c.send({ type: 'end' })
    await c.closed
  }
})
