// An assistant calls its owner: the phones ring, and a computer only shows it. When no phone says that it rings, the computer does.
// It becomes a call like any other once somebody picks up (voice.ts: `ring` in the first message). docs/architecture.md, "Calls".

/** Made by scripts/ringtones.ts: public/ringtones/<id>.m4a, and in the phone's app */
export const RINGTONES = [
  { id: 'ripple', name: 'Ripple' },
  { id: 'porch', name: 'Porch' },
  { id: 'lantern', name: 'Lantern' },
  { id: 'hop', name: 'Hop' },
  { id: 'orbit', name: 'Orbit' },
] as const
export type Ringtone = (typeof RINGTONES)[number]['id']
export const DEFAULT_RINGTONE: Ringtone = 'ripple'
export const isRingtone = (id: unknown): id is Ringtone => RINGTONES.some((r) => r.id === id)
/** one that a newer igor had, say, is the usual one */
export const ringtoneOf = (id: string | null | undefined): Ringtone => (isRingtone(id) ? id : DEFAULT_RINGTONE)
export const ringtonePath = (id: Ringtone) => `/ringtones/${id}.m4a`

/** GET /api/voice/ring */
export interface Ring {
  id: string
  /** the main chat of who calls */
  chat: string
  /** their name and picture, and what their colour comes from without one */
  from: string
  avatar: string | null
  folder: string
  /** their chat's page in igor */
  path: string
  /** what it's about, in a few words */
  topic: string
  ringtone: Ringtone
  /** no phone rings: the computers do */
  isLoud: boolean
}

/** which one it is, and how it rings; '-': nobody calls */
export const ringKey = (r: Ring | null) => (r ? `${r.id}${r.isLoud ? '!' : ''}` : '-')

/**
 * What a device says of it. rings: a phone, that it rings now; the computers stay quiet. answer: they want to pick up here, and only have
 * to unlock it; nothing else rings meanwhile. decline: not now.
 */
export type RingWord = 'rings' | 'answer' | 'decline'
