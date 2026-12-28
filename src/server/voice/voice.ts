// Voice: whether calls work here (the pack), and the call that is on. One at a time, whichever assistant and device it's with:
// the models are chunky, and an owner has one mouth. docs/architecture.md, "Calls".
import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { z } from 'zod'
import { callLength, UP_RATE, type CallToClient, type CallToServer, type VoiceStatus } from '@shared/voice'
import { IgorEvent } from '@shared/types'
import { bus } from '../bus'
import { settings, updateSettings } from '../config'
import { now } from '../db'
import { logger } from '../log'
import { follow } from '../push'
import type { Services, VoiceService } from '../services'
import { Call, type Chat } from './call'
import { sample, startEngine, type Engine } from './engine'
import { getPack, isHere, packDir, removePack, SIZE, unsupported, voices } from './pack'

const log = logger('voice')

/** the models stay for a while after a call: people call back */
const WARM_MS = 60_000
/** a phone that changes networks is back within this, and it's the same call */
const BACK_MS = 20_000
/** a device that doesn't answer a ping within this is gone */
const HEARTBEAT_MS = 10_000
/** heard while the models still load, at most */
const EARLY = UP_RATE * 2 * 30
/** more than this waits to be sent: it isn't listening any more */
const STUCK = 8_000_000

const hands = z.enum(['free', 'held'])
const fromClient = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), threadId: z.string().max(64), hands }),
  z.object({ type: z.literal('hands'), hands }),
  z.object({ type: z.literal('talk'), down: z.boolean() }),
  z.object({ type: z.literal('mute'), on: z.boolean() }),
  z.object({ type: z.literal('played'), clip: z.number(), ms: z.number(), over: z.boolean() }),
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
}

/** a call as the chat remembers it: one that broke off and came back is one */
interface Talk {
  threadId: string
  began: number
  /** something was said in it */
  wasUsed: boolean
  /** it moved to another device */
  goesOn: boolean
}

export function createVoice(s: Services, { dir = packDir, cannot = unsupported, get = getPack, start = startEngine, warmMs = WARM_MS, backMs = BACK_MS }: Options = {}): VoiceService {
  const why = cannot()
  let getting: { stop: AbortController; done: number; over: Promise<void> } | null = null
  let failed: string | null = null

  // ── the pack ─────────────────────────────────────────────────────────────

  const voice = () => voices.find((v) => v.id === settings().voice.voice)?.id ?? voices[0].id
  const isReady = () => !why && !getting && isHere(dir)

  const status = (): VoiceStatus => ({
    state: why ? 'unsupported' : getting ? 'getting' : isHere(dir) ? 'ready' : 'off',
    why: why ?? failed,
    done: getting?.done ?? 0,
    size: SIZE,
    voice: voice(),
    voices,
    callIn: on?.talk.threadId ?? null,
  })

  let toldAt = 0
  const changed = () => {
    toldAt = Date.now()
    bus.publish({ type: 'voice.changed' })
  }

  function turnOn(): VoiceStatus {
    if (why || getting || isHere(dir)) return status()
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
    getting?.stop.abort()
    await getting?.over
    on?.end('hung-up')
    await letEngineGo()
    removePack(dir)
    failed = null
    changed()
    return status()
  }

  // ── the models, while there's a call and a moment longer ─────────────────

  let engine: { voice: string; is: Promise<Engine> } | null = null
  let cooling: NodeJS.Timeout | undefined

  function engineNow(): Promise<Engine> {
    clearTimeout(cooling)
    const v = voice()
    if (engine?.voice === v) return engine.is
    const before = letEngineGo()
    const mine = {
      voice: v,
      is: before.then(async () => {
        const e = await start(v, { dir })
        e.onGone = () => {
          if (engine === mine) engine = null
          on?.end('failed', 'The voice stopped working. Call again, or go on in writing.')
        }
        return e
      }),
    }
    mine.is.catch(() => engine === mine && (engine = null))
    engine = mine
    return mine.is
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

  // ── the call ─────────────────────────────────────────────────────────────

  let on: { talk: Talk; end: Call['end'] } | null = null
  /** broken off a moment ago */
  let broken: { talk: Talk; timer: NodeJS.Timeout } | null = null

  /** The chat says that there was a call, and how long. */
  function leaveLine({ threadId, began, wasUsed, goesOn }: Talk) {
    if (!wasUsed || goesOn || !s.threads.get(threadId)) return
    s.conversation.deliver(threadId, { role: 'system', parts: [{ type: 'text', text: `Voice chat · ${callLength(Date.now() - began)}` }], source: 'system' })
  }
  function settle() {
    if (!broken) return
    clearTimeout(broken.timer)
    leaveLine(broken.talk)
    broken = null
  }

  const chatOf = (talk: Talk): Chat => {
    const { threadId } = talk
    return {
      async say(text, context) {
        talk.wasUsed = true
        await s.conversation.post(threadId, { text, context, source: 'web', spoken: true })
      },
      cutIn: () => s.conversation.cutIn(threadId),
      stop: () => s.conversation.interrupt(threadId),
      isRunning: () => s.conversation.isRunning(threadId),
      isQuiet: () => s.conversation.isQuiet(threadId),
      onEvent: (fn) =>
        bus.onThread(threadId, (ev) => {
          fn(ev.data)
          // they hear it, so it isn't news: no phone rings for it
          if (ev.type === 'CUSTOM' && (ev.data.name === IgorEvent.message || ev.data.name === IgorEvent.sent)) s.threads.markRead(threadId, now())
        }),
    }
  }

  function connected(ws: WebSocket) {
    let mine: NonNullable<typeof on> | null = null
    let call: Call | null = null
    /** what came before the models were ready */
    let early: (Buffer | CallToServer)[] = []
    let heard = 0
    let isAlive = true
    /** it's over because they, or igor, ended it, and not because the line broke */
    let wasEnded = false

    const send = (m: CallToClient) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m))
    }
    const heartbeat = setInterval(() => {
      if (!isAlive || ws.bufferedAmount > STUCK) return ws.terminate()
      isAlive = false
      ws.ping()
    }, HEARTBEAT_MS)
    const refuse = (reason: 'failed' | 'moved' | 'hung-up', words: string | null) => {
      send({ type: 'ended', reason, why: words })
      ws.close()
    }

    async function begin(threadId: string, hands: 'free' | 'held') {
      if (!isReady()) return refuse('failed', 'Calls are off. Turn them on in Settings, under Calls.')
      if (s.threads.get(threadId)?.kind !== 'main') return refuse('failed', 'This chat is gone.')
      // from another device, or from this one before anybody noticed that its line was dead
      const before = on?.talk
      if (before) before.goesOn = before.threadId === threadId
      on?.end('moved', 'The call goes on somewhere else.')
      if (broken?.talk.threadId !== threadId) settle()
      const talk = broken?.talk ?? (before?.goesOn ? before : { threadId, began: Date.now(), wasUsed: false, goesOn: false })
      talk.goesOn = false
      clearTimeout(broken?.timer)
      broken = null
      const letGo = [s.conversation.hold(threadId), follow(threadId)]
      const over: Call['end'] = (reason, words = null) => {
        if (on !== mine) return
        on = null
        for (const f of letGo) f()
        cooling = setTimeout(() => void letEngineGo(), warmMs)
        cooling.unref()
        if (wasEnded) leaveLine(talk)
        else broken = { talk, timer: setTimeout(settle, backMs) }
        log.info(`a call ended (${wasEnded ? reason : 'the line broke'}) after ${callLength(Date.now() - talk.began)}`)
        changed()
        refuse(reason as 'failed', words)
      }
      const isMine =
        (mine =
        on =
          {
            talk,
            end(reason, words) {
              wasEnded = true
              if (call) call.end(reason, words)
              else over(reason, words)
            },
          })
      changed()
      send({ type: 'state', state: 'starting', doing: null })
      let e: Engine
      try {
        e = await engineNow()
      } catch (err) {
        log.error('a call could not start', err)
        return isMine.end('failed', 'The voice didn’t start. Try again; if it stays like this, turn calls off and on again in Settings.')
      }
      if (on !== isMine) return
      call = new Call(
        e,
        {
          send(m) {
            // `over` says it, once everything is put down
            if (m.type !== 'ended') send(m)
          },
          audio(clip, pcm) {
            if (ws.readyState !== ws.OPEN) return
            const head = Buffer.alloc(4)
            head.writeUInt32LE(clip)
            ws.send(Buffer.concat([head, pcm]))
          },
        },
        chatOf(talk),
        {
          hands,
          onEnd(reason, words) {
            // ten quiet minutes end it, too
            wasEnded ||= reason === 'silence'
            over(reason, words)
          },
        },
      )
      for (const m of early) take(m)
      early = []
    }

    function take(m: Buffer | CallToServer) {
      if (!call) {
        if (Buffer.isBuffer(m) && (heard += m.length) > EARLY) return
        early.push(m)
      } else if (Buffer.isBuffer(m)) call.mic(m)
      else if (m.type === 'hands') call.setHands(m.hands)
      else if (m.type === 'talk') call.talk(m.down)
      else if (m.type === 'mute') call.mute(m.on)
      else if (m.type === 'played') call.played(m.clip, m.ms, m.over)
      else if (m.type === 'stop') call.stop()
    }

    ws.on('pong', () => (isAlive = true))
    ws.on('message', (data: RawData, isBinary: boolean) => {
      isAlive = true
      if (isBinary) {
        const pcm = data as Buffer
        if (mine && pcm.length % 2 === 0) take(pcm)
        return
      }
      const m = parse(data)
      if (!m) return
      if (m.type === 'end') return mine ? mine.end('hung-up') : ws.close()
      if (m.type !== 'start') return mine && take(m)
      if (!mine) void begin(m.threadId, m.hands)
    })
    ws.on('close', () => {
      clearInterval(heartbeat)
      if (!mine || on !== mine) return
      if (call) call.end('hung-up')
      else mine.end('hung-up')
    })
    ws.on('error', () => ws.terminate())
  }

  // audio doesn't get smaller by being deflated
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false })

  return {
    status,
    turnOn,
    turnOff,
    setVoice(id) {
      if (!voices.some((v) => v.id === id)) throw new Error('There is no such voice.')
      updateSettings({ voice: { voice: id } })
      // the call that is on keeps its own
      if (!on) void letEngineGo()
      changed()
      return status()
    },
    sample: sampleOf,
    upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => wss.handleUpgrade(req, socket, head, connected),
    busy: () => on !== null,
    start() {
      // the folder is there from the moment they turn it on: igor was stopped meanwhile, or needs newer models
      if (fs.existsSync(dir)) turnOn()
    },
    async stop() {
      getting?.stop.abort()
      on?.end('failed', 'igor is starting again. Call again in a moment.')
      settle()
      await letEngineGo()
      wss.close()
    },
  }
}
