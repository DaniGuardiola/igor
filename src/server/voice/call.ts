// One call: whose turn it is, what is said to the assistant, and what is said to its owner. It knows neither the models
// (Engine), nor the chat (Chat), nor what the call is on (Device). docs/architecture.md, "Calls".
import { DOWN_RATE, type CallState, type CallToClient, type Played } from '@shared/voice'
import { IgorEvent, type Approval, type Message } from '@shared/types'
import { cleanToolName } from '@shared/fold'
import { describeTool } from '@shared/tool-labels'
import { connectionFilter } from './connect-sound'
import { downMs, type Engine } from './engine'
import { spanishCue, afterEcho, countWords, isBye, isEcho, isHush, isNod, isSound, isStop, isWait, Listener, patience, PAUSE_S } from './hearing'
import { languageOf, type Language } from './language'
import { letters, Sentences, spoken, type Stretch } from './speech'

/** Where the call is: the page, or the phone. */
export interface Device {
  send(m: CallToClient): void
  audio(clip: number, pcm: Buffer): void
}

/** The conversation they have on the phone, and the chat it belongs to, where the work is done. */
export interface Chat {
  /** they said this. `context`: only for the assistant */
  say(text: string, context?: string): Promise<void>
  /** they talk over it (ConversationService.cutIn) */
  cutIn(): boolean
  /** its own turn ends. What was handed over goes on: only the assistant stops that, when they ask for it (hand_over) */
  stop(): Promise<void>
  isRunning(): boolean
  onEvent(fn: (ev: Record<string, unknown>) => void): () => void
  /** what goes on in the chat meanwhile. `runId`: whose turn it is */
  onWork(fn: (ev: Record<string, unknown>, runId: string | null) => void): () => void
  /** they only heard the beginning of this: all of it goes in the chat */
  put(messageId: string): void
  /** … or not all of what was read aloud: which stretches of it. `of`: the message, or the turn it's from */
  missed(of: string, stretches: Stretch[]): void
}

export interface CallOptions {
  /** Only when the owner called. Starts a private model turn without inventing a caller message. */
  greet?: () => Promise<void>
  hands: 'free' | 'held'
  onEnd(reason: Ended, why: string | null, left: Left): void
  /** came in the call while its models still loaded: nobody has said it yet */
  waiting?: Message[]
  /** the turn in the chat that already does something from a call: the one before this */
  work?: string | null
  /** … and the OK it waits for */
  approval?: Approval | null
  /** tests have a clock of their own */
  now?: () => number
  after?: (ms: number, fn: () => void) => () => void
}
/** What isn't settled when a call ends. */
export interface Left {
  /** what they said just before is with the assistant; whether there was something */
  last: Promise<boolean>
  /** messages about work that was done, which they didn't hear to the end */
  unheard: string[]
  /** they were being answered: how much of it they heard. null: they weren't */
  heard: string | null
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
/** of a sentence: they heard it */
const ENOUGH = 0.8
/** made this far ahead of what is playing */
const AHEAD_MS = 15_000
/** of something that was sent to the chat */
const NEWS = 300
/** the voice still hangs in the room */
const RINGS_MS = 400
const TICK_MS = 500
/** the line broke in the middle of a sentence: it goes on this much before where it was, at the quietest moment around there */
const AGAIN_MS = { most: 2_000, least: 1_000 }
/** the device says how far it is five times a second: less than that was left of it */
const UNSAID_MS = 200
/** "hold on": nothing begins by itself for so long, unless they say something */
const HOLD_MS = 5_000

interface Place {
  of: string
  at: Stretch
}

interface Clip {
  language?: Language
  original?: string
  n: number
  text: string
  /** part of an answer, and not a word of igor's own */
  isReply: boolean
  /** the message it's from, when that is what came of some work */
  of?: string
  isOutcome?: true
  /** which stretch of which message, or of which turn's words */
  place?: Place
  /** what was made of it, until it's over: the line may break */
  pcm: Buffer[]
  isWhole: boolean
  ms: number
  played: number
  /** the device has it from here on */
  from: number
  over: boolean
}

const LINES = {
  more: 'The rest is in the chat.',
  message: 'There’s a message for you in the chat.',
  wrong: 'Something went wrong. What it was is in the chat.',
  done: 'That’s done.',
  over: 'I’m through with that.',
  longer: 'That takes a while. I’ll tell you when it’s there.',
  passed: 'I’ve passed that on.',
  hands: 'I need your hands for that, on the computer. It’s on the screen.',
  inChat: 'That’s done. It’s in the chat.',
  moment: 'One moment.',
  onIt: 'I’m on it.',
  still: 'Still working on it.',
  waits: 'I’m waiting for your OK, on the screen.',
  stopped: 'Okay, I’ve stopped.',
  bye: 'Bye.',
  lost: 'Sorry, that didn’t get through. Say it again?',
  /** what a tool says of itself can be long: the card has all of it */
  ok: (title: string) => `I need your OK for this: ${title.length > 90 ? title.replace(/\s*[(:].*$/s, '').slice(0, 90) : title}. It’s on the screen.`,
}

/** the assistant's hanging up waits so long after they said something small: it may be the beginning of more */
const GRACE_MS = 1_300
/** they asked for the end of the call and then said more: with nothing new for so long, it does end */
const ENDS_MS = 10_000
/** what hand_over was given: that the work should stop */
const isStopping = (args: string) => /"stop":\s*true/.test(args)
/** they didn't hear it, or not enough of it; one that hasn't a sound yet, too */
const isUnheard = (c: Clip) => !c.over && !(c.ms && c.played >= c.ms * ENOUGH)
const needsOk = (a: Approval) => LINES.ok(a.title.replace(/[.\s]+$/, ''))
const downBytes = (ms: number) => Math.round((ms / 1000) * DOWN_RATE) * 2

/** 0.2 s */
const PIECE = downBytes(200)

/** Where to go on with what they heard until `ms`: between two words, if there is such a place. */
export function goOnAt(pcm: Buffer, ms: number): number {
  const WINDOW = 40
  const last = Math.max(0, ms - AGAIN_MS.least)
  let best = { at: 0, loud: Infinity }
  if (ms <= AGAIN_MS.most) return 0
  for (let at = ms - AGAIN_MS.most; at <= last; at += WINDOW / 2) {
    let loud = 0
    const end = Math.min(pcm.length - 1, downBytes(at + WINDOW))
    for (let i = downBytes(at); i < end; i += 2) loud += Math.abs(pcm.readInt16LE(i))
    if (loud < best.loud) best = { at: at + WINDOW / 2, loud }
  }
  return best.at
}
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' && !p.private ? [p.text] : [])).join('\n')

const spanishLines = new Map([
  [LINES.more, 'El resto está en el chat.'],
  [LINES.message, 'Tienes un mensaje en el chat.'],
  [LINES.wrong, 'Algo ha fallado. Los detalles están en el chat.'],
  [LINES.done, 'Hecho.'],
  [LINES.over, 'Ya he terminado.'],
  [LINES.longer, 'Esto va a tardar. Te avisaré cuando termine.'],
  [LINES.passed, 'Ya lo he enviado.'],
  [LINES.hands, 'Necesito tu ayuda en el ordenador. Mira la pantalla.'],
  [LINES.inChat, 'Listo. Está en el chat.'],
  [LINES.moment, 'Un momento.'],
  [LINES.onIt, 'Estoy en ello.'],
  [LINES.still, 'Sigo trabajando en ello.'],
  [LINES.waits, 'Espero tu aprobación en la pantalla.'],
  [LINES.stopped, 'Vale, he parado.'],
  [LINES.bye, 'Hasta luego.'],
  [LINES.lost, 'Perdona, no te he oído. ¿Puedes repetirlo?'],
])
export class Call {
  /** the call's: what they spoke last. Until they have, that of the first thing said to them */
  private language: Language = 'en'
  private isLanguageKnown = false
  /** of the answer's last sentence, for one too short to tell */
  private answers: Language = 'en'
  private cue(text: string) {
    return this.engine.router ? spanishCue(text) : null
  }
  private notice(text: string) {
    return spanishLines.get(text) ?? (text.startsWith('I need your OK for this:') ? 'Necesito tu aprobación. Revisa los detalles en la pantalla.' : spanishLines.get(LINES.still)!)
  }
  private phrase(raw: string) {
    if (this.engine.router) {
      if (!this.isLanguageKnown) this.speaks(raw)
      this.answers = this.engine.router.detect(raw, this.answers)
    }
    return { text: spoken(raw, this.answers === 'es' ? this.engine.router : undefined), language: this.answers }
  }
  /** From now on the call is in the language of this, if that can be told. */
  private speaks(text: string) {
    const found = this.engine.router && languageOf(this.engine.router, text)
    if (found) this.isLanguageKnown = true
    this.answers = this.language = found ?? this.language
  }
  /** null: only English is spoken, or nobody has said anything yet */
  get spokenIn(): Language | null {
    return this.engine.router && this.isLanguageKnown ? this.language : null
  }
  /** Something from the chat that isn't in the call's language: any of it or, with `opening`, how it begins. */
  isForeign(text: string, opening = false): boolean {
    const { router } = this.engine
    const { spokenIn } = this
    if (!router || !spokenIn) return false
    const cutter = new Sentences()
    const found = [...cutter.add(text), ...cutter.end()].flatMap((t) => languageOf(router, t) ?? [])
    return (opening ? found.slice(0, 1) : found).some((l) => l !== spokenIn)
  }

  private now: () => number
  private after: (ms: number, fn: () => void) => () => void
  private isOver = false
  private offEvents: (() => void)[]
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
  /** how often it was their assistant's turn */
  private passed = 0
  private cancelPending = () => {}
  private cancelPeek = () => {}
  private connectedOnce = false
  private filter?: ReturnType<typeof connectionFilter>
  private cancelGreeting = () => {}
  private greeting = false
  private greetingClip = 0
  private cancelDeaf = () => {}

  // ── what is said to them ──
  private sentences = new Sentences()
  private queue: { language?: Language; original?: string; text: string; isReply: boolean; of?: string; place?: Place; /** what came of some work, in igor's words */ isOutcome?: true }[] = []
  private clips: Clip[] = []
  private clipN = 0
  private making: AbortController | null = null
  private wake = () => {}
  private isDucked = false
  /** what the voice said last, and when it ended: for telling its echo */
  private said = { text: '', at: 0 }
  /** they talked over it: how much of the answer they had heard, until the assistant knows */
  private cut: string | null = null
  /** … and it was an answer to them, not only what came of some work */
  private isAnswerCut = false
  /** of each message, or turn, what they didn't hear */
  private gaps = new Map<string, Stretch[]>()
  /** messages that were news already: one can change */
  private known = new Set<string>()
  /** they talked over something, igor's own words, too */
  private isCut = false
  private read = 0
  /** what came of some work, and they talked over it: until the assistant knows */
  private missed = new Set<string>()
  /** came while they spoke, or while an answer was being written: said after it, not in the middle */
  private later: (Message | string)[] = []
  /** they said to hold on: until then */
  private heldUntil = 0

  // ── the turn that goes on ──
  private run: {
    id: string
    tools: Map<string, string>
    used: number
    /** all it has written, and up to where that is cut into sentences */ text: string
    cutTo: number
    /** the owner's own words, given back */ echo: string
    /** they heard something of it */ spoke: boolean
    /** … since its last tool */ saidSince: boolean
    sent: boolean
    /** each hand_over, and what it was given */ handed: Map<string, string>
    /** longer than what is read aloud */
    isLong: boolean
    /** hand_overs that aren't through yet */ handing: Set<string>
    /** what was handed over in it is over already */ isWorkOver: boolean
    /** Stop: not a word more of it */ isMuted: boolean
    /** what had been passed on when it began its last step: it can't know of more */ knows: number
    /** … when its last text was whole: the text after that is of another step */ knew: number
    /** the call of hang_up, and what it knew then */ hangUp: { id: string; knows: number } | null
  } | null = null
  /** what was handed over is being done in the chat */
  private work: {
    id: string
    tools: Map<string, string>
    said: boolean
    sent: boolean
    /** it wrote something that it told nobody */ noted: boolean
    /** it's with somebody else now, or waits for them */ goesOn: 'longer' | 'passed' | 'hands' | null
  } | null = null
  /** they talked over this turn, and the next one has their answer */
  private cutOff: string | null = null
  /** the assistant hangs up for them, once its goodbye was heard */
  private isLeaving = false
  /** … at the earliest: an "um" may be the beginning of something */
  private leaveAt = 0
  /** it believes that it hung up, and they said something first */
  private isCalledOff = false
  /** since when nobody says or does anything */
  private idleSince = 0
  /** how often they said something that isn't just a goodbye, and how much of that was passed on */
  private objections = 0
  private told = 0
  /** the chat only knows in a moment that the turn is over */
  private isRunOver = false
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
      if (this.hands === 'free') this.listener.frame(p, at, this.isSounding())
    }
    this.offEvents = [chat.onEvent((ev) => this.event(ev)), chat.onWork((ev, runId) => this.workEvent(ev, runId))]
    if (o.work) this.work = this.newWork(o.work)
    this.later = [...(o.waiting ?? [])]
    for (const m of o.waiting ?? []) this.known.add(m.id)
    if (o.approval) {
      this.approval = o.approval
      this.later.push(needsOk(o.approval))
    }
    // also why it called, which is often what came of that work
    if (this.work) this.work.said = this.later.some((m) => typeof m !== 'string' && m.source === 'call')
    this.tick()
    void this.makeClips()
    this.show()
  }

  get length() {
    return this.now() - this.began
  }

  // ── from the device ──────────────────────────────────────────────────────

  connected() {
    if (this.isOver || this.connectedOnce) return
    this.connectedOnce = true
    this.filter = connectionFilter()
    const greet = this.o.greet
    if (!greet || this.isAway || this.passed || this.o.waiting?.length || this.isTheirs()) return
    // One second plus a microphone packet and the listener's speech confirmation window.
    this.cancelGreeting = this.after(1150, () => {
      if (this.isOver || this.isAway || this.isTheirs() || this.passed || this.chat.isRunning() || this.clipN || this.queue.length || this.later.length) return
      this.greeting = true
      void greet().catch(() => {
        this.greeting = false
      })
    })
  }

  /** A caller can win while the prompt is queued, while it streams or during synthesis. */
  private skipGreeting() {
    this.cancelGreeting()
    if (!this.greeting) return
    this.greeting = false
    if (this.run) this.run.isMuted = true
    this.queue = []
    this.sentences.end()
    this.making?.abort()
    if (this.clips.length) {
      this.hush()
      // No greeting audio was delivered, so this wasn't an interruption.
      this.cut = null
      this.isCut = this.isAnswerCut = false
    }
    if (this.chat.isRunning()) void this.chat.stop().catch(() => {})
  }

  mic(pcm: Buffer) {
    if (this.isOver) return
    if (this.filter && !this.filter(pcm)) this.filter = undefined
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
    this.skipGreeting()
    this.isAway = true
    this.cancelPeek()
    this.cancelDeaf()
    this.moment++
    const span = this.open()
    this.heldFrom = this.unheard = this.asked = null
    this.listener.taken(this.engine.at)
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
    const isNothing = !countWords(text) || (!isButton && (isSound(text) || (this.isSounding() && (isNod(text) || this.cue(text) === 'nod'))))
    if (isNothing) this.sayPending()
    else this.take(text, true)
  }

  /** They're back, on the same device or another one. What was cut off goes on where it was. `played`: how far that was */
  back(device: Device, hands: 'free' | 'held', played?: Played) {
    this.away()
    if (played) {
      for (const c of this.clips) if (c.n < played.clip) this.ended(c)
      this.played(played.clip, played.ms, played.over)
    }
    this.device = device
    this.isAway = false
    this.isDucked = false
    this.lastSign = this.quietSince = this.now()
    for (const c of this.clips) if (!c.over) this.goOn(c)
    this.setHands(hands)
    this.shown = ''
    this.wake()
    this.show()
  }

  /** The rest of a sentence, as a clip of its own: a device counts what it plays from the beginning of one. */
  private goOn(clip: Clip) {
    if (clip.isWhole && clip.played >= clip.ms - UNSAID_MS) return this.ended(clip)
    const pcm = Buffer.concat(clip.pcm)
    clip.n = ++this.clipN
    clip.from = goOnAt(pcm, Math.min(clip.played, clip.ms))
    this.device.send({ type: 'clip', clip: clip.n, text: clip.text })
    const rest = pcm.subarray(downBytes(clip.from))
    // in pieces: a device plays one only once all of it has come
    for (let i = 0; i < rest.length; i += PIECE) this.device.audio(clip.n, rest.subarray(i, i + PIECE))
    if (clip.isWhole) this.device.send({ type: 'clip-end', clip: clip.n })
  }

  private ended(clip: Clip) {
    clip.over = true
    clip.pcm = []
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
      this.skipGreeting()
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
    clip.played = Math.max(clip.played, clip.from + ms)
    if (over) this.ended(clip)
    this.quietSince = this.lastSign = this.now()
    if (over) {
      this.said = { text: this.saying(), at: this.now() }
      this.sayLater()
    }
    this.wake()
    this.show()
  }

  private isHandedOver = () => !!this.work || (!!this.run && !this.run.isWorkOver && [...this.run.handed.values()].some((args) => !isStopping(args)))

  /** the Stop button, or the word: no more talking, and no more looking. What was handed over goes on, and what is just being handed over still is */
  stop() {
    this.skipGreeting()
    const isLooking = !!this.run?.used && this.chat.isRunning()
    this.pending = null
    this.cancelPending()
    this.hush()
    // they want no more of it
    this.isAnswerCut = this.isCut = false
    for (const m of this.later.splice(0)) if (typeof m !== 'string' && m.source === 'call') this.chat.put(m.id)
    this.listener.taken(this.engine.at)
    if (this.run) this.run.isMuted = true
    // … once that is through
    if (!this.run?.handing.size) this.endTurn()
    if (!this.work) this.approval = null
    // it would sound as if that had stopped, too
    if (isLooking && !this.isHandedOver()) this.line(LINES.stopped)
    this.wake()
    this.show()
  }

  private endTurn() {
    if (this.chat.isRunning()) void this.chat.stop().catch(() => {})
  }

  end(reason: Ended, why: string | null = null) {
    if (this.isOver) return
    this.skipGreeting()
    // they said it, and hung up before the pause was over, or before it was words. Half a sentence they didn't want to finish
    const isWhole = (text: string | null) => text !== null && patience(text, this.language === 'es') < 1_000
    const isDown = this.heldFrom !== null
    const span = reason === 'failed' ? null : this.open()
    if (reason === 'failed' || !isWhole(this.pending)) this.pending = null
    const { heard, unheard } = this.unsaid()
    this.miss([...this.clips.filter(isUnheard), ...this.queue, ...this.unspoken()])
    const isBye = this.isLeaving
    const before = this.passed
    let words = Promise.resolve()
    if (span)
      words = this.words(span.from, span.to).then((text) => {
        this.wasSaid((span.isButton && !isDown) || isWhole(text) ? text : '', span.isButton)
      })
    else this.sayPending()
    this.isOver = true
    this.cancelPending()
    this.cancelPeek()
    this.cancelDeaf()
    for (const off of this.offEvents) off()
    this.engine.onSpeech = null
    this.making?.abort()
    this.queue = []
    this.wake()
    this.device.send({ type: 'ended', reason, why })
    const last = words.then(() => this.posting).then(() => this.passed > before)
    this.o.onEnd(reason, why, { last, unheard, heard: isBye ? null : heard })
  }

  /** what they won't hear any more */
  private unsaid(): { heard: string | null; unheard: string[] } {
    const clips = this.clips.filter(isUnheard)
    const rest = [...clips, ...this.queue]
    const isAnswering = this.chat.isRunning() || (this.cut !== null && this.isAnswerCut) || rest.some((c) => c.isReply && !c.of)
    return {
      heard: isAnswering ? (this.cut ?? this.heard()) : null,
      unheard: [...new Set([...this.missed, ...rest.flatMap((c) => c.of ?? []), ...this.later.flatMap((m) => (typeof m !== 'string' && m.source === 'call' ? [m.id] : []))])],
    }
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
    this.skipGreeting()
    this.moment++
    // what they paused after is heard again, with what they say now
    this.asked = null
    this.cancelPending()
    this.lastSign = this.now()
    this.isOverVoice = this.now() - this.said.at < RINGS_MS
    if (this.isSounding()) this.overlap()
    this.show()
  }

  /** they and the voice speak at once */
  private overlap() {
    this.isOverVoice = true
    // Don't lower the greeting for its own echo. Peek still stops it for real words.
    if (!this.clips.some((c) => c.n === this.greetingClip && !c.over)) this.duck(true)
    // Count from confirmed speech, never from the first noisy frame.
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
        const isTalk = countWords(text) > 1 && !isSound(text) && !(isNod(text) || this.cue(text) === 'nod')
        if (isWait(text) || this.cue(text) === 'wait') this.heldUntil = this.now() + HOLD_MS
        if (isStop(text) || this.cue(text) === 'stop' || isWait(text) || this.cue(text) === 'wait' || (isTalk && !isEcho(text, this.saying()))) this.hush()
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
    // they answer the goodbye
    if (this.isLeaving && (isBye(text) || this.cue(text) === 'bye' || isHush(text) || this.cue(text) === 'stop' || (isAll && !!countWords(text) && (isNod(text) || this.cue(text) === 'nod')))) {
      this.leaveAt = this.now() + GRACE_MS
      return this.letGo()
    }
    const isMine = this.isOverVoice === true && !(isStop(text) || this.cue(text) === 'stop') && isEcho(text, this.saying())
    // with work that goes on it can mean that, the talking or the call: the assistant knows what they were at
    if ((isStop(text) || this.cue(text) === 'stop') && !this.isLeaving && (isBusy || this.isCut) && !this.isHandedOver()) return this.stop()
    if ((isWait(text) || this.cue(text) === 'wait') && (isBusy || this.isCut)) {
      if (!isMine) this.object()
      this.hush()
      this.heldUntil = this.now() + HOLD_MS
      return this.letGo()
    }
    if (!countWords(text) || isMine) return this.letGo()
    if (this.isOverVoice) text = afterEcho(text, this.saying()) || text
    if (!isAll && (isSound(text) || ((this.isSounding() || this.isLeaving) && (isNod(text) || this.cue(text) === 'nod')))) {
      // maybe the beginning of something: what follows soon is heard together with it
      this.duck(false)
      this.leaveAt = this.now() + GRACE_MS
      this.cancelPending = this.after(1_200, () => this.letGo())
      this.wake()
      return this.show()
    }
    if (!(isBye(text) || this.cue(text) === 'bye')) this.object()
    this.hush()
    this.pending = text
    if (isAll) return this.pass(false)
    this.cancelPending = this.after(patience(text, this.language === 'es'), () => this.pass())
    this.show()
  }

  /** They go on: the call does, too. */
  private object() {
    this.objections++
    if (this.isLeaving) this.isCalledOff = true
    this.isLeaving = false
  }

  /** That was nothing. What they had said before it still goes. */
  private letGo() {
    this.duck(false)
    // their goodbye, said before the assistant's was through, needs no answer
    if (this.isLeaving) this.pending = null
    if (this.pending !== null) this.cancelPending = this.after(patience(this.pending, this.language === 'es'), () => this.pass())
    else this.listener.taken()
    this.sayLater()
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
    const going = this.run?.id ?? null
    this.heldUntil = 0
    if (this.chat.cutIn()) {
      this.cutOff = going
      this.queue = []
      this.sentences.end()
      this.skip = this.message
    }
    this.speaks(text)
    // it waited, and they speak another language by now: the assistant says it in that one
    const foreign = this.later.filter((m) => typeof m !== 'string' && this.isForeign(textOf(m))) as Message[]
    this.later = this.later.filter((m) => !foreign.includes(m as Message))
    this.miss(foreign.map((m) => ({ place: { of: m.id, at: [0, 0] } })))
    const context = [
      ...(this.engine.router ? [`[Answer in ${this.language === 'es' ? 'Spanish' : 'English'}.]`] : []),
      ...(foreign.length ? [`[They haven't heard this, and won't by itself. After your answer, say in that language what of it still matters: "${foreign.map(textOf).join(' ')}"]`] : []),
      ...(this.isCalledOff ? ['[You haven’t hung up: they said something first, and the call goes on. If they still want it to end, or this is only a goodbye or an okay, hang_up again.]'] : []),
      ...((isStop(text) || this.cue(text) === 'stop') && this.isHandedOver() ? ['[You’re quiet already. What you handed over still goes on: this alone doesn’t stop it.]'] : []),
      ...(this.cut === null ? [] : [this.cut ? `[They talked over you. Of your last answer they heard only: "${this.cut}"]` : '[They talked over you, and heard nothing of your last answer.]']),
      ...(this.later.length
        ? [`[They haven't been told this yet, and will be right after your answer. Leave it to that: "${this.later.map((m) => (typeof m === 'string' ? m : textOf(m))).join(' ')}"]`]
        : []),
    ].join('\n')
    this.cut = null
    this.isCalledOff = false
    this.told = this.objections
    // it may join the turn that was to be quiet: they want to hear that one now
    if (this.run) this.run.isMuted = false
    this.isAnswerCut = this.isCut = false
    this.missed.clear()
    this.read = 0
    this.stills = 0
    this.quietSince = this.lastSign = this.now()
    this.device.send({ type: 'taken' })
    this.passed++
    this.asking++
    this.posting = this.chat
      .say(text, context || undefined)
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
    const rest = [...this.clips.filter((c) => !c.over), ...this.queue]
    this.isCut ||= rest.length > 0
    if (rest.some((c) => c.isReply)) {
      this.cut = this.heard()
      this.isAnswerCut ||= rest.some((c) => c.isReply && !c.of)
      for (const { of } of rest) if (of) this.missed.add(of)
    }
    // how some work ended they still want to know, also when it had only just begun to say so
    const unheard = [...this.clips.filter(isUnheard), ...this.queue]
    this.miss(unheard)
    this.later.unshift(...unheard.flatMap((c) => (c.isOutcome ? [c.text] : [])))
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

  /** What is there and was never begun: results that waited for the moment, and what the turn that goes on still writes. */
  private unspoken(): { place: Place }[] {
    const waits = this.later.flatMap((m) => (typeof m === 'string' ? [] : [{ place: { of: m.id, at: [0, 0] as Stretch } }]))
    if (!this.run) return waits
    const at = letters(this.run.text.slice(0, this.run.cutTo))
    return [...waits, { place: { of: this.run.id, at: [at, at] } }]
  }

  /** They won't hear these: whoever reads it later sees that. */
  private miss(rest: { place?: Place; ms?: number; played?: number }[]) {
    for (const { place, ms, played } of rest) {
      if (!place) continue
      const [from, to] = place.at
      const at = from + Math.floor((to - from) * (ms ? Math.min(1, played! / ms) : 0))
      const gaps = this.gaps.get(place.of) ?? []
      // what comes after it in this message isn't said either
      if (gaps.at(-1)?.[1] !== Infinity) gaps.push([at, Infinity])
      this.gaps.set(place.of, gaps)
      this.chat.missed(place.of, gaps)
    }
  }

  /** Where this sentence of the turn is in what it wrote. Whatever they had missed before ends there. */
  private placeIn(run: NonNullable<Call['run']>, sentence: string): Place {
    const start = Math.max(run.cutTo, run.text.indexOf(sentence, run.cutTo))
    run.cutTo = start + sentence.length
    const from = letters(run.text.slice(0, start))
    const gap = this.gaps.get(run.id)?.at(-1)
    if (gap?.[1] === Infinity) {
      gap[1] = from
      this.chat.missed(run.id, this.gaps.get(run.id)!)
    }
    return { of: run.id, at: [from, from + letters(sentence)] }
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

  /** Of some work, in igor's words: not in the middle of an answer, and never lost. */
  private outcome(text: string) {
    this.later.push(text)
    this.sayLater()
  }

  private reply(texts: string[]) {
    for (const t of texts) {
      const { text, language } = this.phrase(t)
      if (!text || this.read < 0 || this.run?.isMuted) continue
      this.read += text.length
      if (this.run) this.run.spoke = this.run.saidSince = true
      if (this.read > MOST) {
        this.read = -1
        if (this.run) this.run.isLong = true
        this.queue.push({ text: LINES.more, isReply: false })
      } else this.queue.push({ text, language, isReply: true, ...(this.run && { place: this.placeIn(this.run, t) }) })
    }
    this.wake()
  }

  /** they speak, or have just spoken, maybe not in words yet: it's not the moment to begin a sentence */
  private isTheirs = () => this.listener.speaking || this.pending !== null || this.heldFrom !== null || this.asked !== null || this.unheard !== null

  private async makeClips() {
    while (!this.isOver) {
      const ahead = this.clips.reduce((ms, c) => ms + (c.over ? 0 : c.ms - c.played), 0)
      if (!this.queue.length || this.isAway || this.isTheirs() || ahead > AHEAD_MS) {
        await new Promise<void>((r) => (this.wake = r))
        continue
      }
      const clip: Clip = { ...this.queue.shift()!, n: ++this.clipN, pcm: [], isWhole: false, ms: 0, played: 0, from: 0, over: false }
      if (!clip.isReply && this.language === 'es') {
        clip.original = clip.text
        clip.text = this.notice(clip.text)
        clip.language = this.language
      }
      const { text } = clip
      this.clips.push(clip)
      const making = (this.making = new AbortController())
      this.device.send({ type: 'clip', clip: clip.n, text })
      try {
        for await (const pcm of this.engine.speak(text, making.signal, clip.language)) {
          if (making.signal.aborted || clip.over) break
          const isFirst = !clip.ms
          if (this.greeting && clip.isReply) {
            this.greeting = false
            this.greetingClip = clip.n
          }
          clip.ms += downMs(pcm.length)
          clip.pcm.push(pcm)
          // the line is gone: whoever is back gets it then
          if (!this.isAway) this.device.audio(clip.n, pcm)
          // they began while it was being made
          if (isFirst && this.listener.speaking && !this.isDucked) this.overlap()
          this.show()
        }
      } catch {
        // it was hushed, or the voice is gone (onGone says so)
      }
      // nothing came: nobody will say that it was played
      if (!clip.ms && !making.signal.aborted) clip.over = true
      clip.isWhole = true
      if (!making.signal.aborted && !this.isAway) this.device.send({ type: 'clip-end', clip: clip.n })
      if (this.making === making) this.making = null
    }
  }

  // ── what the assistant says and does ─────────────────────────────────────

  private newWork = (id: string): NonNullable<Call['work']> => ({ id, tools: new Map(), said: false, sent: false, noted: false, goesOn: null })
  private newRun = (id: string) => ({
    id,
    tools: new Map<string, string>(),
    text: '',
    cutTo: 0,
    echo: '',
    used: 0,
    spoke: false,
    saidSince: false,
    sent: false,
    handed: new Map<string, string>(),
    isLong: false,
    handing: new Set<string>(),
    isWorkOver: false,
    isMuted: false,
    knows: this.told,
    knew: this.told,
    hangUp: null as { id: string; knows: number } | null,
  })

  /** in the chat, with what was handed over to it: what it says comes as messages of the call */
  private workEvent(ev: Record<string, unknown>, runId: string | null) {
    if (this.isOver || ev.subagentRunId) return
    const value = ev.value as Record<string, unknown>
    if (ev.name === IgorEvent.approval) this.workApproval(value as unknown as Approval)
    else if (ev.name === IgorEvent.run && !value.call) {
      // it isn't at that any more: put back until its brain can work, say
      if (this.work?.id === value.runId) this.work = this.approval = null
    } else if (ev.name === IgorEvent.run) {
      if (value.status !== 'running') this.workOver(String(value.runId), String(value.status))
      else if (this.work?.id !== value.runId) {
        this.work = this.newWork(String(value.runId))
        this.quietSince = this.now()
      }
    } else if (this.work && runId === this.work.id) {
      if (ev.type === 'TEXT_MESSAGE_CONTENT') this.work.noted = true
      else if (ev.type === 'TOOL_CALL_START') {
        const name = cleanToolName(String(ev.toolCallName ?? ''))
        if (name === 'send_to_user') this.work.sent = true
        else if (name === 'computer_request_human') this.work.goesOn = 'hands'
        else if (name === 'delegate') this.work.goesOn ??= 'longer'
        else if (name === 'ask_agent') this.work.goesOn ??= 'passed'
        this.work.tools.set(String(ev.toolCallId), describeTool({ name, args: '', status: 'running', words: ev.words as never }).label)
      } else if (ev.type === 'TOOL_CALL_RESULT') this.work.tools.delete(String(ev.toolCallId))
    }
    this.show()
  }

  private workOver(id: string, status: string) {
    const { work } = this
    if (work?.id !== id) return
    this.work = null
    if (this.run) this.run.isWorkOver = true
    this.approval = null
    if (status === 'error') this.outcome(LINES.wrong)
    else if (status === 'done' && !work.said) this.outcome(work.goesOn ? LINES[work.goesOn] : work.sent ? LINES.inChat : work.noted ? LINES.over : LINES.done)
  }

  /** Any work of the assistant's can ask, a schedule's, too: told once. What they wait for themselves only waits for its own. */
  private workApproval(a: Approval) {
    const line = needsOk(a)
    if (a.status !== 'pending') {
      if (this.approval?.id === a.id) this.approval = null
      this.later = this.later.filter((l) => l !== line && l !== spoken(line))
      this.queue = this.queue.filter((q) => q.text !== spoken(line))
      if (this.isAway) for (const c of this.clips) if ((c.original ?? c.text) === spoken(line)) this.ended(c)
      return
    }
    // the call's own turn asked, and said so
    if (this.run && a.runId === this.run.id) return
    if (this.work && a.runId === this.work.id) this.approval = a
    this.outcome(line)
  }

  private event(ev: Record<string, unknown>) {
    if (this.isOver || ev.subagentRunId) return
    if (ev.type === 'CUSTOM') this.igorEvent(String(ev.name), ev.value as Record<string, unknown>)
    else if (this.run) this.modelEvent(ev, this.run)
    this.show()
  }

  private modelEvent(ev: Record<string, unknown>, run: NonNullable<Call['run']>) {
    const id = String(ev.messageId ?? '')
    switch (ev.type) {
      case 'TEXT_MESSAGE_START':
        run.knows = Math.max(run.knows, run.knew)
        if (ev.role && ev.role !== 'assistant') this.skip = run.echo = id
        // Codex counts its messages from the start in every turn: this is another one than what they talked over
        else if (id === this.skip) this.skip = null
        return
      case 'TEXT_MESSAGE_CONTENT':
      case 'TEXT_MESSAGE_CHUNK':
        this.message = id
        if (id !== run.echo) run.text += String(ev.delta ?? '')
        if (id !== this.skip) this.reply(this.sentences.add(String(ev.delta ?? '')))
        return
      case 'TEXT_MESSAGE_END':
        run.knew = this.told
        return this.reply(this.sentences.end())
      case 'TOOL_CALL_START': {
        this.reply(this.sentences.end())
        const name = cleanToolName(String(ev.toolCallName ?? ''))
        // what comes of that is said when it's there
        if (name === 'hand_over') {
          run.handing.add(String(ev.toolCallId))
          return void run.handed.set(String(ev.toolCallId), '')
        }
        if (name === 'hang_up') return void (run.hangUp = { id: String(ev.toolCallId), knows: run.knows })
        if (name === 'send_to_user') run.sent = true
        if (!run.used++) this.after(WORDLESS_MS, () => this.run === run && !run.spoke && this.stillAtIt())
        run.saidSince = false
        this.read = 0
        run.tools.set(String(ev.toolCallId), describeTool({ name, args: '', status: 'running', words: ev.words as never }).label)
        return this.sayLater()
      }
      case 'TOOL_CALL_ARGS': {
        const call = String(ev.toolCallId)
        if (run.handed.has(call)) run.handed.set(call, run.handed.get(call)! + String(ev.delta ?? ''))
        return
      }
      case 'TOOL_CALL_RESULT':
        run.tools.delete(String(ev.toolCallId))
        if (run.hangUp && run.hangUp.id === ev.toolCallId) this.leave(run.hangUp.knows)
        run.knows = this.told
        if (run.handing.delete(String(ev.toolCallId)) && run.isMuted && !run.handing.size) this.endTurn()
    }
  }

  /** The assistant hangs up. Not when they said something meanwhile that it didn't know of. */
  private leave(knows: number) {
    this.isCalledOff = knows !== this.objections
    this.isLeaving = !this.isCalledOff
    // what waits is a goodbye, or as good as one. When they speak again it's heard whole, and may be more than that
    if (this.isCalledOff || this.pending === null || this.listener.speaking || this.asked) return
    this.cancelPending()
    this.letGo()
  }

  private igorEvent(name: string, value: Record<string, unknown>) {
    if (name === IgorEvent.run) {
      const id = String(value.runId)
      if (value.status !== 'running') return this.runOver(String(value.status))
      if (this.run?.id !== id) {
        this.run = this.newRun(id)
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
      this.line(needsOk(a))
    } else if (name === IgorEvent.sent || name === IgorEvent.message) {
      const m = value as unknown as Message
      if (m.role !== 'assistant') return
      // an answer was said while it was written; the rest came from the chat
      if (!m.runId) {
        if (this.known.has(m.id)) return
        this.known.add(m.id)
        if (m.source === 'call' && this.work) this.work.said = true
        // not ahead of what waits
        if (this.later.length) this.later.push(m)
        else this.news(m)
      } else if (this.run?.id === m.runId && this.run.isLong) this.chat.put(m.id)
    }
  }

  private news(m: Message) {
    const { id, source } = m
    const isWork = source === 'call'
    if (!this.isTheMoment()) return void this.later.push(m)
    const text = textOf(m)
    const cutter = new Sentences()
    let at = 0
    if (!this.isLanguageKnown) this.speaks(text)
    // written in the chat's language: what isn't in the call's they read, and it changes nothing about the call's
    let isForeign = false
    const all = [...cutter.add(text), ...cutter.end()].flatMap((t) => {
      const from = at
      at += letters(t)
      if ((isForeign ||= this.isForeign(t))) return []
      const said = spoken(t, this.language === 'es' ? this.engine.router : undefined)
      return said ? [{ text: said, language: this.language, place: { of: id, at: [from, at] as Stretch } }] : []
    })
    if (!all.length && !isForeign) return
    // what it wrote to be heard is short; what it sent them they can read
    let left = isWork ? MOST : NEWS
    const short = all.filter((t, i) => (left -= t.text.length) >= 0 || !i)
    for (const t of short) this.queue.push({ ...t, isReply: true, ...(isWork && { of: id }) })
    this.quietSince = this.now()
    if (isForeign || short.length < all.length) {
      this.queue.push({ text: short.length ? LINES.more : LINES.message, isReply: false })
      if (isWork) this.chat.put(id)
    }
    this.wake()
  }

  /** for something they don't expect: they're not speaking, and no answer is on its way */
  private isTheMoment = () => !this.isLeaving && !this.isTheirs() && this.now() >= this.heldUntil && !this.asking && (this.run ? this.run.tools.size > 0 : this.isRunOver || !this.chat.isRunning())
  /** One at a time, and only once it's quiet: until then it may turn out that there's nothing to say any more. */
  private sayLater() {
    if (!this.later.length || this.isAway || !this.isTheMoment() || this.isSounding() || this.queue.length || this.making) return
    const m = this.later.shift()!
    if (typeof m === 'string') this.queue.push({ text: spoken(m), isReply: false, isOutcome: true })
    else this.news(m)
    this.quietSince = this.now()
    this.wake()
  }

  private runOver(status: string) {
    const { run } = this
    this.reply(this.sentences.end())
    if (this.greeting && !this.queue.length && !this.making) this.greeting = false
    this.run = null
    // never silence, when they wait for something
    if (run && status === 'error') this.line(LINES.wrong)
    else if (run && this.isLeaving) {
      if (!run.spoke) this.line(LINES.bye)
    } else if (run && status === 'done' && run.handed.size && !run.spoke) this.line([...run.handed.values()].some(isStopping) ? LINES.stopped : LINES.onIt)
    else if (run && status === 'done' && !run.handed.size && run.used && !run.saidSince) this.line(run.sent ? LINES.inChat : LINES.done)
    // the answer to what they said over it comes first
    if (run && run.id === this.cutOff) return void (this.cutOff = null)
    this.isRunOver = true
    this.sayLater()
    this.isRunOver = false
  }

  /** They wait, and hear nothing: something about it. */
  private stillAtIt() {
    this.quietSince = this.now()
    const { run } = this
    if (!run) {
      this.stills++
      return this.line(this.approval ? LINES.waits : LINES.still)
    }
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
      if (isRunning || this.work) this.lastSign = now
      const still = STILL[Math.min(this.stills, STILL.length - 1)]
      if (this.isSounding() || this.queue.length || this.isTheirs() || !(isRunning || this.work)) this.quietSince = now
      else if (isRunning ? this.run && now - this.quietSince > (this.run.spoke ? still : SLOW_MS) : now - this.quietSince > still) this.stillAtIt()
      if (this.run || isRunning || this.asking || this.isSounding() || this.queue.length || this.making || this.isTheirs() || now < this.heldUntil) this.idleSince = now
      else if (this.isLeaving ? now >= this.leaveAt : this.isCalledOff && now - this.idleSince > ENDS_MS) return this.end('hung-up')
      if (this.later.length) this.sayLater()
      if (now - this.lastSign > LEFT_MS) return this.end('silence', 'Nobody said anything for a while, so the call ended.')
      this.show()
      this.tick()
    })
  }

  private show() {
    if (this.isOver || this.isAway) return
    const doing = [...(this.run?.tools.values() ?? [])].at(-1) ?? (this.work ? ([...this.work.tools.values()].at(-1) ?? 'Working on it') : null)
    const isAtIt = this.pending !== null || !!this.asking || !!this.queue.length || !!this.making || this.chat.isRunning()
    const state: CallState = this.heldFrom !== null || (this.listener.speaking && !this.isSounding()) ? 'hearing' : this.isSounding() ? 'speaking' : isAtIt ? 'thinking' : 'listening'
    const shown = `${state} ${doing}`
    if (shown === this.shown) return
    this.shown = shown
    this.device.send({ type: 'state', state, doing })
  }
}
