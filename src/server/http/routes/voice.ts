// Calls: turning them on and off, and the voice. The call itself is a WebSocket (../server.ts, ../../voice/voice.ts).
import type { Hono } from 'hono'
import { z } from 'zod'
import type { Services } from '../../services'
import { json, notFound } from './common'

export function voiceRoutes(api: Hono, s: Services) {
  api.get('/voice', (c) => c.json(s.voice.status()))
  api.post('/voice', (c) => c.json(s.voice.turnOn()))
  api.delete('/voice', async (c) => c.json(await s.voice.turnOff()))
  api.put('/voice', async (c) => c.json(s.voice.setVoice((await json(c.req, z.object({ voice: z.string().max(40) }))).voice)))
  api.get('/voice/sample/:id', async (c) => {
    const wav = await s.voice.sample(c.req.param('id'))
    if (!wav) throw notFound('Voice')
    return c.body(new Uint8Array(wav), 200, { 'content-type': 'audio/wav', 'cache-control': 'private, max-age=86400' })
  })
}
