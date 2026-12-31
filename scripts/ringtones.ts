// Makes the ringtones an assistant calls with (src/shared/ring.ts): `bun scripts/ringtones.ts`, on a Mac, for afconvert. What it makes
// is in the repository: public/ringtones, and mobile/modules/phone takes them from there. Each is one round, with its silence; it's
// played over and over.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RINGTONES, type Ringtone } from '../src/shared/ring'

const RATE = 44_100
type Voice = (t: number, hz: number) => number

/** 69 is the A at 440 Hz */
const hz = (note: number) => 440 * 2 ** ((note - 69) / 12)
const sine = (t: number, f: number) => Math.sin(2 * Math.PI * f * t)
/** in within a few ms, so that it doesn't click, and out by itself */
const pluck = (t: number, fade: number, attack = 0.004) => Math.min(1, t / attack) * Math.exp(-t / fade)

const marimba: Voice = (t, f) => sine(t, f) * pluck(t, 0.32) + 0.28 * sine(t, f * 3.93) * pluck(t, 0.06) + 0.1 * sine(t, f * 9.2) * pluck(t, 0.02)
const wood: Voice = (t, f) => sine(t, f) * pluck(t, 0.2) + 0.5 * sine(t, f * 2.02) * pluck(t, 0.08) + 0.2 * sine(t, f * 5.1) * pluck(t, 0.015)
const bell: Voice = (t, f) => 0.7 * sine(t, f) * pluck(t, 1.1) + 0.35 * sine(t, f * 2.003) * pluck(t, 0.7) + 0.2 * sine(t, f * 3.01) * pluck(t, 0.35) + 0.12 * sine(t, f * 5.42) * pluck(t, 0.15)
const pip: Voice = (t, f) => (sine(t, f) + 0.35 * sine(t, f * 2) + 0.12 * sine(t, f * 3)) * pluck(t, 0.11)
const glow: Voice = (t, f) => (0.6 * sine(t, f * 0.998) + 0.6 * sine(t, f * 1.002) + 0.25 * sine(t, f * 2)) * Math.min(1, t / 0.05) * Math.exp(-Math.max(0, t - 0.05) / 0.45)

interface Tune {
  seconds: number
  voice: Voice
  /** when, which note, how loud */
  notes: [at: number, note: number, loud?: number][]
  /** how much of the room */
  room: number
}

const TUNES: Record<Ringtone, Tune> = {
  // up like a stone skipping over water, twice, the second time a step on
  ripple: {
    seconds: 3.4,
    voice: marimba,
    room: 0.3,
    notes: [
      ...[67, 71, 74, 79].map((n, i): [number, number, number] => [i * 0.13, n, 0.8 + i * 0.07]),
      [0.65, 76, 0.75],
      ...[69, 72, 76, 81].map((n, i): [number, number, number] => [1.1 + i * 0.13, n, 0.8 + i * 0.07]),
      [1.75, 79, 0.75],
    ],
  },
  // somebody at the door, who knows you
  porch: {
    seconds: 3.2,
    voice: wood,
    room: 0.25,
    notes: [
      [0, 60],
      [0.18, 60, 0.7],
      [0.36, 67],
      [0.72, 64],
      [1.2, 60],
      [1.38, 60, 0.7],
      [1.56, 69],
      [1.92, 67],
    ],
  },
  // slow, for quiet rooms
  lantern: {
    seconds: 4.6,
    voice: bell,
    room: 0.45,
    notes: [
      [0, 72],
      [0.5, 79, 0.8],
      [1, 76, 0.7],
      [2, 71],
      [2.5, 79, 0.8],
      [3, 74, 0.7],
    ],
  },
  // short and light
  hop: {
    seconds: 2.8,
    voice: pip,
    room: 0.18,
    notes: [0, 0.14, 0.42, 0.56, 0.84, 1.12, 1.26, 1.54].map((at, i): [number, number, number] => [at, [76, 79, 76, 81, 84, 81, 79, 76][i], i % 2 ? 0.8 : 1]),
  },
  // two that turn around each other
  orbit: {
    seconds: 4,
    voice: glow,
    room: 0.35,
    notes: [...[62, 69, 74, 69, 65, 72].map((n, i): [number, number, number] => [i * 0.4, n, 0.9]), ...[81, 77, 81].map((n, i): [number, number, number] => [0.2 + i * 0.8, n, 0.4])],
  },
}

function sound({ seconds, voice, notes, room }: Tune): Float64Array {
  const n = Math.round(seconds * RATE)
  const out = new Float64Array(n)
  for (const [at, note, loud = 1] of notes) {
    const from = Math.round(at * RATE)
    for (let i = from; i < n; i++) out[i] += loud * voice((i - from) / RATE, hz(note))
  }
  // a small room: a few echoes that get darker
  const dry = out.slice()
  for (const [ms, much] of [
    [23, 0.6],
    [41, 0.5],
    [67, 0.4],
    [97, 0.3],
    [139, 0.22],
    [197, 0.15],
  ]) {
    const back = Math.round((ms / 1000) * RATE)
    let soft = 0
    for (let i = back; i < n; i++) {
      soft += (dry[i - back] - soft) * 0.25
      out[i] += soft * much * room
    }
  }
  // its end is silence, so that the next round begins clean
  const fade = Math.round(0.15 * RATE)
  for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade
  const peak = out.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
  return out.map((x) => (x / peak) * 0.8)
}

function wav(samples: Float64Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(RATE, 24)
  b.writeUInt32LE(RATE * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((x, i) => b.writeInt16LE(Math.round(x * 32_767), 44 + i * 2))
  return b
}

const to = path.resolve(import.meta.dirname, '../public/ringtones')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-ringtones-'))
fs.mkdirSync(to, { recursive: true })
for (const { id } of RINGTONES) {
  const from = path.join(tmp, `${id}.wav`)
  fs.writeFileSync(from, wav(sound(TUNES[id])))
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '96000', from, path.join(to, `${id}.m4a`)])
}
fs.rmSync(tmp, { recursive: true })
