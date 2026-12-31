// The sound of a call, in the browser's audio threads (src/web/lib/call-line.ts). A file of its own: the page's policy lets
// nothing else be one. 'igor-mic': the microphone, as igor's server takes it. 'igor-voice': the assistant's voice, and how far it is.
const UP = 16_000
const DOWN = 24_000

const gcd = (a, b) => (b ? gcd(b, a % b) : a)

/**
 * The microphone's rate to UP: each sample is a weighted sum of those around it (a sinc under a Blackman window), so what's too
 * high for UP is gone and doesn't come back as noise. A sample of UP falls between two of the microphone's in only a few ways
 * (3 to 1 at 48 kHz, 160 ways at 44.1), and each has its weights.
 */
class Mic extends AudioWorkletProcessor {
  constructor() {
    super()
    const unit = gcd(sampleRate, UP)
    this.ways = UP / unit
    this.step = sampleRate / unit
    const wide = Math.max(1, sampleRate / UP)
    const half = Math.ceil(24 * wide)
    const cut = 0.89 / wide
    this.weights = Array.from({ length: this.ways }, (_, way) => {
      const w = Float32Array.from({ length: 2 * half }, (_, k) => {
        const x = k - half + 1 - way / this.ways
        const at = (Math.PI * x) / half
        return (x ? Math.sin(Math.PI * cut * x) / (Math.PI * cut * x) : 1) * (0.42 + 0.5 * Math.cos(at) + 0.08 * Math.cos(2 * at))
      })
      const all = w.reduce((a, b) => a + b)
      return w.map((x) => x / all)
    })
    this.had = new Float32Array(2 * half + 4096)
    this.have = 0
    this.way = 0
    this.out = new Int16Array(UP / 25)
    this.n = 0
    this.peak = 0
  }
  process([input]) {
    const from = input?.[0]
    if (!from) return true
    this.had.set(from, this.have)
    this.have += from.length
    let at = 0
    while (at + this.weights[0].length <= this.have) {
      const w = this.weights[this.way]
      let y = 0
      for (let k = 0; k < w.length; k++) y += w[k] * this.had[at + k]
      this.give(y)
      this.way += this.step
      at += Math.floor(this.way / this.ways)
      this.way %= this.ways
    }
    this.had.copyWithin(0, at, this.have)
    this.have -= at
    return true
  }
  give(y) {
    this.peak = Math.max(this.peak, Math.abs(y))
    this.out[this.n++] = Math.max(-1, Math.min(1, y)) * 32767
    if (this.n < this.out.length) return
    const pcm = this.out.buffer
    this.port.postMessage({ pcm, peak: this.peak }, [pcm])
    this.out = new Int16Array(UP / 25)
    this.n = this.peak = 0
  }
}

class Voice extends AudioWorkletProcessor {
  constructor() {
    super()
    /** what is still to be heard: { n, parts, have, at, isWhole } */
    this.clips = []
    // Repeat the ring until connected. After the rising chime, let the first words through.
    this.connected = false
    this.ringing = false
    this.cue = 0
    this.step = DOWN / sampleRate
    this.gain = this.loud = 1
    this.said = 0
    /** the end of what was cut off, so that it doesn't click */
    this.tail = []
    this.port.onmessage = ({ data }) => this.take(data)
  }
  take(m) {
    if (m.ringing && !this.connected) this.ringing = true
    else if (m.connected && !this.connected) {
      this.ringing = false
      this.connected = true
      this.cue = 0
    } else if (m.pcm) {
      let clip = this.clips.find((c) => c.n === m.clip)
      if (!clip) this.clips.push((clip = { n: m.clip, parts: [], have: 0, at: 0, isWhole: false }))
      const part = new Int16Array(m.pcm)
      clip.parts.push(part)
      clip.have += part.length
    } else if (m.whole !== undefined) {
      const clip = this.clips.find((c) => c.n === m.whole)
      if (clip) clip.isWhole = true
    } else if (m.hush !== undefined) {
      const [now] = this.clips
      if (now && now.n <= m.hush) {
        const LONG = 300
        for (let i = 0; i < LONG; i++) this.tail.push(this.next(now) * this.gain * (1 - i / LONG))
      }
      this.clips = this.clips.filter((c) => c.n > m.hush)
      this.loud = 1
    } else if (m.duck !== undefined) this.loud = m.duck ? 0.2 : 1
  }
  /** the clip's next sample, between two of its own when the speakers go at another speed */
  next(clip) {
    if (clip.at >= clip.have) return 0
    let i = Math.floor(clip.at)
    const between = clip.at - i
    clip.at += this.step
    // what is over goes
    while (clip.parts.length > 1 && i >= clip.parts[0].length) {
      const { length } = clip.parts.shift()
      i -= length
      clip.at -= length
      clip.have -= length
      clip.gone = (clip.gone ?? 0) + length
    }
    const a = clip.parts[0][i]
    const b = clip.parts[0][i + 1] ?? clip.parts[1]?.[0] ?? a
    return (a + (b - a) * between) / 32768
  }
  cueSample() {
    const t = this.cue / sampleRate
    this.cue = (this.cue + 1) % (2 * sampleRate)
    if (!this.connected) {
      const phase = t
      if (phase >= 0.46) return 0
      const envelope = Math.min(1, phase * 50, (0.46 - phase) * 50)
      return 0.036 * envelope * (Math.sin(2 * Math.PI * 440 * phase) + Math.sin(2 * Math.PI * 480 * phase))
    }
    const note = (hz, x) => (x < 0 || x >= 0.15 ? 0 : 0.1 * Math.min(1, x * 100) * Math.exp(-32 * Math.max(0, x - 0.01)) * Math.sin(2 * Math.PI * hz * x))
    return note(440, t) + note(660, t - 0.1)
  }
  process(_, [output]) {
    const out = output[0]
    for (let i = 0; i < out.length; i++) {
      if (this.ringing || (this.connected && this.cue < sampleRate / 4)) {
        out[i] = this.cueSample()
        continue
      }
      this.gain += (this.loud - this.gain) * 0.002
      const [now] = this.clips
      out[i] = (this.tail.length ? this.tail.shift() : 0) + (now ? this.next(now) * this.gain : 0)
      if (!now) continue
      const isOver = now.isWhole && now.at >= now.have
      if (isOver || ++this.said >= sampleRate / 5) {
        this.said = 0
        this.port.postMessage({ clip: now.n, ms: (((now.gone ?? 0) + Math.min(now.at, now.have)) / DOWN) * 1000, over: isOver })
      }
      if (isOver) this.clips.shift()
    }
    for (const more of output.slice(1)) more.set(out)
    return true
  }
}

registerProcessor('igor-mic', Mic)
registerProcessor('igor-voice', Voice)
