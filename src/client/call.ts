// The call this device is on. The line itself, with its microphone and its voice, is each app's own (setCallLine): the browser's
// is web/lib/call-line.ts, the phone's is native. There's one at a time, and it goes on while other pages are looked at.
import { useEffect, useSyncExternalStore } from 'react'
import type { CallState, CallToClient, CallToServer } from '@shared/voice'
import { host } from './host'

export type Hands = 'free' | 'held'

export interface OnCall {
  threadId: string
  /** 'back': the line broke, and it's being called again */
  state: CallState | 'back'
  /** the thread with what is said in it, to read along */
  said: string | null
  /** "Searching the web" */
  doing: string | null
  hands: Hands
  isMuted: boolean
  /** the button to talk is held */
  isHeld: boolean
  /** when it was picked up */
  since: number | null
  /** the chat it's in is on the screen */
  isShown: boolean
  /** Where the voice comes out: loud, or for the ear like a phone's. null: it isn't igor's to choose, as in a browser or with a headset. */
  sound: 'speaker' | 'ear' | null
}

export interface CallLine {
  send(m: CallToServer): void
  mute(on: boolean): void
  /** out of the speaker, or for the ear; only where it tells `onSound` */
  loud?(on: boolean): void
  /** how loud it is at the microphone since the last time it was asked, 0 to 1 */
  loudness(): number
  /** lets the microphone go */
  close(connected: boolean): void
}

export interface LineEvents {
  onMessage(m: CallToClient): void
  /** it broke, and tries to get back; what it says first then is `hello` */
  onBroken(): unknown
  /** it's no use, and why */
  onLost(why: string): unknown
  onSound(sound: OnCall['sound']): unknown
  /** `again`: igor knows this call, and its line broke */
  hello(again?: boolean): CallToServer
}

/** Asks for the microphone, and calls. `isLoud`: as in CallLine. Throws in words for the person. */
export type OpenLine = (on: LineEvents, isLoud: boolean) => Promise<CallLine>

let open: OpenLine
export const setCallLine = (fn: OpenLine) => {
  open = fn
}

const HANDS = 'call.hands'
/** 'ear', or nothing: the speaker */
const SOUND = 'call.sound'
const isLoud = () => host.store.get(SOUND) !== 'ear'
let now: OnCall | null = null
let line: CallLine | null = null
let shown = 0
const watchers = new Set<() => void>()

function set(next: OnCall | null) {
  now = next
  for (const fn of watchers) fn()
}
export const currentCall = () => now
const change = (what: Partial<OnCall>) => void (now && set({ ...now, ...what }))

function over(why: string | null = null) {
  const connected = now?.since != null
  const was = line
  line = null
  turn++
  set(null)
  was?.close(connected)
  if (why) host.error(why)
}

/** goes up with each call and at its end: what an older one still says is nothing */
let turn = 0

/** `ring`: the assistant called, and this picks it up (shared/ring.ts) */
export async function call(threadId: string, ring?: string) {
  if (now?.threadId === threadId) return
  if (now) hangUp()
  const my = ++turn
  const isMine = () => my === turn
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  const hands: Hands = host.store.get(HANDS) === 'held' ? 'held' : 'free'
  set({ threadId, said: null, state: 'starting', doing: null, hands, isMuted: false, isHeld: false, since: null, isShown: shown > 0, sound: null })
  const wasLoud = isLoud()
  try {
    const got = await open(
      {
        onMessage(m) {
          if (!isMine()) return
          if (m.type === 'state') change({ state: m.state, doing: m.doing, since: now!.since ?? (m.state === 'starting' ? null : Date.now()) })
          else if (m.type === 'thread') change({ said: m.threadId })
          else if (m.type === 'ended') over(m.why)
        },
        onBroken: () => isMine() && change({ state: 'back', doing: null, isHeld: false }),
        onLost: (why) => isMine() && over(why),
        onSound: (sound) => isMine() && change({ sound }),
        hello: (again) => ({ type: 'start', call: id, ...(again && { again }), threadId, hands: now?.hands ?? hands, ...(ring && { ring }) }),
      },
      wasLoud,
    )
    // they hung up before it was there
    if (!isMine()) return got.close(false)
    line = got
    // what they pressed meanwhile
    if (now!.hands !== hands) got.send({ type: 'hands', hands: now!.hands })
    if (now!.isMuted) mute(true)
    if (isLoud() !== wasLoud) got.loud?.(isLoud())
  } catch (e) {
    if (isMine()) over((e as Error).message)
  }
}

export function hangUp() {
  line?.send({ type: 'end' })
  over()
}

export function mute(on: boolean) {
  line?.mute(on)
  line?.send({ type: 'mute', on })
  change({ isMuted: on })
}

/**
 * Out of the speaker, or for the ear: this call and the next ones. The line says when it is. At their ear there's no button to hold,
 * because the screen is off: one of the two ends the other.
 */
export function setLoud(on: boolean) {
  if (!on && now?.hands === 'held') setHands('free')
  host.store.set(SOUND, on ? null : 'ear')
  line?.loud?.(on)
}

export function setHands(hands: Hands) {
  if (hands === 'held' && !isLoud()) setLoud(true)
  host.store.set(HANDS, hands === 'held' ? hands : null)
  line?.send({ type: 'hands', hands })
  if (now?.isMuted) mute(false)
  change({ hands, isHeld: false })
}

/** igor hears what they say now */
export const isThrough = ({ state }: OnCall) => state !== 'starting' && state !== 'back'

/** The button to talk goes down, or up. */
export function hold(isHeld: boolean) {
  if (!now || now.isHeld === isHeld || now.hands !== 'held' || (isHeld && !isThrough(now))) return
  line?.send({ type: 'talk', down: isHeld })
  change({ isHeld })
}

/** Not another word. What is being done in the chat goes on. */
export const quiet = () => line?.send({ type: 'stop' })

export const loudness = () => (now?.isMuted ? 0 : (line?.loudness() ?? 0))

const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

export const useCall = (): OnCall | null => useSyncExternalStore(watch, currentCall, currentCall)

/** The call in this chat, while its bar is on the screen. */
export function useCallIn(threadId: string): OnCall | null {
  const it = useCall()
  const isHere = it?.threadId === threadId
  useEffect(() => {
    if (!isHere) return
    shown++
    change({ isShown: true })
    return () => {
      shown--
      // the button went with it, and nobody lets go of it any more
      if (!shown) hold(false)
      change({ isShown: shown > 0 })
    }
  }, [isHere])
  return isHere ? it : null
}
