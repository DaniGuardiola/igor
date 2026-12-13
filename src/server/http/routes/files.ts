// Files in a chat, and voice notes.
import fs from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { paths } from '../../config'
import { MAX_UPLOAD_BYTES, getFile, saveFile, toUploaded } from '../../files'
import type { Services } from '../../services'
import { fileResponse } from '../static'
import { HttpError, json, notFound, uploadedFile, uploadLimit, withTimeout } from './common'

const MIME_INLINE = /^(image\/(png|jpe?g|gif|webp|heic)|application\/pdf|audio\/|video\/|text\/plain)/

export function fileRoutes(api: Hono, s: Services) {
  api.post('/files', uploadLimit, async (c) => {
    const f = await uploadedFile(c)
    if (f.size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Files can be up to 25 MB.')
    const stored = saveFile({ name: f.name || 'file', mime: f.type, data: new Uint8Array(await f.arrayBuffer()) })
    return c.json(toUploaded(stored))
  })
  api.get('/files/:id', (c) => {
    const f = getFile(c.req.param('id'))
    if (!f || !fs.existsSync(f.path)) throw notFound('File')
    const inline = MIME_INLINE.test(f.mime)
    return fileResponse(
      f.path,
      {
        'Content-Type': f.mime,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
      },
      c.req.method,
    )
  })
  api.get('/voice-notes', (c) => c.json({ isSetUp: s.transcription.available() }))
  api.put('/voice-notes', async (c) => {
    await s.transcription.setKey((await json(c.req, z.object({ key: z.string().max(500) }))).key)
    return c.json({ isSetUp: s.transcription.available() })
  })
  api.post('/transcribe', uploadLimit, async (c) => {
    if (!s.transcription.available()) throw new HttpError(503, "Voice notes aren't set up yet: they need a key, in Settings under Voice notes.")
    const f = await uploadedFile(c)
    const ext = path.extname(f.name || '') || '.webm'
    const tmp = path.join(paths.files, `.transcribe-${nanoid(10)}${ext.replace(/[^.\w]/g, '')}`)
    fs.mkdirSync(paths.files, { recursive: true })
    fs.writeFileSync(tmp, new Uint8Array(await f.arrayBuffer()), { mode: 0o600 })
    try {
      const text = await withTimeout(s.transcription.transcribe(tmp, f.type || 'audio/webm'), 120_000, 'Transcription')
      return c.json({ text })
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  })
}
