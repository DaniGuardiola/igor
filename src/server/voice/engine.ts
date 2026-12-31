// What hears and what speaks during a call: two programs of the voice pack, started for it and ended a minute after the last
// one. Nothing else in igor knows which they are, so another model, or a service, only has to be an Engine.
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:net'
import { DOWN_RATE, UP_RATE } from '@shared/voice'
import { IS_APP, paths } from '../config'
import { childEnv, spawnGroup, stopChild } from '../connectors/proc'
import { logger } from '../log'
import { BUN_FLAGS } from '../../service/install'
import { loadLanguage, type Language, type Router } from './language'
import { packDir, pocketConfig } from './pack'

const log = logger('voice')

export interface Engine {
  /** what the microphone heard next (UP_RATE, mono, 16 bit) */
  hear(pcm: Buffer): void
  /** called for every bit of it: how likely the sound just before the sample `at` is speech, 0 to 1 */
  onSpeech: ((p: number, at: number) => void) | null
  /** the words between two samples, counted from the first one heard */
  words(from: number, to: number): Promise<string>
  /** how many samples it was given so far */
  readonly at: number
  /** a sentence, spoken: pieces of audio as they're made (DOWN_RATE, mono, 16 bit) */
  router?: Router
  speak(text: string, signal: AbortSignal, language?: Language): AsyncIterable<Buffer>
  /** it stopped by itself. Whoever uses it is told once. */
  onGone: ((why: string) => void) | null
  close(): Promise<void>
}

const EAR = path.join(paths.repo, IS_APP ? 'voice/ear.mjs' : 'src/server/voice/ear.mjs')
const START_MS = 60_000

/** the folders something is in: Bun looks at their lists to find it, and at nothing else in them */
const above = (file: string): string[] => (path.dirname(file) === file ? [] : [path.dirname(file), ...above(path.dirname(file))])

/** Both programs are native code, and what is said in a call is private: they can't send it anywhere, write it, or read what's the owner's. */
const sandbox = (theirs: string[], more = '') => `(version 1)
(allow default)
(deny network-outbound)
(deny file-write*)
(allow file-write* (literal "/dev/null"))
(deny signal (target others))
${[os.homedir(), paths.home].map((f) => `(deny file-read* (subpath ${JSON.stringify(fs.realpathSync(f))}))`).join('\n')}
${theirs
  .map(
    (f) =>
      `(allow file-read* (subpath ${JSON.stringify(fs.realpathSync(f))}) ${above(fs.realpathSync(f))
        .map((d) => `(literal ${JSON.stringify(d)})`)
        .join(' ')})`,
  )
  .join('\n')}
${more}
(allow file-read-metadata)`

/** What the graphics chip runs is compiled once and kept by macOS: 3 s of every start without it. */
const METAL_CACHE = '(allow file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/C/([^/]+/)?com\\.apple\\.metal(fe)?(/|$)"))'

const freePort = () =>
  new Promise<number>((ok, no) => {
    const s = createServer()
    s.once('error', no)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => ok(port))
    })
  })

/** `hears`: false when it only has to speak */
export async function startEngine(
  voice: string,
  { dir = packDir, hears = true, spanish }: { dir?: string; hears?: boolean; /** which voice speaks it; none: English only */ spanish?: string } = {},
): Promise<Engine> {
  const multilingual = !!spanish
  const began = Date.now()
  // its real path: the sandbox goes by that
  const pack = fs.realpathSync(dir)
  let gone = false
  let closing = false
  const children: ChildProcess[] = []
  const asked = new Map<number, { ok: (text: string) => void; no: (e: Error) => void }>()

  const end = (why: string) => {
    if (gone) return
    gone = true
    for (const { no } of asked.values()) no(new Error('The voice stopped.'))
    asked.clear()
    if (closing) return
    log.warn(`the voice stopped: ${why}`)
    engine.onGone?.(why)
    void engine.close()
  }
  const start = (name: string, command: string, args: string[], stdio: ('pipe' | 'ignore')[], env = {}) => {
    const child = spawnGroup(command, args, { cwd: pack, env: childEnv({ TMPDIR: '/tmp', ...env }), stdio })
    children.push(child)
    let said = ''
    child.stderr?.on('data', (d) => (said = (said + d).slice(-2000)))
    child.on('error', (e) => end(`${name}: ${e.message}`))
    child.on('exit', (code, signal) => end(`${name} ended (${signal ?? code}) ${said.trim().split('\n').at(-1) ?? ''}`))
    return child
  }

  const config = path.join(pack, 'pocket.yaml')
  fs.writeFileSync(config, pocketConfig(pack), { mode: 0o600 })
  const router = multilingual ? loadLanguage() : undefined
  const port = await freePort()
  let esPort: number | undefined
  if (multilingual)
    do {
      esPort = await freePort()
    } while (esPort === port)
  const multi = path.join(pack, 'multi')
  const esConfig = path.join(multi, 'pocket.yaml')
  if (multilingual)
    fs.writeFileSync(
      esConfig,
      pocketConfig(multi)
        .replace('default_temperature: 0.3\n', '')
        .replace(/^replace_characters:.*$/m, `replace_characters: { '¿': '', '¡': '', '“': '', '”': '', '«': '', '»': '', '’': "'", '‘': "'", '–': ',' }`),
      { mode: 0o600 },
    )
  const SANDBOX = '/usr/bin/sandbox-exec'
  // Bun would keep what it compiled in a folder it can't write to
  const ear = hears
    ? start('hearing', SANDBOX, ['-p', sandbox([pack, EAR, process.execPath], METAL_CACHE), process.execPath, ...BUN_FLAGS, EAR, pack, ...(multilingual ? ['multi'] : [])], ['pipe', 'pipe', 'pipe'], {
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      })
    : null
  // what it prints has the words it speaks in it, so nobody reads it
  const speaker = (port: number, config: string, embedding: string) =>
    start(
      'speaking',
      SANDBOX,
      ['-p', sandbox([pack]), path.join(pack, 'pocket/pocket-tts'), 'serve', '--config', config, '--host', '127.0.0.1', '--port', String(port), '--default-voice', embedding, '--quantize'],
      ['ignore', 'ignore', 'ignore'],
      { HF_HUB_OFFLINE: '1' },
    )

  speaker(port, config, path.join(pack, 'voices', voice + '.safetensors'))
  if (esPort) speaker(esPort, esConfig, path.join(multi, `${spanish}.safetensors`))
  const write = (kind: number, body: Buffer) => {
    if (gone || !ear) return
    const head = Buffer.alloc(5)
    head.writeUInt32LE(body.length)
    head[4] = kind
    ear.stdin!.write(head)
    ear.stdin!.write(body)
  }
  ear?.stdin!.on('error', () => {})

  let heardReady!: () => void
  const earReady = new Promise<void>((ok) => (heardReady = ok))
  if (!ear) heardReady()
  let failed!: (e: Error) => void
  const never = new Promise<never>((_, no) => (failed = no))
  let line = ''
  ear?.stdout!.setEncoding('utf8')
  ear?.stdout!.on('data', (d: string) => {
    const lines = (line + d).split('\n')
    line = lines.pop()!
    for (const l of lines) {
      const m = JSON.parse(l) as { ready?: true; p?: number; at?: number; id?: number; text?: string }
      if (m.ready) heardReady()
      else if (m.p !== undefined) engine.onSpeech?.(m.p, m.at!)
      else {
        asked.get(m.id!)?.ok(m.text!)
        asked.delete(m.id!)
      }
    }
  })

  let ids = 0
  let at = 0
  const engine: Engine = {
    onSpeech: null,
    onGone: (why) => failed(new Error(why)),
    get at() {
      return at
    },
    hear(pcm) {
      at += pcm.length >> 1
      write(1, pcm)
    },
    words: (from, to) =>
      new Promise((ok, no) => {
        if (gone || !ear) return no(new Error('The voice stopped.'))
        const id = ++ids
        asked.set(id, { ok, no })
        write(2, Buffer.from(JSON.stringify({ id, from, to })))
      }),
    router,
    async *speak(text, signal, language = 'en') {
      const target = language === 'es' && esPort ? esPort : port
      const form = new FormData()
      form.set('text', text)
      const res = await fetch(`http://127.0.0.1:${target}/tts`, { method: 'POST', body: form, signal })
      if (!res.ok || !res.body) throw new Error(`The voice answered ${res.status}.`)
      // a WAV that begins before its length is known: 44 bytes, then samples
      let skip = 44
      let odd: Buffer = Buffer.alloc(0)
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        let b = Buffer.from(chunk)
        if (skip) {
          const n = Math.min(skip, b.length)
          skip -= n
          b = b.subarray(n)
        }
        if (odd.length) b = Buffer.concat([odd, b])
        odd = b.length % 2 ? Buffer.from(b.subarray(-1)) : Buffer.alloc(0)
        if (b.length > 1) yield b.subarray(0, b.length - (b.length % 2))
      }
    },
    async close() {
      closing = true
      gone = true
      await Promise.all(children.map((c) => stopChild(c, 1_000)))
    },
  }

  const speaks = async (port: number, language: Language) => {
    while (!gone) {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) }).catch(() => null)
      await res?.body?.cancel()
      if (res?.ok) break
      await new Promise((r) => setTimeout(r, 25))
    }
    // the first sentence is the slowest
    for await (const _ of engine.speak(language === 'es' ? 'Vale.' : 'Okay.', AbortSignal.timeout(START_MS), language));
  }
  const timer = setTimeout(() => failed(new Error('it took too long')), START_MS)
  try {
    await Promise.race([never, Promise.all([earReady, speaks(port, 'en'), esPort && speaks(esPort, 'es')])])
  } catch (e) {
    await engine.close()
    throw new Error(`The voice didn’t start: ${(e as Error).message}`)
  } finally {
    clearTimeout(timer)
  }
  engine.onGone = null
  log.info(`ready for a call in ${Date.now() - began} ms`)
  return engine
}

/** a sentence as a file, to hear what a voice is like */
export async function sample(engine: Engine, text: string): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const b of engine.speak(text, AbortSignal.timeout(20_000))) parts.push(b)
  const pcm = Buffer.concat(parts)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(DOWN_RATE, 24)
  head.writeUInt32LE(DOWN_RATE * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

/** milliseconds of audio in this many bytes */
export const upMs = (bytes: number) => (bytes / 2 / UP_RATE) * 1000
export const downMs = (bytes: number) => (bytes / 2 / DOWN_RATE) * 1000
