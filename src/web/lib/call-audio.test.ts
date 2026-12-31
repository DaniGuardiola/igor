// The microphone's side of public/call-audio.js: whatever its rate, igor gets 16 kHz of what was said and nothing that wasn't.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const UP = 16_000
const source = fs.readFileSync('public/call-audio.js', 'utf8')

/** a tone at the microphone, and what igor gets of it */
function hear(rate: number, hz: number, seconds = 1): number[] {
  const made: Record<string, new () => { process(i: Float32Array[][]): boolean }> = {}
  const got: number[] = []
  class AudioWorkletProcessor {
    port = { postMessage: ({ pcm }: { pcm: ArrayBuffer }) => got.push(...new Int16Array(pcm)) }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(AudioWorkletProcessor, (name: string, it: (typeof made)[string]) => (made[name] = it), rate)
  const mic = new made['igor-mic']()
  for (let at = 0; at < rate * seconds; at += 128) mic.process([[Float32Array.from({ length: 128 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * (at + i)) / rate))]])
  return got.map((x) => x / 32767)
}

/** how much of it is this tone, and how much is anything else (dB, of a tone of 0.5) */
function split(x: number[], hz: number) {
  const mid = x.slice(800, 800 + 12_800)
  const w = (2 * Math.PI * hz) / UP
  const part = (f: (a: number) => number) => (2 / mid.length) * mid.reduce((sum, y, n) => sum + y * f(w * n), 0)
  const [s, c] = [part(Math.sin), part(Math.cos)]
  const rest = mid.reduce((sum, y, n) => sum + (y - s * Math.sin(w * n) - c * Math.cos(w * n)) ** 2, 0) / mid.length
  const dB = (power: number) => 10 * Math.log10(power / 0.125 + 1e-12)
  return { tone: dB((s * s + c * c) / 2), rest: dB(rest) }
}

for (const rate of [8_000, 16_000, 24_000, 44_100, 48_000, 96_000])
  test(`a microphone at ${rate / 1000} kHz is heard clean`, () => {
    const x = hear(rate, 1_000)
    assert.ok(Math.abs(x.length - UP) <= UP / 25, `${x.length} samples in a second`)
    const { tone, rest } = split(x, 1_000)
    assert.ok(Math.abs(tone) < 0.2, `the tone: ${tone.toFixed(2)} dB`)
    assert.ok(rest < -60, `anything else: ${rest.toFixed(0)} dB`)
    if (rate <= UP) return
    assert.ok(split(hear(rate, 6_000), 6_000).tone > -1, 'an s is still an s')
    // 10 kHz would be 6 kHz
    assert.ok(split(hear(rate, 10_000), 6_000).tone < -55, 'what is too high is gone')
  })

test('ringback repeats until pickup, then a single rising chime plays before queued speech', () => {
  let make!: new () => { take(m: unknown): void; process(i: unknown, o: Float32Array[][]): boolean }
  class Processor {
    port = { postMessage: () => {} }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    Processor,
    (name: string, ctor: typeof make) => {
      if (name === 'igor-voice') make = ctor
    },
    24000,
  )
  const voice = new make()
  const play = (n: number) => {
    const out = new Float32Array(n)
    voice.process([], [[out]])
    return out
  }
  assert.ok(play(128).every((x) => x === 0))
  voice.take({ ringing: true })
  const ring = play(48000)
  assert.ok(ring.some((x) => x > 0.05))
  assert.ok(ring.slice(12000).every((x) => x === 0))
  assert.deepEqual(play(1200), ring.slice(0, 1200))
  voice.take({ connected: true })
  voice.take({ clip: 1, pcm: new Int16Array(2400).fill(8192).buffer })
  const low = play(2400)
  voice.take({ connected: true })
  const high = play(3600)
  const amplitude = (a: Float32Array, hz: number) => Math.abs(a.reduce((s, x, i) => s + x * Math.sin((2 * Math.PI * hz * i) / 24000), 0))
  assert.ok(amplitude(low, 440) > 5 * amplitude(low, 660))
  assert.ok(amplitude(high, 660) > 5 * amplitude(high, 440))
  assert.ok(play(1200).every((x) => x === 0.25))
})
