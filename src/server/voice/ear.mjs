// Hears: finds out when somebody speaks, and what they said. A process of its own (engine.ts starts it for a call), because
// it runs native code that isn't igor's: when that crashes, the call goes on in writing and igor doesn't notice.
//
//   bun ear.mjs <folder of the voice pack>
//
// stdin: [length, 4 bytes little-endian][kind, 1 byte][body]. Kind 1 is audio (16 kHz, mono, 16 bit); kind 2 asks for the words
// between two samples: {"id":1,"from":8000,"to":56000}. Samples are counted from the first one that ever came.
// stdout, a line each: {"ready":true}, {"p":0.93,"at":8192} (how likely the 32 ms before `at` are speech), {"id":1,"text":"Hello."}
// Audio is only in memory, and the last two minutes of it. Nothing that was said is ever logged.
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const RATE = 16_000
const KEEP = 120 * RATE
/** the model is unsure of a word that touches the edge */
const AROUND = 0.3 * RATE

const pack = process.argv[2]
const { TranscribeModel } = await import(pathToFileURL(path.join(pack, 'lib/node_modules/transcribe-cpp/dist/index.js')).href)
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)

const load = async (file, backends) => {
  for (const [i, backend] of backends.entries())
    try {
      return await TranscribeModel.load(path.join(pack, file), { backend })
    } catch (e) {
      if (i === backends.length - 1) throw e
    }
}
const [speech, words] = await Promise.all([load('speech.gguf', ['cpu']), load('words.gguf', ['metal', 'cpu'])])
const detector = speech.createVadSession()
const session = words.createSession({ nThreads: 4 })
// the first one is slow: it compiles the shaders
await session.run(new Float32Array(RATE))

const kept = new Float32Array(KEEP)
let heard = 0
const FRAME = speech.vadInfo.frameSamples
const frame = new Float32Array(FRAME)
let filled = 0
let detecting = Promise.resolve()
let hearing = Promise.resolve()
const fail = (e) => {
  console.error(e?.stack ?? String(e))
  process.exit(1)
}

function audio(body) {
  const n = body.length >> 1
  for (let i = 0; i < n; i++) {
    const x = body.readInt16LE(i * 2) / 32768
    kept[heard % KEEP] = x
    heard++
    frame[filled++] = x
    if (filled < FRAME) continue
    filled = 0
    const piece = frame.slice()
    const at = heard
    detecting = detecting
      .then(() => detector.streamFeed(piece))
      .then(({ probs }) => {
        for (const p of probs) say({ p: Math.round(p * 1000) / 1000, at })
      })
      .catch(fail)
  }
}

function understand({ id, from, to }) {
  const end = Math.min(to, heard)
  const start = Math.max(from, heard - KEEP, 0)
  const pcm = new Float32Array(Math.max(0, end - start) + 2 * AROUND)
  for (let i = start; i < end; i++) pcm[AROUND + i - start] = kept[i % KEEP]
  hearing = hearing
    .then(() => (end - start < RATE / 20 ? { text: '' } : session.run(pcm)))
    .then(({ text }) => say({ id, text: text.trim() }))
    .catch(fail)
}

let rest = Buffer.alloc(0)
process.stdin.on('data', (d) => {
  rest = rest.length ? Buffer.concat([rest, d]) : d
  while (rest.length >= 5) {
    const length = rest.readUInt32LE(0)
    if (rest.length < 5 + length) break
    const body = rest.subarray(5, 5 + length)
    if (rest[4] === 1) audio(body)
    else understand(JSON.parse(body.toString()))
    rest = rest.subarray(5 + length)
  }
})
// igor is gone, or done with it. Not dispose(): the library is known to crash in it under Bun
process.stdin.on('end', () => process.exit(0))
say({ ready: true })
