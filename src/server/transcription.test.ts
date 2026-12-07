import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { Services } from './services'
import { createTranscription, uploadName } from './transcription'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-tr-'))
const audio = path.join(dir, 'voice')
fs.writeFileSync(audio, Buffer.from('fake-ogg-bytes'))

const make = (fetcher: (url: string, init: RequestInit) => Promise<Response>, key: string | null = 'gsk_x') =>
  createTranscription({} as Services, { fetch: fetcher as typeof fetch, key: () => key, timeoutMs: 200 })

test('posts multipart to Groq with the right model and name', async () => {
  let seen: { url: string; auth: string; form: FormData } | null = null
  const t = make(async (url, init) => {
    seen = { url, auth: (init.headers as Record<string, string>).Authorization, form: init.body as FormData }
    return new Response(JSON.stringify({ text: ' hi, how are you ' }), { status: 200 })
  })
  assert.equal(t.available(), true)
  assert.equal(await t.transcribe(audio, 'audio/ogg'), 'hi, how are you')
  assert.equal(seen!.url, 'https://api.groq.com/openai/v1/audio/transcriptions')
  assert.equal(seen!.auth, 'Bearer gsk_x')
  assert.equal(seen!.form.get('model'), 'whisper-large-v3-turbo')
  assert.equal((seen!.form.get('file') as File).name, 'voice.ogg')
})

test('clear errors', async () => {
  const status = (code: number, body: unknown = {}) => make(async () => new Response(JSON.stringify(body), { status: code }))
  await assert.rejects(status(429).transcribe(audio, 'audio/ogg'), /rate-limiting/)
  await assert.rejects(status(401).transcribe(audio, 'audio/ogg'), /no longer accepts the key/)
  await assert.rejects(status(400, { error: { message: 'bad audio' } }).transcribe(audio, 'audio/ogg'), /couldn't read this audio: bad audio/)
  await assert.rejects(status(500).transcribe(audio, 'audio/ogg'), /HTTP 500/)
  await assert.rejects(make(async () => new Response(JSON.stringify({ text: '  ' }))).transcribe(audio, 'audio/ogg'), /No speech/)
  await assert.rejects(make(async () => Promise.reject(new TypeError('fetch failed'))).transcribe(audio, 'audio/ogg'), /Couldn't reach Groq/)
  await assert.rejects(make(async () => new Response('{}'), null).transcribe(audio, 'audio/ogg'), /aren't set up/)
  assert.equal(make(async () => new Response('{}'), null).available(), false)
  await assert.rejects(make(async () => new Response('{}')).transcribe(path.join(dir, 'missing'), 'audio/ogg'), /Couldn't read/)
})

test('a key is tried before it is kept, and nobody gets it back', async () => {
  const asked: string[] = []
  let kept = ''
  const trying = (status: number) =>
    createTranscription({} as Services, {
      fetch: (async (url: string, init: RequestInit) => {
        asked.push(`${url} ${(init.headers as Record<string, string>).Authorization}`)
        if (!status) throw new TypeError('fetch failed')
        return new Response('{}', { status })
      }) as unknown as typeof fetch,
      key: () => kept,
      saveKey: (k) => void (kept = k),
    })
  await assert.rejects(trying(401).setKey('gsk_bad'), /doesn't accept this key/)
  await assert.rejects(trying(0).setKey('gsk_x'), /Couldn't reach Groq/)
  await assert.rejects(trying(500).setKey('gsk_x'), /Nothing is saved/)
  assert.equal(asked[0], 'https://api.groq.com/openai/v1/models/whisper-large-v3-turbo Bearer gsk_bad')
  await assert.rejects(trying(200).setKey('gsk_x\ngsk_y'), /isn't a key/)
  assert.equal(asked.length, 3, 'nothing is sent that is no key')
  assert.equal(kept, '')
  const t = trying(200)
  await t.setKey(' gsk_good\n')
  assert.deepEqual([kept, t.available()], ['gsk_good', true])
  await t.setKey('')
  assert.deepEqual([t.available(), asked.length], [false, 4])
})

test('times out', async () => {
  const t = make((_url, init) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(Object.assign(new Error('t'), { name: 'TimeoutError' })))))
  await assert.rejects(t.transcribe(audio, 'audio/ogg'), /took longer than/)
})

test('uploadName gives Groq an extension it understands', () => {
  assert.equal(uploadName('/x/voice', 'audio/ogg; codecs=opus'), 'voice.ogg')
  assert.equal(uploadName('/x/note.m4a', 'audio/mp4'), 'note.m4a')
  assert.equal(uploadName('/x/blob.bin', 'audio/webm'), 'blob.webm')
  assert.equal(uploadName('/x/clip.mp3', ''), 'clip.mp3')
})
