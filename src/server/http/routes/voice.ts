// Calls: turning them on and off, the voice, and an assistant that calls. The call itself is a WebSocket (../server.ts, ../../voice/voice.ts).
import type { Hono } from 'hono'
import { z } from 'zod'
import { isRingtone, ringKey } from '@shared/ring'
import { bus } from '../../bus'
import type { Services } from '../../services'
import { HttpError, json, notFound } from './common'

const settingsSchema = z.object({ multilingual: z.boolean().optional(), voice: z.string().max(40).optional(), ringtone: z.string().refine(isRingtone, 'There is no such ringtone.').optional() })
const saidSchema = z.object({ did: z.enum(['rings', 'answer', 'decline']) })
/** who asks for what comes next has an answer after this long, whatever it is */
const WAIT_MS = 25_000

export function voiceRoutes(api: Hono, s: Services) {
  api.get('/voice', (c) => c.json(s.voice.status()))
  api.post('/voice', (c) => c.json(s.voice.turnOn()))
  api.delete('/voice', async (c) => c.json(await s.voice.turnOff()))
  api.put('/voice', async (c) => {
    const { voice, ringtone, multilingual } = await json(c.req, settingsSchema)
    if (multilingual !== undefined) return c.json(s.voice.setMultilingual(multilingual))
    if (ringtone) s.voice.setRingtone(ringtone)
    return c.json(voice ? s.voice.setVoice(voice) : s.voice.status())
  })
  api.get('/voice/sample/:id', async (c) => {
    const wav = await s.voice.sample(c.req.param('id'))
    if (!wav) throw notFound('Voice')
    return c.body(new Uint8Array(wav), 200, { 'content-type': 'audio/wav', 'cache-control': 'private, max-age=86400' })
  })
  api.get('/voice/ring', async (c) => {
    if (c.req.query('seen') === ringKey(s.voice.ringing())) await nextRing(c.req.raw.signal)
    return c.json(s.voice.ringing())
  })
  api.post('/voice/ring/:id', async (c) => {
    const ms = s.voice.ringSaid(c.req.param('id'), (await json(c.req, saidSchema)).did)
    if (ms === null) throw new HttpError(404, 'This call is over.')
    return c.json({ ok: true, ms })
  })
}

const nextRing = (signal: AbortSignal) =>
  new Promise<void>((done) => {
    const stop = () => {
      off()
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      done()
    }
    const off = bus.on((e) => e.type === 'ring.changed' && stop())
    const timer = setTimeout(stop, WAIT_MS)
    signal.addEventListener('abort', stop)
  })
