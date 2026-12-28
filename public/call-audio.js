// The sound of a call, in the browser's audio threads (src/web/lib/call-line.ts). A file of its own: the page's policy lets
// nothing else be one. 'igor-mic': the microphone, as igor's server takes it. 'igor-voice': the assistant's voice, and how far it is.
const UP = 16_000
const DOWN = 24_000

class Mic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.step = sampleRate / UP
    this.into = 0
    this.sum = 0
    this.count = 0
    this.out = new Int16Array(UP / 25)
    this.n = 0
    this.peak = 0
  }
  process([input]) {
    const from = input?.[0]
    if (!from) return true
    for (const x of from) {
      // each sample is the middle of those it stands for: what's too high for 16 kHz must not come back as noise
      this.sum += x
      this.count++
      if (++this.into < this.step) continue
      this.into -= this.step
      const y = this.sum / this.count
      this.sum = this.count = 0
      this.peak = Math.max(this.peak, Math.abs(y))
      this.out[this.n++] = Math.max(-1, Math.min(1, y)) * 32767
      if (this.n < this.out.length) continue
      const pcm = this.out.buffer
      this.port.postMessage({ pcm, peak: this.peak }, [pcm])
      this.out = new Int16Array(UP / 25)
      this.n = this.peak = 0
    }
    return true
  }
}

class Voice extends AudioWorkletProcessor {
  constructor() {
    super()
    /** what is still to be heard: { n, parts, have, at, isWhole } */
    this.clips = []
    this.step = DOWN / sampleRate
    this.gain = this.loud = 1
    this.said = 0
    /** the end of what was cut off, so that it doesn't click */
    this.tail = []
    this.port.onmessage = ({ data }) => this.take(data)
  }
  take(m) {
    if (m.pcm) {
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
  process(_, [output]) {
    const out = output[0]
    for (let i = 0; i < out.length; i++) {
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
