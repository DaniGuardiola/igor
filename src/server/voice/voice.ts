// Voice: whether calls work here (the pack), and the call that is on. One at a time, whichever assistant and device it's with:
// the models are chunky, and an owner has one mouth. docs/architecture.md, "Calls".
import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { z } from 'zod'
import { ringtoneOf, type Ringtone } from '@shared/ring'
import { ALIVE_MS, BACK_MS, callLength, UP_RATE, type CallToClient, type CallToServer, type VoiceStatus } from '@shared/voice'
import { IgorEvent, type Message, type MessagePart } from '@shared/types'
import { bus } from '../bus'
import { settings, updateSettings } from '../config'
import { logger } from '../log'
import { isPhone } from '../http/routes/phones'
import { follow, hasPhones } from '../push'
import type { Services, VoiceService } from '../services'
import { handedIn } from '../threads/call-record'
import { noteReason } from '../threads/calls'
import { quoted } from '../threads/quoted'
import { clip } from '../threads/visible'
import { USER_SOURCES } from '../tools/types'
import { Call, type Chat, type Device, type Ended, type Left } from './call'
import { markHeard, type Stretch } from './speech'
import { sample, startEngine, type Engine } from './engine'
import { createRings, type Reason, type RingTimes } from './ring'
import { bilingualFiles, bilingualSize, getPack, hasSpanishVoices, isHere, packDir, removePack, SIZE, spanishVoice, unsupported, voices } from './pack'

const log = logger('voice')

/** the models stay for a while after a call: people call back */
const WARM_MS = 60_000
/** heard while the models still load, at most */
const EARLY = UP_RATE * 2 * 30
/** more than this waits to be sent: it isn't listening any more */
const STUCK = 8_000_000

const hands = z.enum(['free', 'held'])
const played = z.object({ clip: z.number(), ms: z.number(), over: z.boolean() })
const fromClient = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    call: z.string().min(1).max(64),
    again: z.boolean().optional(),
    threadId: z.string().max(64),
    hands,
    played: played.optional(),
    ring: z.string().max(64).optional(),
  }),
  z.object({ type: z.literal('connected') }),
  z.object({ type: z.literal('hands'), hands }),
  z.object({ type: z.literal('talk'), down: z.boolean() }),
  z.object({ type: z.literal('mute'), on: z.boolean() }),
  played.extend({ type: z.literal('played') }),
  z.object({ type: z.literal('stop') }),
  z.object({ type: z.literal('end') }),
]) satisfies z.ZodType<CallToServer>

function parse(data: RawData): CallToServer | null {
  try {
    return fromClient.parse(JSON.parse(data.toString()))
  } catch {
    return null
  }
}

interface Options {
  dir?: string
  cannot?: () => string | null
  get?: typeof getPack
  start?: typeof startEngine
  warmMs?: number
  backMs?: number
  rings?: Partial<RingTimes>
}

/** what somebody is on the phone with */
interface Line {
  /** the phone it is, when it's one that can be taken off the list */
  phone: string | null
  send(m: CallToClient): void
  audio(clip: number, pcm: Buffer): void
  /** says why, and closes */
  over(reason: Ended, why: string | null): void
}

/** A call. It outlives its line: one that breaks is taken up again, and another device can go on with it. */
interface Talk {
  outgoing: boolean
  /** from the device that began it, or has it now: only that one may take it up again by itself */
  id: string
  /** the main chat */
  threadId: string
  /** the call's own thread: what is said in it */
  callId: string
  began: number
  hands: 'free' | 'held'
  /** what of it they can read in the chat by now */
  written: Set<string>
  /** null: it broke, at `brokenAt` */
  line: Line | null
  brokenAt: number
  timer?: NodeJS.Timeout
  /** null: the models still load; what comes meanwhile */
  call: Call | null
  early: (Buffer | CallToServer)[]
  heard: number
  letGo: () => void
  /** they hear what is written, so no phone rings for it */
  unfollow: () => void
  /** what they didn't hear of an answer, for whoever reads it later */
  missed: (of: string, stretches: Stretch[]) => void
  unmark: () => void
}

export function createVoice(
  s: Services,
  { dir = packDir, cannot = unsupported, get = getPack, start = startEngine, warmMs = WARM_MS, backMs = BACK_MS, rings: ringTimes }: Options = {},
): VoiceService {
  const why = cannot()
  const extra = path.join(dir, 'multi')
  const multilingual = () => settings().voice.multilingual === true && isHere(extra)
  let getting: { extra?: boolean; stop: AbortController; done: number; over: Promise<void> } | null = null
  let failed: string | null = null

  // ── the pack ─────────────────────────────────────────────────────────────

  const voice = () => voices.find((v) => v.id === settings().voice.voice)?.id ?? voices[0].id
  let isLeaving = false
  const isReady = () => !why && !getting && !isLeaving && isHere(dir)

  const status = (): VoiceStatus => ({
    state: why ? 'unsupported' : getting ? 'getting' : isReady() ? 'ready' : 'off',
    why: why ?? failed,
    done: getting?.done ?? 0,
    size: getting?.extra ? bilingualSize : SIZE,
    multilingual: multilingual(),
    addingLanguage: getting?.extra ?? false,
    voice: voice(),
    voices,
    ringtone: ringtoneOf(settings().voice.ringtone),
    callIn: on?.threadId ?? null,
  })

  let toldAt = 0
  const changed = () => {
    toldAt = Date.now()
    bus.publish({ type: 'voice.changed' })
  }

  function setMultilingual(enabled: boolean): VoiceStatus {
    if (on || rings.isOn) throw new Error('Change the language after the call.')
    if (getting?.extra && !enabled) {
      getting.stop.abort()
      return status()
    }
    if (!isReady()) throw new Error('Turn on calls first.')
    failed = null
    if (enabled && !isHere(extra)) {
      const mine = { extra: true, stop: new AbortController(), done: 0, over: Promise.resolve() }
      getting = mine
      const signal = mine.stop.signal
      mine.over = get({
        dir: extra,
        files: bilingualFiles,
        signal,
        progress: (done) => {
          mine.done = done
          if (Date.now() - toldAt > 1000) changed()
        },
      })
        .then(() => {
          if (!signal.aborted) updateSettings({ voice: { multilingual: true } })
        })
        .catch((e: Error) => {
          if (!signal.aborted) failed = e.message
        })
        .finally(() => {
          getting = null
          changed()
        })
    } else {
      updateSettings({ voice: { multilingual: enabled } })
      addVoices()
    }
    void letEngineGo()
    changed()
    return status()
  }

  let adding: { stop: AbortController; over: Promise<void> } | null = null
  /** Spanish voices that a newer igor has: calls go on meanwhile, and without them when that fails. */
  function addVoices() {
    if (adding || isLeaving || !multilingual() || hasSpanishVoices(extra)) return
    const stop = new AbortController()
    const over = get({ dir: extra, files: bilingualFiles, signal: stop.signal })
      .catch((e) => log.warn('could not get the Spanish voices', e))
      .finally(() => (adding = null))
    adding = { stop, over }
  }

  function turnOn(): VoiceStatus {
    if (why || getting || isLeaving || isHere(dir)) return status()
    failed = null
    const mine = { stop: new AbortController(), done: 0, over: Promise.resolve() }
    getting = mine
    const { signal } = mine.stop
    const progress = (done: number) => {
      mine.done = done
      if (Date.now() - toldAt > 1_000) changed()
    }
    mine.over = get({ dir, signal, progress })
      .catch((e: Error) => {
        if (signal.aborted) return
        log.warn('could not get the voice pack', e)
        failed = e.message
      })
      .finally(() => {
        getting = null
        changed()
      })
    changed()
    return status()
  }

  async function turnOff(): Promise<VoiceStatus> {
    isLeaving = true
    try {
      getting?.stop.abort()
      adding?.stop.abort()
      await getting?.over
      await adding?.over
      rings.stop()
      end('hung-up')
      await letEngineGo()
      if (settings().voice.multilingual) updateSettings({ voice: { multilingual: false } })
      removePack(dir)
      failed = null
    } finally {
      isLeaving = false
    }
    changed()
    return status()
  }

  // ── the models, while there's a call and a moment longer ─────────────────

  let engine: { voice: string; is: Promise<Engine> } | null = null
  let cooling: NodeJS.Timeout | undefined

  function engineNow(): Promise<Engine> {
    clearTimeout(cooling)
    const v = voice()
    // tried again with each call
    addVoices()
    const spanish = multilingual() ? spanishVoice(v, extra) : undefined
    const key = spanish ? `${v}+${spanish}` : v
    if (engine?.voice === key) return engine.is
    const before = letEngineGo()
    const mine = {
      voice: key,
      is: before.then(async () => {
        const e = await start(v, { dir, spanish })
        e.onGone = () => {
          if (engine === mine) engine = null
          end('failed', 'The voice stopped working. Call again, or go on in writing.')
        }
        return e
      }),
    }
    mine.is.catch(() => engine === mine && (engine = null))
    engine = mine
    return mine.is
  }

  /** nobody needs them right now */
  function cool() {
    clearTimeout(cooling)
    cooling = setTimeout(() => void letEngineGo(), warmMs)
    cooling.unref()
  }

  async function letEngineGo() {
    clearTimeout(cooling)
    const { is } = engine ?? {}
    engine = null
    await (await is?.catch(() => null))?.close()
  }

  const samples = new Map<string, Buffer>()
  async function sampleOf(id: string): Promise<Buffer | null> {
    if (!isReady() || !voices.some((v) => v.id === id)) return null
    const has = samples.get(id)
    if (has) return has
    const e = await start(id, { dir, hears: false })
    try {
      const wav = await sample(e, 'Hi! This is what I sound like when we talk.')
      samples.set(id, wav)
      return wav
    } finally {
      await e.close()
    }
  }

  // ── the assistant calls ──────────────────────────────────────────────────

  const rings = createRings(() => bus.publish({ type: 'ring.changed' }), ringTimes)

  async function ring(threadId: string, reason: Reason, signal?: AbortSignal) {
    const thread = s.threads.get(threadId)
    const agent = thread?.kind === 'main' ? s.agents.get(thread.agentId) : null
    if (!agent) throw new Error('This chat is gone.')
    if (!isReady()) throw new Error('Calls are off here.')
    if (on) throw new Error(on.threadId === threadId ? 'They’re on the phone with you already.' : 'They’re on the phone with another of their assistants.')
    if (rings.isOn) throw new Error('Another of their assistants is calling them right now.')
    const { name, avatar, folder = agent.slug, slug, ringtone } = agent
    const over = rings.begin({ chat: threadId, from: name, avatar, folder, path: `/a/${slug}`, ringtone: ringtoneOf(ringtone ?? settings().voice.ringtone) }, reason, hasPhones())
    const stop = () => rings.stop()
    signal?.addEventListener('abort', stop, { once: true })
    // so that it can speak as soon as they pick up
    engineNow().catch((e) => log.warn('the voice isn’t ready for a call', e))
    try {
      return await over
    } finally {
      signal?.removeEventListener('abort', stop)
      if (!on) cool()
    }
  }

  // ── the call ─────────────────────────────────────────────────────────────

  let on: Talk | null = null

  /** The call is over, wherever it is. */
  function end(reason: Ended, words: string | null = null) {
    // it says so itself, through `finish`
    if (on?.call) on.call.end(reason, words)
    else if (on) finish(on, reason, words)
  }

  /** what came in a call by itself, before there was anybody to say it */
  const cameBefore = (callId: string) => s.threads.messages(callId).messages.filter((m) => m.role === 'assistant' && !m.runId)

  function finish(talk: Talk, reason: Ended, words: string | null, rest?: Left) {
    if (on !== talk) return
    const left = rest ?? { last: Promise.resolve(false), unheard: cameBefore(talk.callId).flatMap((m) => (m.source === 'call' ? [m.id] : [])), heard: null }
    on = null
    clearTimeout(talk.timer)
    talk.letGo()
    talk.unfollow()
    cool()
    const ms = (talk.line ? Date.now() : talk.brokenAt) - talk.began
    void left.last.then((isLast) => settle(talk, ms, left, isLast)).catch((e) => log.error('could not note a call', e))
    log.info(`a call ended (${talk.line ? reason : 'the line broke'}) after ${callLength(ms)}`)
    changed()
    talk.line?.over(reason, words)
  }

  /** What a call leaves in its chat: that there was one, and what they didn't hear of it any more. */
  function settle(talk: Talk, ms: number, { unheard, heard }: Left, isTold: boolean) {
    const { callId, threadId } = talk
    if (!s.threads.get(callId)) return talk.unmark()
    // nobody said anything
    if (!s.threads.messages(callId, { limit: 1 }).messages.length) {
      talk.unmark()
      return s.threads.dropCall(callId)
    }
    enter(threadId, callId, ms)
    // the turn that takes what they said last knows that they're gone; one that was answering them doesn't
    const left = heard === null || isTold ? null : heard ? `[Of your last answer they heard only: "${heard}"]` : '[They heard nothing of your last answer.]'
    const isAtIt = left !== null && s.conversation.isRunning(callId)
    if (isAtIt) void s.conversation.post(callId, { text: '', context: left, source: 'system' }).catch((e) => log.warn('could not tell the assistant that they hung up', e))
    // what they said last may lead to something, too
    whenQuiet(callId, () => {
      talk.unmark()
      const missed = missedAtEnd(talk, unheard, left !== null)
      s.conversation.sumUp(callId, isAtIt ? null : left)
      if (missed)
        whenQuiet(callId, () => {
          const context = `[igor · They missed this as the call ended. If it still matters and isn't already in the chat, send a short follow-up with send_to_user. Otherwise say nothing.]\n${quoted(clip(missed, 2000))}`
          void s.conversation.post(threadId, { text: '', source: 'system', context }).catch((e) => log.warn('could not pass on the end of the call', e))
        })
    })
  }

  /** Only the interrupted answer and pending results. Earlier interruptions were handled in the call. */
  function missedAtEnd(talk: Talk, unheard: string[], cutOff: boolean) {
    const messages = cutOff ? s.threads.messages(talk.callId, { limit: 200 }).messages : []
    const last = messages.findLast((m) => m.role === 'user' || (m.role === 'assistant' && m.runId))
    const ids = new Set(unheard)
    if (last?.role === 'assistant') ids.add(last.id)
    return [...ids]
      .flatMap((id) => {
        if (talk.written.has(id)) return []
        const m = s.threads.findMessage(id)
        if (m?.role !== 'assistant') return []
        // A result that never started has no playback mark.
        return m.parts.flatMap((p) => {
          if (p.type !== 'text' || p.private) return []
          if (p.heard == null && id === last?.id) return []
          return [p.text.slice(p.heard ?? 0)]
        })
      })
      .join('\n')
      .trim()
  }

  const entryOf = (callId: string, ms: number, did: string[]): MessagePart[] => [
    { type: 'text', text: `Call · ${callLength(ms)}` },
    { type: 'call', threadId: callId, ms, did },
  ]
  function enter(threadId: string, callId: string, ms: number) {
    s.conversation.deliver(threadId, { role: 'system', parts: entryOf(callId, ms, handedIn(callId)), source: 'system' })
  }

  /** Something that was said in the call goes in the chat, to read; once. */
  function put({ threadId, written }: Talk, messageId: string) {
    if (written.has(messageId)) return
    written.add(messageId)
    const text = (s.threads.findMessage(messageId)?.parts ?? []).flatMap((p) => (p.type === 'text' ? [{ type: 'text' as const, text: p.text }] : []))
    if (text.length) s.conversation.deliver(threadId, { role: 'assistant', parts: text, source: 'call', push: true })
  }

  /** Marks what they didn't hear, in a message that is there or in one that will be once its turn is over. */
  function marks(callId: string): Pick<Talk, 'missed' | 'unmark'> {
    const all = new Map<string, Stretch[]>()
    const mark = (m: Message) => {
      const stretches = all.get(m.id) ?? all.get(m.runId ?? '')
      const parts = stretches && markHeard(m.parts, stretches)
      if (parts && JSON.stringify(parts) !== JSON.stringify(m.parts)) s.threads.setParts(m.id, parts)
    }
    const off = bus.onThread(callId, (ev) => {
      if (ev.type === 'CUSTOM' && ev.data.name === IgorEvent.message && (ev.data.value as Message).role === 'assistant') mark(ev.data.value as Message)
    })
    return {
      missed(of, stretches) {
        all.set(of, stretches)
        const m = s.threads.findMessage(of) ?? s.threads.messages(callId).messages.findLast((x) => x.role === 'assistant' && x.runId === of)
        if (m) mark(m)
      },
      unmark: off,
    }
  }

  /** once its last turn is over */
  function whenQuiet(callId: string, fn: () => void) {
    const off = bus.on((e) => {
      if (e.type !== 'thread.changed' || e.threadId !== callId || s.conversation.isRunning(callId)) return
      off()
      fn()
    })
    if (!s.conversation.isRunning(callId)) {
      off()
      fn()
    }
  }

  function broke(talk: Talk, line: Line) {
    // it's on another one by now
    if (on !== talk || talk.line !== line) return
    talk.line = null
    talk.brokenAt = Date.now()
    talk.unfollow()
    talk.call?.away()
    talk.timer = setTimeout(() => on === talk && end('hung-up'), backMs)
  }

  const chatOf = (talk: Talk): Chat => {
    const { threadId, callId } = talk
    return {
      async say(text, context) {
        await s.conversation.post(callId, { text, context, source: 'web', spoken: true })
      },
      cutIn: () => s.conversation.cutIn(callId),
      stop: () => s.conversation.interrupt(callId),
      isRunning: () => s.conversation.isRunning(callId),
      onEvent: (fn) => bus.onThread(callId, (ev) => fn(ev.data)),
      onWork: (fn) =>
        bus.onThread(threadId, (ev) => {
          const m = ev.data.value as Message
          if (ev.type === 'CUSTOM' && (ev.data.name === IgorEvent.message || ev.data.name === IgorEvent.sent)) tellNews(talk, m)
          else fn(ev.data, ev.runId)
        }),
      put: (messageId) => put(talk, messageId),
      missed: (of, stretches) => talk.missed(of, stretches),
    }
  }

  /**
   * What the assistant sent them by itself meanwhile (a reminder, what a helper found, how it went after they helped on the computer) is
   * said in the call, too. Answers to what they wrote are not, and what came of the call's own work was.
   */
  function isNews(talk: Talk, m: Pick<Message, 'source' | 'taskId' | 'runId'>) {
    const isAnswer = USER_SOURCES.has(m.source) && m.source !== 'takeover'
    return !isAnswer && m.taskId !== talk.callId && !(m.runId && m.runId === s.conversation.workFor(talk.callId))
  }
  function tellNews(talk: Talk, m: Message) {
    if (m.role !== 'assistant' || !isNews(talk, m)) return
    const parts = m.parts.flatMap((p) => (p.type === 'text' && !p.private ? [{ type: 'text' as const, text: p.text }] : []))
    if (parts.length) s.conversation.deliver(talk.callId, { role: 'assistant', parts, source: m.source })
  }

  const deviceOf = (line: Line): Device => ({
    send(m) {
      // `finish` says it, once everything is put down
      if (m.type !== 'ended') line.send(m)
    },
    audio: line.audio,
  })

  /** A device calls, or is back: the call it's on from now on, or null. */
  function pickUp(line: Line, m: Extract<CallToServer, { type: 'start' }>): Talk | null {
    const { threadId, hands } = m
    const no = (reason: Ended, words: string) => (line.over(reason, words), null)
    // it dials again by itself, maybe hours later, with nobody there: only while the call is still its own
    if (m.again && on?.id !== m.call) return on ? no('moved', 'The call goes on somewhere else.') : no('hung-up', 'The call is over.')
    if (!isReady()) return no('failed', 'Calls are off. Turn them on in Settings, under Calls.')
    const main = s.threads.get(threadId)
    if (main?.kind !== 'main') return no('failed', 'This chat is gone.')
    if (m.ring && !m.again && on?.threadId === threadId && on.id !== m.call) return no('moved', 'You picked up somewhere else.')
    // or a link from anywhere could turn their microphone on
    if (m.ring && !m.again && !rings.knows(threadId, m.ring)) return no('hung-up', 'That call is over.')
    if (on?.threadId === threadId) {
      const talk = on
      const before = talk.line
      if (!before) clearTimeout(talk.timer)
      talk.unfollow()
      Object.assign(talk, { line, hands, id: m.call, unfollow: follow(threadId) })
      before?.over('moved', 'The call goes on somewhere else.')
      // what the other one had pressed is over, too
      talk.early = talk.early.filter(Buffer.isBuffer)
      if (talk.call) talk.call.back(deviceOf(line), hands, m.again ? m.played : undefined)
      else line.send({ type: 'state', state: 'starting', doing: null })
      line.send({ type: 'thread', threadId: talk.callId })
      changed()
      return talk
    }
    end('moved', 'The call goes on somewhere else.')
    const callId = s.threads.createCall(main.agentId, threadId).id
    const reason = rings.pickUp(threadId, m.ring)
    // another one that rings doesn't get through now
    rings.stop('missed')
    if (reason) noteReason(callId, reason)
    if (reason) s.conversation.deliver(callId, { role: 'assistant', parts: [{ type: 'text', text: reason.opening }], source: 'call' })
    const talk: Talk = {
      outgoing: !reason && !m.ring,
      ...marks(callId),
      id: m.call,
      threadId,
      callId,
      began: Date.now(),
      hands,
      written: new Set(),
      line,
      brokenAt: 0,
      call: null,
      early: [],
      heard: 0,
      letGo: s.conversation.hold(callId),
      unfollow: follow(threadId),
    }
    on = talk
    changed()
    line.send({ type: 'state', state: 'starting', doing: null })
    line.send({ type: 'thread', threadId: callId })
    void answer(talk)
    return talk
  }

  /** … as soon as the models are there */
  async function answer(talk: Talk) {
    let e: Engine
    try {
      e = await engineNow()
    } catch (err) {
      log.error('a call could not start', err)
      return finish(talk, 'failed', 'The voice didn’t start. Try again; if it stays like this, turn calls off and on again in Settings.')
    }
    if (on !== talk) return
    const work = s.conversation.workFor(talk.callId)
    const agentId = s.threads.get(talk.threadId)?.agentId
    const nobody: Device = { send() {}, audio() {} }
    talk.call = new Call(e, talk.line ? deviceOf(talk.line) : nobody, chatOf(talk), {
      hands: talk.hands,
      greet: talk.outgoing
        ? async () => {
            await s.conversation.post(talk.callId, {
              source: 'system',
              text: '',
              context: '[The caller just connected and has not spoken. Give one short, natural greeting in your own words and wait for them. Do not use tools.]',
            })
          }
        : undefined,
      onEnd: (reason, words, left) => finish(talk, reason, words, left),
      waiting: cameBefore(talk.callId),
      work,
      approval: work ? s.approvals.pending(agentId).find((a) => a.runId === work) : null,
    })
    for (const m of talk.early.splice(0)) take(talk, m)
    if (!talk.line) talk.call.away()
  }

  function take(talk: Talk, m: Buffer | CallToServer) {
    const { call } = talk
    if (!call) {
      if (Buffer.isBuffer(m) && (talk.heard += m.length) > EARLY) return
      talk.early.push(m)
    } else if (Buffer.isBuffer(m)) call.mic(m)
    else if (m.type === 'connected') call.connected()
    else if (m.type === 'hands') call.setHands((talk.hands = m.hands))
    else if (m.type === 'talk') call.talk(m.down)
    else if (m.type === 'mute') call.mute(m.on)
    else if (m.type === 'played') call.played(m.clip, m.ms, m.over)
    else if (m.type === 'stop') call.stop()
  }

  function connected(ws: WebSocket, phone: string | null) {
    let talk: Talk | null = null
    let isAlive = true
    const line: Line = {
      phone,
      send(m) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m))
      },
      audio(clip, pcm) {
        if (ws.readyState !== ws.OPEN) return
        const head = Buffer.alloc(4)
        head.writeUInt32LE(clip)
        ws.send(Buffer.concat([head, pcm]))
      },
      over(reason, why) {
        line.send({ type: 'ended', reason, why })
        ws.close()
      },
    }
    const isMine = () => talk !== null && on === talk && talk.line === line
    let beats = 0
    const heartbeat = setInterval(() => {
      if (ws.bufferedAmount > STUCK) return ws.terminate()
      // a page never sees a ping
      line.send({ type: 'alive' })
      if (++beats % 2) return
      if (!isAlive) return ws.terminate()
      isAlive = false
      ws.ping()
    }, ALIVE_MS)

    ws.on('pong', () => (isAlive = true))
    ws.on('message', (data: RawData, isBinary: boolean) => {
      isAlive = true
      if (isBinary) {
        const pcm = data as Buffer
        if (isMine() && pcm.length % 2 === 0) take(talk!, pcm)
        return
      }
      const m = parse(data)
      if (!m) return
      if (m.type === 'end') return isMine() ? end('hung-up') : ws.close()
      if (m.type !== 'start') return void (isMine() && take(talk!, m))
      talk ??= pickUp(line, m)
    })
    ws.on('close', () => {
      clearInterval(heartbeat)
      if (talk) broke(talk, line)
    })
    ws.on('error', () => ws.terminate())
  }

  bus.on((ev) => {
    if (ev.type === 'agents.changed' && rings.now && !s.threads.get(rings.now.chat)) rings.stop()
    if (!on) return
    if (ev.type === 'agents.changed' && !s.threads.get(on.threadId)) end('failed', 'This chat is gone.')
    if (ev.type === 'phones.changed' && on.line?.phone && !isPhone(on.line.phone)) end('hung-up')
  })

  // audio doesn't get smaller by being deflated
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false })

  return {
    status,
    turnOn,
    turnOff,
    setMultilingual,
    setVoice(id) {
      if (!voices.some((v) => v.id === id)) throw new Error('There is no such voice.')
      updateSettings({ voice: { voice: id } })
      // the call that is on keeps its own
      if (!on) void letEngineGo()
      changed()
      return status()
    },
    setRingtone(id: Ringtone) {
      updateSettings({ voice: { ringtone: id } })
      changed()
      return status()
    },
    ring,
    ringing: () => rings.now,
    ringSaid: rings.said,
    sample: sampleOf,
    upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer, phone: string | null) => wss.handleUpgrade(req, socket, head, (ws) => connected(ws, phone)),
    busy: () => on !== null || rings.isOn,
    spokenIn: (threadId) => {
      const language = on?.threadId === threadId && on.call?.spokenIn
      return language ? (language === 'es' ? 'Spanish' : 'English') : null
    },
    isForeign: (threadId, text, message) => !!on?.call && on.threadId === threadId && (!message || isNews(on, message)) && on.call.isForeign(text, !!message),
    on: () => on && { threadId: on.threadId, since: new Date(on.began).toISOString() },
    start() {
      // igor was killed in the middle of these
      for (const { id, parentThreadId, createdAt } of s.threads.callsWithoutEntry()) {
        const last = s.threads.messages(id, { limit: 1 }).messages.at(-1)
        if (last) {
          enter(parentThreadId!, id, Date.parse(last.createdAt) - Date.parse(createdAt))
          whenQuiet(id, () => s.conversation.sumUp(id, null))
        } else s.threads.dropCall(id)
      }
      // the folder is there from the moment they turn it on: igor was stopped meanwhile, or needs newer models
      if (fs.existsSync(dir)) turnOn()
      addVoices()
    },
    async stop() {
      getting?.stop.abort()
      adding?.stop.abort()
      rings.stop()
      end('failed', 'igor is starting again. Call again in a moment.')
      await letEngineGo()
      wss.close()
    },
  }
}
