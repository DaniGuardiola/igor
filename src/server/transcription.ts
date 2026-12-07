// Voice notes → text with Groq Whisper (whisper-large-v3-turbo). The key is in ~/.igor/secrets/groq-key, from
// Settings → Voice notes.
import fs from 'node:fs/promises'
import path from 'node:path'
import { readSecret, writeSecret } from './config'
import { logger } from './log'
import type { Services, TranscriptionService } from './services'

const log = logger('transcription')
const API = 'https://api.groq.com/openai/v1'
const MODEL = 'whisper-large-v3-turbo'
const MAX_BYTES = 25_000_000 // Groq's limit for direct uploads (free tier)

const EXT: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'audio/flac': 'flac',
  'video/mp4': 'mp4',
}

/** File name Groq can infer the format from (it looks at the extension). */
export function uploadName(file: string, mime: string) {
  const base = path.basename(file)
  const ext = EXT[mime.split(';')[0].trim().toLowerCase()]
  if (path.extname(base) && (!ext || base.toLowerCase().endsWith(`.${ext}`))) return base
  return `${base.replace(/\.[^.]*$/, '') || 'voice'}.${ext ?? 'ogg'}`
}

export function createTranscription(_s: Services, opts: { fetch?: typeof fetch; key?: () => string | null; saveKey?: (key: string) => void; timeoutMs?: number } = {}): TranscriptionService {
  const key = opts.key ?? (() => readSecret('groq-key'))
  const save = opts.saveKey ?? ((k: string) => writeSecret('groq-key', k))
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? 60_000

  return {
    available: () => !!key(),

    async setKey(typed) {
      const k = typed.trim()
      if (k) {
        // it goes into a header, which takes no more than this
        if (!/^[\x21-\x7e]{1,200}$/.test(k)) throw new Error("That isn't a key from Groq. They begin with gsk_.")
        let res: Response
        try {
          res = await doFetch(`${API}/models/${MODEL}`, { headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)) })
        } catch {
          throw new Error("Couldn't reach Groq to try the key. Nothing is saved.")
        }
        await res.body?.cancel()
        if (res.status === 401 || res.status === 403) throw new Error("Groq doesn't accept this key. Copy it again, or make a new one.")
        if (!res.ok) throw new Error(`Groq couldn't check the key right now (HTTP ${res.status}). Nothing is saved.`)
      }
      save(k)
    },

    async transcribe(file, mime) {
      const k = key()
      if (!k) throw new Error("Voice notes aren't set up yet: they need a key, in Settings under Voice notes.")
      let bytes: Buffer
      try {
        bytes = await fs.readFile(file)
      } catch {
        throw new Error("Couldn't read the voice note.")
      }
      if (bytes.length === 0) throw new Error('The voice note is empty.')
      if (bytes.length > MAX_BYTES) throw new Error(`The voice note is too long to transcribe (${Math.round(bytes.length / 1e6)} MB; max 25 MB).`)
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime || 'application/octet-stream' }), uploadName(file, mime || ''))
      form.append('model', MODEL)
      form.append('response_format', 'json')
      form.append('temperature', '0')
      const started = Date.now()
      let res: Response
      try {
        res = await doFetch(`${API}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${k}` }, body: form, signal: AbortSignal.timeout(timeoutMs) })
      } catch (e) {
        if ((e as Error).name === 'TimeoutError') throw new Error(`Transcription took longer than ${Math.round(timeoutMs / 1000)}s; try again.`)
        throw new Error("Couldn't reach Groq to transcribe the voice note.")
      }
      if (!res.ok) {
        let detail = ''
        try {
          detail = ((await res.json()) as { error?: { message?: string } })?.error?.message ?? ''
        } catch {}
        log.warn(`groq ${res.status}: ${detail.slice(0, 200)}`)
        if (res.status === 429) throw new Error('Groq is rate-limiting transcriptions right now; try again in a minute.')
        if (res.status === 401 || res.status === 403) throw new Error('Groq no longer accepts the key. Put a new one in Settings, under Voice notes.')
        if (res.status === 413) throw new Error('The voice note is too long to transcribe.')
        if (res.status === 400) throw new Error(`Groq couldn't read this audio${detail ? `: ${detail.slice(0, 150)}` : ''}.`)
        throw new Error(`Transcription failed (Groq HTTP ${res.status}).`)
      }
      const data = (await res.json().catch(() => null)) as { text?: string } | null
      const text = (data?.text ?? '').trim()
      if (!text) throw new Error('No speech was detected in the voice note.')
      log.info(`transcribed ${Math.round(bytes.length / 1024)} KB in ${Date.now() - started} ms`)
      return text
    },
  }
}
