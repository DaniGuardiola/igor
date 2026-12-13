// Files in a chat, and a voice note's words.
import type { Hono } from 'hono'
import { nid } from './state'

export let files = new Map<string, { name: string; mime: string; bytes: Uint8Array }>()

export function resetFiles() {
  files = new Map()
}

export function fileRoutes(app: Hono) {
  app.post('/api/files', async (c) => {
    const body = await c.req.parseBody()
    const file = body.file
    if (!(file instanceof File)) return c.json({ error: 'No file.' }, 400)
    const id = nid('f')
    files.set(id, { name: file.name, mime: file.type || 'application/octet-stream', bytes: new Uint8Array(await file.arrayBuffer()) })
    return c.json({ id, name: file.name, mime: file.type, size: file.size })
  })
  app.get('/api/files/:id', (c) => {
    const f = files.get(c.req.param('id'))
    if (!f) return c.json({ error: 'No such file.' }, 404)
    return new Response(f.bytes as BodyInit, { headers: { 'content-type': f.mime } })
  })
  app.post('/api/transcribe', async (c) => {
    await new Promise((r) => setTimeout(r, 800))
    return c.json({ text: 'remind me to water the plants tomorrow at nine' })
  })
}
