// When somebody begins and stops speaking, and what the words they said are for. Only rules, in English; no audio and no models.
import { UP_RATE } from '@shared/voice'

const samples = (s: number) => Math.round(s * UP_RATE)
const SPEECH = 0.5
const QUIET = 0.35
/** this much speech is somebody speaking, and not a click */
const BEGINS = samples(0.09)
/** Six 32 ms frames over playback. Keep the normal three when listening for a short answer. */
const INTERRUPTS = samples(0.192)
/** … who began a little before it was sure */
const BEFORE = samples(0.8)
/** quiet for this long: they pause, and may be done */
export const PAUSE_S = 0.55
const PAUSE = samples(PAUSE_S)

export interface Heard {
  /** they speak (again) */
  begin(): void
  /** they pause: what they said until now is between these samples, from where the last turn was taken */
  pause(from: number, to: number): void
}

/** Turns "how likely is this speech", every 32 ms, into beginnings and pauses. */
export class Listener {
  private speech = 0
  private quiet = 0
  private from: number | null = null
  /** what's before it was dealt with */
  private floor: number
  speaking = false

  /** `at`: the sample it begins with */
  constructor(
    private heard: Heard,
    private at = 0,
  ) {
    this.floor = at
  }

  /** the part they are in now, when there is one */
  get span(): { from: number; to: number } | null {
    return this.from === null ? null : { from: this.from, to: this.at }
  }

  frame(p: number, at: number, overPlayback = false) {
    const length = at - this.at
    // from before `taken`
    if (length <= 0) return
    this.at = at
    if (!this.speaking) {
      if (p <= SPEECH) return void (this.speech = 0)
      this.speech += length
      if (this.speech < (overPlayback ? INTERRUPTS : BEGINS)) return
      this.speaking = true
      this.quiet = 0
      this.from ??= Math.max(this.floor, at - this.speech - BEFORE)
      this.heard.begin()
      return
    }
    if (p >= QUIET) return void (this.quiet = 0)
    this.quiet += length
    if (this.quiet < PAUSE) return
    this.speaking = false
    this.speech = 0
    this.heard.pause(this.from!, at)
  }

  /** what was said until now is dealt with: the next words are another turn's */
  taken(at = this.at) {
    this.floor = this.at = at
    this.from = null
    this.speech = 0
    this.speaking = false
  }
}

const wordsOf = (t: string): string[] =>
  t
    .toLowerCase()
    .replace(/’/g, "'")
    .match(/[\p{L}\p{N}']+/gu) ?? []
export const countWords = (t: string) => wordsOf(t).length

/** Sounds, not words: somebody who listens, thinks or coughs. */
const SOUND = /^(m+|h+m+|m+h+m+|mhm|hm+|u+h+|u+m+|a+h+|o+h+|er+m?|eh|huh)$/
export const isSound = (t: string) => wordsOf(t).every((w) => SOUND.test(w))

/** Alone, these say "go on": they don't stop who speaks. */
const NOD = new Set([
  'yeah',
  'yes',
  'yep',
  'yup',
  'okay',
  'ok',
  'right',
  'sure',
  'cool',
  'nice',
  'great',
  'good',
  'alright',
  'wow',
  'aha',
  'uh',
  'huh',
  'hmm',
  'mm',
  'mhm',
  'got',
  'it',
  'i',
  'see',
  'all',
])
export const isNod = (t: string) => {
  const w = wordsOf(t)
  return w.length <= 3 && w.every((x) => NOD.has(x) || SOUND.test(x))
}

const strip = (t: string) =>
  wordsOf(t)
    .filter((w) => !SOUND.test(w) && !['please', 'just', 'now', 'okay', 'ok', 'no', 'hey', 'igor', 'thanks'].includes(w))
    .join(' ')

/** Said alone: stop talking. Maybe also what is being done, or the call: the words don't say. */
export const isStop = (t: string) =>
  /^(stop|cancel|abort)( (it|that|this|everything|working|talking|there|stop))*$/.test(strip(t)) || /^(shut up|be quiet|quiet|enough|that's enough|never ?mind|forget it)$/.test(strip(t))
export function spanishCue(text: string) {
  const t = wordsOf(text)
    .join(' ')
    .replace(/ por favor$/, '')
  if (/^(para|basta|silencio|cállate|deja de hablar|detente)$/.test(t)) return 'stop'
  if (/^(espera|espera un momento|un momento|un segundo|espera un segundo)$/.test(t)) return 'wait'
  if (/^(vale|sí|claro|ajá|de acuerdo|ya|entiendo|perfecto)$/.test(t)) return 'nod'
  if (!text.includes('?') && /^(adiós|hasta luego|hasta mañana|nos vemos|chao|gracias adiós)$/.test(t)) return 'bye'
  return null
}
const SOON = '(soon|later|again|around|then|(on )?(tonight|tomorrow|(mon|tues|wednes|thurs|fri|satur|sun)day)( (morning|afternoon|evening|night))?)'
/** … and nothing but that: "cancel it" and "never mind" can be about anything */
export const isHush = (t: string) => isStop(t) && !/\b(cancel|abort|everything|working|mind|forget)\b/i.test(t)
const BYE = new RegExp(
  `\\b(${[
    '(bye|goodbye|cya|ciao|cheers|take care|(good|night) ?night)( for now| to you)?',
    '(good|great|nice) (talk|talking to you)',
    `see (you|ya)( ${SOON})?`,
    `(talk|speak) (to you )?${SOON}`,
    '(thanks|thank you)( so much| very much| a lot| again)?( for (that|now|everything|(all )?(the|your) help))?',
    "(that's|that is) (all|it)( for now)?",
    '(you )?(too|as well)',
    '(you )?have a (good|nice|great|lovely) (one|day|evening|night|weekend)',
  ].join('|')})(?![\\p{L}\\p{N}'])`,
  'gu',
)
const WITH_BYE = new Set('all right alright okay ok yeah yes yep great good cool perfect lovely nice well then and igor'.split(' '))
/** Said back to a goodbye, and nothing else. */
export const isBye = (t: string) => {
  const said = wordsOf(t).join(' ')
  const rest = said.replace(BYE, ' · ').trim()
  // "thanks, and then …": more comes
  if (/^(okay |ok )?later$/.test(said)) return true
  if (rest === said || /\?/.test(t) || /\band( then)?$/.test(rest)) return false
  const more = rest.split(/[ ·]+/).filter((w) => w && !WITH_BYE.has(w) && !SOUND.test(w))
  // "bye Ada"
  return !more.length || (more.length === 1 && new RegExp(`\\b(bye|good ?night) ${more[0]}$`).test(said) && !/^(but|wait|actually|also|or|if|because|no|stop|hold|tomorrow|today|now)$/.test(more[0]))
}
/** Said alone: stop talking for a moment. More comes, or not. */
export const isWait = (t: string) => /^((wait|hold on|hang on)( (a|one|on))?( (second|sec|minute|moment))?|(one|just a|a) (second|sec|minute|moment))( wait)?$/.test(strip(t))

/** They were cut off by their own thinking: the last word can't end a sentence. */
const DANGLES = new Set(
  "a an the and or but so because if when while that which who whose to of in on at for with from by about into than as my your his her its our their is are was were be i i'm we they he she can could would should will let's like then also um uh er".split(
    ' ',
  ),
)

/** How much longer to wait for more, in ms, after the pause. */
export function patience(text: string, spanish = false): number {
  const t = text.trim()
  const last = wordsOf(t).at(-1) ?? ''
  if (/[,:;–—-]$|\.{3}$|…$/.test(t) || ((DANGLES.has(last) || (spanish && /^(el|la|los|las|un|una|de|del|que|porque|pero|para|con|en|y|o|por|al|mi|si|cuando)$/.test(last))) && !/[?!]$/.test(t)))
    return 1_400
  return /[.?!]["')\]]*$/.test(t) ? 450 : 800
}

/**
 * The assistant's own voice, back through the microphone: its words follow what it's saying. Single words prove nothing (everybody says
 * "I" and "the"), so it takes pairs of them, unless there is only one.
 */
export function isEcho(text: string, saying: string): boolean {
  const w = wordsOf(text)
  if (!w.length) return false
  const said = wordsOf(saying)
  if (w.length === 1) return said.includes(w[0])
  const pairs = new Set(said.slice(1).map((x, i) => `${said[i]} ${x}`))
  const mine = w.slice(1).map((x, i) => `${w[i]} ${x}`)
  return mine.filter((p) => pairs.has(p)).length / mine.length >= 0.6
}

/** What they said over the voice, without the voice's own words that were heard just before theirs. */
export function afterEcho(text: string, saying: string): string {
  const said = ` ${wordsOf(saying).join(' ')} `
  const tokens = text.trim().split(/\s+/)
  let echo = 0
  // fewer in a row can be theirs, too: "the second one please"
  for (let n = 5; n <= tokens.length; n++) {
    if (!said.includes(` ${wordsOf(tokens.slice(0, n).join(' ')).join(' ')} `)) break
    echo = n
  }
  return tokens.slice(echo).join(' ')
}
