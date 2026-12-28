// One call: whose turn it is, what is said to the assistant, and what is said to its owner. It knows neither the models
// (Engine), nor the chat (Chat), nor what the call is on (Device). docs/architecture.md, "Calls".
import type { CallState, CallToClient } from '@shared/voice'
import { IgorEvent, type Approval, type Message, type MessagePart } from '@shared/types'
import { cleanToolName } from '@shared/fold'
import { describeTool } from '@shared/tool-labels'
import { downMs, type Engine } from './engine'
import { afterEcho, countWords, isEcho, isNod, isSound, isStop, isWait, Listener, patience, PAUSE_S } from './hearing'
import { Sentences, spoken } from './speech'

/** Where the call is: the page, or the phone. */
export interface Device {
  send(m: CallToClient): void
  audio(clip: number, pcm: Buffer): void
}

/** The chat the call is about. */
export interface Chat {
  /** they said this. `context`: only for the assistant */
  say(text: string, context?: string): Promise<void>
  /** they talk over it (ConversationService.cutIn) */
  cutIn(): boolean
  /** the Stop button */
  stop(): Promise<void>
  isRunning(): boolean
  /** the turn that goes on isn't one of theirs */
  isQuiet(): boolean
  onEvent(fn: (ev: Record<string, unknown>) => void): () => void
}

export interface CallOptions {
  hands: 'free' | 'held'
  /** `last`: what they said just before is still on its way into the chat */
  onEnd(reason: Ended, why: string | null, last?: Promise<unknown>): void
  /** tests have a clock of their own */
  now?: () => number
  after?: (ms: number, fn: () => void) => () => void
}
export type Ended = Extract<CallToClient, { type: 'ended' }>['reason']

/** Nobody says anything for this long, and nothing is being done: they have left. */
const LEFT_MS = 10 * 60_000
/** The device sends no sound for this long, not even silence. */
const DEAF_MS = 1_500
/** It began to work and hasn't said a word: igor says what it does. (It's told to say so itself, and mostly does.) */
const WORDLESS_MS = 800
/** nothing at all yet, not even work */
const SLOW_MS = 4_000
/** quiet while it works for this long: that it still does. Then less and less often */
const STILL = [15_000, 25_000, 40_000, 60_000]
/** an answer longer than this is read in the chat */
const MOST = 700
/** made this far ahead of what is playing */
const AHEAD_MS = 15_000
/** the voice still hangs in the room */
const RINGS_MS = 400
const TICK_MS = 500

interface Clip {
  n: number
  text: string
  /** part of an answer, and not a word of igor's own */
  isReply: boolean
  ms: number
  played: number
  over: boolean
}

const LINES = {
  more: 'The rest is in the chat.',
  wrong: 'Something went wrong. What it was is in the chat.',
  done: 'That’s done.',
  inChat: 'That’s done. It’s in the chat.',
  moment: 'One moment.',
  still: 'Still working on it.',
  waits: 'I’m waiting for your OK, on the screen.',
  stopped: 'Okay, I’ve stopped.',
  lost: 'Sorry, that didn’t get through. Say it again?',
  ok: (title: string) => `I need your OK for this: ${title}. It’s on the screen.`,
}

export class Call {
  private now: () => number
  private after: (ms: number, fn: () => void) => () => void
  private isOver = false
  private offEvents: () => void
  private hands: 'free' | 'held'
  private began: number

  // ── what they say ──
  private listener: Listener
  /** goes up when they begin or pause: words that were asked for before don't count */
  private moment = 0
  /** what they're saying began while the assistant's voice was in the room */
  private isOverVoice: boolean | /** and went on when it was quiet: that is no echo */ 'after' = false
  /** the button is down since this sample */
  private heldFrom: number | null = null
  /** … and since this one, when what they said the last time isn't words yet */
  private unheard: number | null = null
  /** they paused after this part, and it isn't words yet */
  private asked: { from: number; to: number } | null = null
  /** the device is gone, maybe for a moment */
  private isAway = false
  /** said, and about to be passed on, unless they go on */
  private pending: string | null = null
  /** on its way to the assistant */
  private asking = 0
  private posting: Promise<unknown> = Promise.resolve()
  private cancelPending = () => {}
  private cancelPeek = () => {}
  private cancelDeaf = () => {}

  // ── what is said to them ──
  private sentences = new Sentences()
  private queue: { text: string; isReply: boolean }[] = []
  private clips: Clip[] = []
  private clipN = 0
  private making: AbortController | null = null
  private wake = () => {}
  private isDucked = false
  /** what the voice said last, and when it ended: for telling its echo */
  private said = { text: '', at: 0 }
  /** they talked over it: how much of the answer they had heard, until the assistant knows */
  private cut: string | null = null
  private read = 0

  // ── the turn that goes on ──
  private run: {
    id: string
    isPrivate: boolean
    tools: Map<string, string>
    used: number
    /** they heard something of it */ spoke: boolean
    /** … since its last tool */ saidSince: boolean
    sent: boolean
  } | null = null
  /** not a word of this message any more: they talked over it */
  private skip: string | null = null
  private message: string | null = null
  private approval: { id: string } | null = null
  private quietSince: number
  private stills = 0
  private lastSign: number
  private shown = ''

  constructor(
    private engine: Engine,
    private device: Device,
    private chat: Chat,
    private o: CallOptions,
  ) {
    this.now = o.now ?? Date.now
    this.after =
      o.after ??
      ((ms, fn) => {
        const t = setTimeout(fn, ms)
        return () => clearTimeout(t)
      })
    this.hands = o.hands
    this.began = this.quietSince = this.lastSign = this.now()
    this.listener = new Listener({ begin: () => this.begin(), pause: (from, to) => void this.pause(from, to) }, engine.at)
    engine.onSpeech = (p, at) => {
      if (this.hands === 'free') this.listener.frame(p, at)
    }
    if (chat.isRunning()) this.run = this.newRun('', chat.isQuiet())
    this.offEvents = chat.onEvent((ev) => this.event(ev))
    this.tick()
    void this.makeClips()
    this.show()
  }

  get length() {
    return this.now() - this.began
  }

  // ── from the device ──────────────────────────────────────────────────────

  mic(pcm: Buffer) {
    if (this.isOver) return
    this.engine.hear(pcm)
    // a microphone that stops sending says nothing, not even that they're done
    this.cancelDeaf()
    this.cancelDeaf = this.after(DEAF_MS, () => this.mute(true))
  }

  setHands(hands: 'free' | 'held') {
    if (hands === this.hands) return
    this.hands = hands
    this.moment++
    this.cancelPeek()
    this.cancelPending()
    this.listener.taken(this.engine.at)
    this.heldFrom = this.unheard = this.asked = null
    this.letGo()
  }

  /** The line broke. The call waits: nothing is said to nobody, and what they had said still counts. */
  away() {
    if (this.isAway || this.isOver) return
    this.isAway = true
    this.cancelPeek()
    this.cancelDeaf()
    this.moment++
    const span = this.open()
    this.heldFrom = this.unheard = this.asked = null
    this.listener.taken(this.engine.at)
    this.making?.abort()
    if (span) void this.words(span.from, span.to).then((text) => this.wasSaid(text, span.isButton))
    else this.sayPending()
  }

  /** what they said, or are saying, that isn't words yet */
  private open() {
    const from = this.unheard ?? this.heldFrom
    if (from !== null) return { from, to: this.engine.at, isButton: true }
    const span = this.listener.speaking ? this.listener.span : this.asked
    return span && { ...span, isButton: false }
  }

  /** No more of it comes: the line is gone, or the call. */
  private wasSaid(text: string, isButton: boolean) {
    // who listens to it says that, too
    const isNothing = !countWords(text) || (!isButton && (isSound(text) || (this.isSounding() && isNod(text))))
    if (isNothing) this.sayPending()
    else this.take(text, true)
  }

  /** They're back, on the same device or another one. It hears again what was cut off in the middle. */
  back(device: Device, hands: 'free' | 'held') {
    this.away()
    this.device = device
    this.isAway = false
    this.isDucked = false
    this.lastSign = this.quietSince = this.now()
    const rest = this.clips.filter((c) => !c.over)
    this.clips = this.clips.filter((c) => c.over)
    this.queue.unshift(...rest.map(({ text, isReply }) => ({ text, isReply })))
    this.setHands(hands)
    this.shown = ''
    this.wake()
    this.show()
  }

  private sayPending() {
    if (this.pending === null) return
    this.cancelPending()
    this.pass()
  }

  /** the button is held, or let go */
  talk(down: boolean) {
    if (this.hands !== 'held' || this.isOver || down === (this.heldFrom !== null)) return
    this.lastSign = this.now()
    if (down) {
      this.heldFrom = this.engine.at
      this.asked = null
      this.isOverVoice = false
      this.cancelPending()
      this.hush()
      this.show()
      return
    }
    const from = (this.unheard ??= this.heldFrom!)
    const to = this.engine.at
    this.heldFrom = null
    const my = ++this.moment
    void this.words(from, to).then((text) => {
      if (my !== this.moment || this.isOver) return
      this.unheard = null
      this.take([this.pending, text].filter(Boolean).join(' '), true)
    })
    this.show()
  }

  /** nothing more comes for now: what they said until here is all of it */
  mute(on: boolean) {
    if (on && !this.isOver) this.engine.hear(Buffer.alloc(16_000 * 2 * 0.7))
  }

  played(n: number, ms: number, over: boolean) {
    const clip = this.clips.find((c) => c.n === n)
    if (!clip) return
    clip.played = Math.max(clip.played, ms)
    clip.over ||= over
    this.quietSince = this.lastSign = this.now()
    if (over) this.said = { text: this.saying(), at: this.now() }
    this.wake()
    this.show()
  }

  /** the Stop button, or the word: no more talking and no more work */
  stop() {
    const worked = !!this.run?.used && this.chat.isRunning()
    this.pending = null
    this.cancelPending()
    this.hush()
    this.listener.taken(this.engine.at)
    if (this.chat.isRunning()) void this.chat.stop().catch(() => {})
    if (worked) this.line(LINES.stopped)
    this.show()
  }

  end(reason: Ended, why: string | null = null) {
    if (this.isOver) return
    // they said it, and hung up before the pause was over, or before it was words. Half a sentence they didn't want to finish
    const isWhole = (text: string | null) => text !== null && patience(text) < 1_000
    const isDown = this.heldFrom !== null
    const span = reason === 'failed' ? null : this.open()
    if (reason === 'failed' || !isWhole(this.pending)) this.pending = null
    let last: Promise<unknown> | undefined
    if (span)
      last = this.words(span.from, span.to).then((text) => {
        this.wasSaid((span.isButton && !isDown) || isWhole(text) ? text : '', span.isButton)
        return this.posting
      })
    else this.sayPending()
    this.isOver = true
    this.cancelPending()
    this.cancelPeek()
    this.cancelDeaf()
    this.offEvents()
    this.engine.onSpeech = null
    this.making?.abort()
    this.queue = []
    this.wake()
    this.device.send({ type: 'ended', reason, why })
    this.o.onEnd(reason, why, last)
  }

  // ── hearing them ─────────────────────────────────────────────────────────

  private words = (from: number, to: number) => this.engine.words(from, to).catch(() => '')

  private isSounding = () => this.clips.some((c) => c.ms > 0 && !c.over)
  /** what the voice is saying and what it said just before, or said last */
  private saying = () => {
    const now = this.clips.findIndex((c) => !c.over)
    return (
      this.clips
        .slice(0, now < 0 ? undefined : now + 1)
        .slice(-2)
        .map((c) => c.text)
        .join(' ') || this.said.text
    )
  }

  private begin() {
    this.moment++
    this.cancelPending()
    this.lastSign = this.now()
    this.isOverVoice = this.now() - this.said.at < RINGS_MS
    if (this.isSounding()) this.overlap()
    this.show()
  }

  /** they and the voice speak at once */
  private overlap() {
    this.isOverVoice = true
    this.duck(true)
    this.peek(450)
  }

  /** While they talk over the voice: is that somebody speaking to it? Then it's quiet at once, and not when they're done. */
  private peek(ms: number) {
    this.cancelPeek()
    this.cancelPeek = this.after(ms, () => {
      const { span } = this.listener
      if (!this.listener.speaking || !span || !this.isSounding()) return
      const my = this.moment
      void this.words(span.from, span.to).then((text) => {
        if (my !== this.moment || this.isOver || !this.isSounding()) return
        const isTalk = countWords(text) > 1 && !isSound(text) && !isNod(text)
        if (isStop(text) || isWait(text) || (isTalk && !isEcho(text, this.saying()))) this.hush()
        else this.peek(300)
        this.show()
      })
    })
  }

  private async pause(from: number, to: number) {
    this.cancelPeek()
    const my = ++this.moment
    this.lastSign = this.now()
    // an echo ends with the voice: who goes on after it is somebody
    if (this.isOverVoice && !this.isSounding() && this.now() - PAUSE_S * 1_000 > this.said.at + RINGS_MS) this.isOverVoice = 'after'
    this.asked = { from, to }
    const text = await this.words(from, to)
    // they went on: it's heard again, whole
    if (my !== this.moment || this.isOver) return
    this.asked = null
    this.take(text)
  }

  /** They paused after saying this. */
  private take(text: string, isAll = false) {
    const isBusy = this.isSounding() || this.chat.isRunning()
    if (isStop(text) && (isBusy || this.cut !== null)) return this.stop()
    if (isWait(text) && (isBusy || this.cut !== null)) {
      this.hush()
      return this.letGo()
    }
    if (!countWords(text) || (this.isOverVoice === true && isEcho(text, this.saying()))) return this.letGo()
    if (this.isOverVoice) text = afterEcho(text, this.saying()) || text
    if (!isAll && (isSound(text) || (this.isSounding() && isNod(text)))) {
      // maybe the beginning of something: what follows soon is heard together with it
      this.duck(false)
      this.cancelPending = this.after(1_200, () => this.letGo())
      this.wake()
      return this.show()
    }
    this.hush()
    this.pending = text
    if (isAll) return this.pass(false)
    this.cancelPending = this.after(patience(text), () => this.pass())
    this.show()
  }

  /** That was nothing. What they had said before it still goes. */
  private letGo() {
    this.duck(false)
    if (this.pending !== null) this.cancelPending = this.after(patience(this.pending), () => this.pass())
    else this.listener.taken()
    this.show()
    this.wake()
  }

  /** It's the assistant's turn. */
  private pass(takes = true) {
    const text = this.pending
    this.pending = null
    // `away` did: what came since is new
    if (takes) this.listener.taken()
    if (text === null) return
    // an answer that only talks ends here; one that has begun to work hears it on the way
    if (this.chat.cutIn()) {
      this.queue = []
      this.sentences.end()
      this.skip = this.message
    }
    const context =
      this.cut === null ? undefined : this.cut ? `[They talked over you. Of your last answer they heard only: "${this.cut}"]` : '[They talked over you, and heard nothing of your last answer.]'
    this.cut = null
    this.read = 0
    this.stills = 0
    this.quietSince = this.lastSign = this.now()
    this.device.send({ type: 'taken' })
    this.asking++
    this.posting = this.chat
      .say(text, context)
      .catch(() => this.line(LINES.lost))
      .finally(() => {
        this.asking--
        this.show()
      })
    this.wake()
    this.show()
  }

  // ── speaking to them ─────────────────────────────────────────────────────

  private duck(on: boolean) {
    if (on === this.isDucked) return
    this.isDucked = on
    this.device.send({ type: 'duck', on })
  }

  /** Not another word of what is being said, or was about to be. */
  private hush() {
    const wasReply = this.clips.some((c) => c.isReply && !c.over) || this.queue.some((q) => q.isReply)
    if (wasReply) this.cut = this.heard()
    if (this.isSounding()) this.said = { text: this.saying(), at: this.now() }
    this.queue = []
    this.sentences.end()
    this.skip = this.message
    this.making?.abort()
    if (this.clips.some((c) => !c.over)) {
      this.device.send({ type: 'hush', upTo: this.clipN })
      // it's loud again by itself
      this.isDucked = false
    }
    this.clips = []
    this.duck(false)
  }

  /** The words of the answer that were played: the end of them is enough to know where it was. */
  private heard(): string {
    const all: string[] = []
    for (const c of this.clips) {
      if (!c.isReply) continue
      const words = c.text.split(' ')
      all.push(...(c.over ? words : words.slice(0, Math.floor(words.length * Math.min(1, c.ms ? c.played / c.ms : 0)))))
    }
    return (all.length > 40 ? '…' : '') + all.slice(-40).join(' ')
  }

  private line(text: string) {
    this.queue.push({ text: spoken(text), isReply: false })
    this.wake()
  }

  private reply(texts: string[]) {
    for (const t of texts) {
      const text = spoken(t)
      if (!text || this.read < 0) continue
      this.read += text.length
      if (this.run) this.run.spoke = this.run.saidSince = true
      if (this.read > MOST) {
        this.read = -1
        this.queue.push({ text: LINES.more, isReply: false })
      } else this.queue.push({ text, isReply: true })
    }
    this.wake()
  }

  /** they speak, or have just spoken: it's not the moment to begin a sentence */
  private isTheirs = () => this.listener.speaking || this.pending !== null || this.heldFrom !== null

  private async makeClips() {
    while (!this.isOver) {
      const ahead = this.clips.reduce((ms, c) => ms + (c.over ? 0 : c.ms - c.played), 0)
      if (!this.queue.length || this.isAway || this.isTheirs() || ahead > AHEAD_MS) {
        await new Promise<void>((r) => (this.wake = r))
        continue
      }
      const { text, isReply } = this.queue.shift()!
      const clip: Clip = { n: ++this.clipN, text, isReply, ms: 0, played: 0, over: false }
      this.clips.push(clip)
      const making = (this.making = new AbortController())
      this.device.send({ type: 'clip', clip: clip.n, text })
      try {
        for await (const pcm of this.engine.speak(text, making.signal)) {
          if (making.signal.aborted) break
          const isFirst = !clip.ms
          clip.ms += downMs(pcm.length)
          this.device.audio(clip.n, pcm)
          // they began while it was being made
          if (isFirst && this.listener.speaking && !this.isDucked) this.overlap()
          this.show()
        }
      } catch {
        // it was hushed, or the voice is gone (onGone says so)
      }
      // nothing came: nobody will say that it was played
      if (!clip.ms && !making.signal.aborted) clip.over = true
      if (!making.signal.aborted) this.device.send({ type: 'clip-end', clip: clip.n })
      if (this.making === making) this.making = null
    }
  }

  // ── what goes on in the chat ─────────────────────────────────────────────

  private newRun = (id: string, isPrivate: boolean) => ({ id, isPrivate, tools: new Map<string, string>(), used: 0, spoke: false, saidSince: false, sent: false })

  private event(ev: Record<string, unknown>) {
    if (this.isOver || ev.subagentRunId) return
    if (ev.type === 'CUSTOM') this.igorEvent(String(ev.name), ev.value as Record<string, unknown>)
    else if (this.run && !this.run.isPrivate) this.modelEvent(ev, this.run)
    this.show()
  }

  private modelEvent(ev: Record<string, unknown>, run: NonNullable<Call['run']>) {
    const id = String(ev.messageId ?? '')
    switch (ev.type) {
      case 'TEXT_MESSAGE_START':
        // the owner's own words, given back
        if (ev.role && ev.role !== 'assistant') this.skip = id
        // Codex counts its messages from the start in every turn: this is another one than what they talked over
        else if (id === this.skip) this.skip = null
        return
      case 'TEXT_MESSAGE_CONTENT':
      case 'TEXT_MESSAGE_CHUNK':
        this.message = id
        if (id !== this.skip) this.reply(this.sentences.add(String(ev.delta ?? '')))
        return
      case 'TEXT_MESSAGE_END':
        return this.reply(this.sentences.end())
      case 'TOOL_CALL_START': {
        this.reply(this.sentences.end())
        const name = cleanToolName(String(ev.toolCallName ?? ''))
        if (name === 'send_to_user') run.sent = true
        if (!run.used++) this.after(WORDLESS_MS, () => this.run === run && !run.spoke && this.stillAtIt())
        run.saidSince = false
        this.read = 0
        run.tools.set(String(ev.toolCallId), describeTool({ name, args: '', status: 'running', words: ev.words as never }).label)
        return
      }
      case 'TOOL_CALL_RESULT':
        run.tools.delete(String(ev.toolCallId))
    }
  }

  private igorEvent(name: string, value: Record<string, unknown>) {
    if (name === IgorEvent.run) {
      const id = String(value.runId)
      if (value.status !== 'running') return this.runOver(String(value.status))
      // the owner wrote into one of its own: it's theirs from now on
      if (this.run?.id === id) this.run.isPrivate = !!value.private
      else {
        this.run = this.newRun(id, !!value.private)
        this.read = 0
      }
    } else if (name === IgorEvent.approval) {
      const a = value as unknown as Approval
      if (a.status !== 'pending') {
        if (this.approval?.id === a.id) this.approval = null
        return
      }
      this.approval = a
      if (this.run) this.run.spoke = true
      this.line(LINES.ok(a.title.replace(/[.\s]+$/, '')))
    } else if (name === IgorEvent.sent || name === IgorEvent.message) {
      const m = value as unknown as Message
      // what an answer of theirs sent or said is said by the answer; this came from elsewhere, or by itself
      const isAnswer = !!this.run && !this.run.isPrivate && (this.run.id === '' || this.run.id === m.runId)
      if (m.role === 'assistant' && !isAnswer) this.news(m.parts)
    }
  }

  private news(parts: MessagePart[]) {
    const text = parts.flatMap((p) => (p.type === 'text' && !p.private ? [p.text] : [])).join('\n')
    const cutter = new Sentences()
    const all = [...cutter.add(text), ...cutter.end()].map(spoken).filter(Boolean)
    if (!all.length) return
    for (const t of all.slice(0, 3)) this.queue.push({ text: t, isReply: true })
    if (all.length > 3) this.queue.push({ text: LINES.more, isReply: false })
    this.wake()
  }

  private runOver(status: string) {
    const { run } = this
    this.reply(this.sentences.end())
    this.run = null
    this.approval = null
    if (!run || run.isPrivate) return
    // never silence, when they wait for something
    if (status === 'error') this.line(LINES.wrong)
    else if (status === 'done' && run.used && !run.saidSince) this.line(run.sent ? LINES.inChat : LINES.done)
  }

  /** They wait, and hear nothing: something about it. */
  private stillAtIt() {
    const run = this.run!
    this.quietSince = this.now()
    const doing = [...run.tools.values()].at(-1)
    if (run.spoke) this.stills++
    this.line(this.approval ? LINES.waits : run.spoke ? LINES.still : doing ? `${doing}.` : LINES.moment)
    run.spoke = true
  }

  private tick() {
    this.after(TICK_MS, () => {
      if (this.isOver) return
      const now = this.now()
      const isRunning = this.chat.isRunning()
      if (isRunning) this.lastSign = now
      if (this.isSounding() || this.queue.length || this.isTheirs() || !isRunning) this.quietSince = now
      else if (this.run && !this.run.isPrivate && now - this.quietSince > (this.run.spoke ? STILL[Math.min(this.stills, STILL.length - 1)] : SLOW_MS)) this.stillAtIt()
      if (now - this.lastSign > LEFT_MS) return this.end('silence', 'Nobody said anything for a while, so the call ended.')
      this.show()
      this.tick()
    })
  }

  private show() {
    if (this.isOver || this.isAway) return
    const doing = this.run && !this.run.isPrivate ? ([...this.run.tools.values()].at(-1) ?? null) : null
    const isAtIt = this.pending !== null || !!this.asking || !!this.queue.length || !!this.making || (this.chat.isRunning() && !this.chat.isQuiet())
    const state: CallState = this.heldFrom !== null || (this.listener.speaking && !this.isSounding()) ? 'hearing' : this.isSounding() ? 'speaking' : isAtIt ? 'thinking' : 'listening'
    const shown = `${state} ${doing}`
    if (shown === this.shown) return
    this.shown = shown
    this.device.send({ type: 'state', state, doing })
  }
}
