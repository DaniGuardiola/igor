// A call with an assistant, as the apps and igor's server tell each other of it (the WebSocket at VOICE_PATH), and the
// voice pack it needs. Audio goes as binary messages: up, what the microphone hears (UP_RATE, mono, 16 bit, any length);
// down, a clip's number (4 bytes, little-endian) and the next piece of it (DOWN_RATE, mono, 16 bit).

import type { Ringtone } from './ring'

export const VOICE_PATH = '/api/voice/call'
export const UP_RATE = 16_000
export const DOWN_RATE = 24_000

/** nothing came for this long: the line is dead, whatever the network says */
export const DEAD_MS = 12_000
export const ALIVE_MS = 5_000
/** a call whose line broke waits this long to be taken up again */
export const BACK_MS = 20_000

export interface VoiceChoice {
  id: string
  name: string
}

/** GET /api/voice */
export interface VoiceStatus {
  /** unsupported: this Mac can't (`why`). off: there is nothing of it. getting: it's being downloaded. ready: calls work. */
  state: 'unsupported' | 'off' | 'getting' | 'ready'
  /** why it can't, or why the last try to get it failed */
  why: string | null
  /** bytes, while it's being downloaded */
  done: number
  /** bytes, all of it */
  size: number
  multilingual?: boolean
  addingLanguage?: boolean
  voice: string
  voices: VoiceChoice[]
  /** when an assistant calls: that of those who have none of their own */
  ringtone: Ringtone
  /** the thread of the call that is on */
  callIn: string | null
}

/** what the call is doing, for who looks at it */
export type CallState =
  /** getting ready to hear */
  | 'starting'
  | 'listening'
  /** they are speaking */
  | 'hearing'
  | 'thinking'
  | 'speaking'

export interface Played {
  clip: number
  ms: number
  over: boolean
}

export type CallToServer =
  /**
   * first of all. `call`: the device's own name for this call. `again`: the line broke, and it dials by itself to go on with it.
   * `hands`: 'free' hears by itself when they speak; 'held' only while they hold the button. `played`: the last it played before
   * that. A line can be dead for seconds before anybody knows, and what was still there is heard meanwhile. `ring`: they pick up (Ring.id)
   */
  | { type: 'start'; call: string; again?: boolean; threadId: string; hands: 'free' | 'held'; played?: Played; ring?: string }
  /** The first live state reached this device. The connection chime starts here. */
  | { type: 'connected' }
  | { type: 'hands'; hands: 'free' | 'held' }
  /** the button is held down, or let go */
  | { type: 'talk'; down: boolean }
  /** the microphone was muted: no more audio comes until it isn't */
  | { type: 'mute'; on: boolean }
  /** how far a clip has played; `over`: to its end */
  | ({ type: 'played' } & Played)
  /** the Stop button: no more talking, and no more looking something up for it. What was handed over to the chat goes on */
  | { type: 'stop' }
  | { type: 'end' }

export type CallToClient =
  /** `doing`: "Searching the web", also while they talk about something else */
  | { type: 'state'; state: CallState; doing: string | null }
  /** what is said in it is there to read: the call's own thread */
  | { type: 'thread'; threadId: string }
  /** a clip begins: its audio follows, until `clip-end` */
  | { type: 'clip'; clip: number; text: string }
  | { type: 'clip-end'; clip: number }
  /** they may be speaking: quieter, until it's clear */
  | { type: 'duck'; on: boolean }
  /** not another sound of these clips, up to and with this one */
  | { type: 'hush'; upTo: number }
  /** they were understood, and it's their assistant's turn: a soft sound */
  | { type: 'taken' }
  /** every few seconds (ALIVE_MS), so silence can be told from a line that is dead */
  | { type: 'alive' }
  /** the call is over; `why` is for them, when they didn't end it themselves */
  | { type: 'ended'; reason: 'hung-up' | 'silence' | 'moved' | 'failed'; why: string | null }

/** "6 min", for the line a call leaves in the chat */
export function callLength(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 1) return `${Math.max(1, Math.round(ms / 1_000))} s`
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}
