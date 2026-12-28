// Calls: turning them on and off, with a download that takes a few seconds. There is nobody to talk to.
import type { Hono } from 'hono'
import type { VoiceStatus } from '../../../shared/voice'
import { appEvent, SPEED } from './state'

const SIZE = 762_000_000
const off = (): VoiceStatus => ({
  state: 'off',
  why: null,
  done: 0,
  size: SIZE,
  voice: 'alba',
  voices: ['Alba', 'Vera', 'Jane', 'Eve', 'Charles', 'Paul', 'George', 'Michael'].map((name) => ({ id: name.toLowerCase(), name })),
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

export function voiceRoutes(app: Hono) {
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
  app.put('/api/voice', async (c) => c.json(set({ voice: (await c.req.json()).voice })))
  app.get('/api/voice/sample/:id', (c) => c.json({ error: 'The mock has no voice.' }, 404))
}
