// Calls: turning them on and off, with a download that takes a few seconds. There is nobody to talk to.
import type { Hono } from 'hono'
import { DEFAULT_RINGTONE, ringKey, ringtoneOf, type Ring, type RingWord } from '../../../shared/ring'
import type { VoiceStatus } from '../../../shared/voice'
import { agentById } from './agents'
import { appEvent, nid, SPEED } from './state'

const SIZE = 762_000_000
const off = (): VoiceStatus => ({
  state: 'off',
  why: null,
  done: 0,
  size: SIZE,
  voice: 'alba',
  ringtone: DEFAULT_RINGTONE,
  voices: ['Albert', 'Vera', 'Jane', 'Eve', 'Charles', 'Paul', 'George', 'Michael'].map((name) => ({ id: name === 'Albert' ? 'alba' : name.toLowerCase(), name })),
  callIn: null,
})
/** MOCK_CALLS=1: on from the start */
let voice: VoiceStatus = { ...off(), ...(process.env.MOCK_CALLS ? { state: 'ready' } : {}) }
let timer: ReturnType<typeof setInterval> | undefined

const set = (patch: Partial<VoiceStatus>) => {
  voice = { ...voice, ...patch }
  appEvent({ type: 'voice.changed' })
  return voice
}

let ring: Ring | null = null
const setRing = (next: Ring | null) => {
  ring = next
  appEvent({ type: 'ring.changed' })
}

export function voiceRoutes(app: Hono) {
  /** An assistant calls: POST /__mock/ring?loud=1&topic=… (DELETE: it's over) */
  app.post('/__mock/ring', (c) => {
    const { id = 'a-juniper', topic = 'The train tomorrow', loud } = c.req.query()
    const a = agentById(id)
    if (!a) return c.json({ error: 'No such assistant.' }, 404)
    const ringtone = ringtoneOf(a.ringtone ?? voice.ringtone)
    setRing({ id: nid('ring'), chat: a.mainThreadId, from: a.name, avatar: a.avatar, folder: a.slug, path: `/a/${a.slug}`, topic, ringtone, isLoud: !!loud })
    return c.json(ring)
  })
  app.delete('/__mock/ring', (c) => (setRing(null), c.json({ ok: true })))
  app.get('/api/voice/ring', async (c) => {
    // as igor does: who has this one gets the next
    for (let i = 0; i < 100 && c.req.query('seen') === ringKey(ring) && !c.req.raw.signal.aborted; i++) await new Promise((r) => setTimeout(r, 250))
    return c.json(ring)
  })
  app.post('/api/voice/ring/:id', async (c) => {
    if (ring?.id !== c.req.param('id')) return c.json({ error: 'This call is over.' }, 404)
    const { did } = (await c.req.json()) as { did: RingWord }
    if (did === 'rings') setRing({ ...ring, isLoud: false })
    else setRing(null)
    return c.json({ ok: true, ms: 45_000 })
  })

  app.get('/api/voice', (c) => c.json(voice))
  app.post('/api/voice', (c) => {
    clearInterval(timer)
    timer = setInterval(() => {
      const done = Math.min(SIZE, voice.done + SIZE / 20)
      set({ done })
      if (done < SIZE) return
      clearInterval(timer)
      set({ state: 'ready', done: 0 })
    }, 300 * SPEED)
    return c.json(set({ state: 'getting', why: null, done: 0 }))
  })
  app.delete('/api/voice', (c) => {
    clearInterval(timer)
    return c.json(set(off()))
  })
  app.put('/api/voice', async (c) => c.json(set(await c.req.json())))
  app.get('/api/voice/sample/:id', (c) => c.json({ error: 'The mock has no voice.' }, 404))
}
