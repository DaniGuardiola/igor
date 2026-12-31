// An assistant calls its owner. The phones are tried first, and one that rings says so; only when none has for a while, the computers
// ring out loud, too. One at a time. What a call is once somebody picks up is voice.ts. docs/architecture.md, "Calls".
import { nanoid } from 'nanoid'
import type { Ring, RingWord } from '@shared/ring'

/** how it went. missed: nobody was there; stopped: igor ended it, and that says nothing about them */
export type RingEnd = 'answered' | 'declined' | 'missed' | 'stopped'

/** What the assistant wants to talk about. */
export interface Reason {
  /** they see it while it rings */
  topic: string
  /** the first it says when they pick up */
  opening: string
  /** only for itself, in the call */
  brief: string
}

export interface RingTimes {
  /** for a phone to say that it rings */
  phoneMs: number
  /** it rings so long, from when anything does */
  ringMs: number
  /** they said that they pick up, and may still have to unlock the phone */
  unlockMs: number
}
const TIMES: RingTimes = { phoneMs: 12_000, ringMs: 45_000, unlockMs: 40_000 }
/** who picks up a moment too late still gets to know why it rang */
const LATE_MS = 10 * 60_000

interface Ringing {
  ring: Ring
  reason: Reason
  /** something rings by now, a phone or a computer */
  rings: boolean
  /** a device has it, and nothing rings any more */
  isTaken: boolean
  /** it stops by itself */
  until: number
  timer: NodeJS.Timeout | undefined
  loud: NodeJS.Timeout | undefined
  over(how: RingEnd): void
}

export function createRings(changed: () => void, times: Partial<RingTimes> = {}) {
  const { phoneMs, ringMs, unlockMs } = { ...TIMES, ...times }
  let now: Ringing | null = null
  /** nobody picked it up */
  let late: { id: string; reason: Reason; at: number } | null = null

  function last(r: Ringing, ms: number) {
    clearTimeout(r.timer)
    r.until = Date.now() + ms
    r.timer = setTimeout(() => over(r, 'missed'), ms)
  }

  function begins(r: Ringing) {
    if (r.rings) return
    r.rings = true
    last(r, ringMs)
  }

  function over(r: Ringing | null, how: RingEnd) {
    if (!r || now !== r) return
    clearTimeout(r.timer)
    clearTimeout(r.loud)
    now = null
    late = how === 'missed' ? { id: r.ring.id, reason: r.reason, at: Date.now() } : null
    r.over(how)
    changed()
  }

  return {
    /** what rings right now. Nothing, once a device has it */
    get now() {
      return now && !now.isTaken ? now.ring : null
    },
    /** … or is about to be picked up */
    get isOn() {
      return now !== null
    },

    /** `hasPhone`: there is one to try */
    begin(who: Omit<Ring, 'id' | 'topic' | 'isLoud'>, reason: Reason, hasPhone: boolean): Promise<RingEnd> {
      if (now) throw new Error('It rings already.')
      return new Promise((done) => {
        const r: Ringing = {
          ring: { ...who, id: nanoid(12), topic: reason.topic, isLoud: !hasPhone },
          reason,
          rings: false,
          isTaken: false,
          until: 0,
          timer: undefined,
          loud: undefined,
          over: done,
        }
        now = r
        if (hasPhone) {
          last(r, phoneMs + ringMs)
          r.loud = setTimeout(() => {
            r.ring = { ...r.ring, isLoud: true }
            begins(r)
            changed()
          }, phoneMs)
        } else begins(r)
        changed()
      })
    },

    /** From a device. How long it still rings, or null: it doesn't any more. */
    said(id: string, word: RingWord): number | null {
      const r = now
      if (r?.ring.id !== id) return null
      if (word === 'decline') {
        over(r, 'declined')
        return 0
      }
      if (word === 'answer') {
        if (r.isTaken) return null
        r.isTaken = true
        clearTimeout(r.loud)
        last(r, unlockMs)
        changed()
        return unlockMs
      }
      if (r.isTaken) return null
      clearTimeout(r.loud)
      begins(r)
      // one got through after all
      if (r.ring.isLoud) {
        r.ring = { ...r.ring, isLoud: false }
        changed()
      }
      return r.until - Date.now()
    },

    /** It rings, or did until just now. */
    knows: (chat: string, id: string) => (now?.ring.id === id && now.ring.chat === chat) || (late?.id === id && Date.now() - late.at < LATE_MS),

    /** They talk now, in this chat. `id`: the one they pick up; without it they called there themselves. What it's about, when that is why. */
    pickUp(chat: string, id: string | undefined): Reason | null {
      const r = now
      if (r && r.ring.chat === chat) {
        over(r, 'answered')
        return r.reason
      }
      const isLate = !!id && late?.id === id && Date.now() - late.at < LATE_MS
      const reason = isLate ? late!.reason : null
      if (isLate) late = null
      return reason
    },

    /** Nobody can pick it up any more. */
    stop: (how: 'missed' | 'stopped' = 'stopped') => over(now, how),
  }
}
