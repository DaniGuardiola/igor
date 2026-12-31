import { UP_RATE } from '@shared/voice'

// A headset may switch to speaker during pickup. Reject the ring tail and the two
// connection notes without muting the first syllable. State spans 40 ms packets.
export function connectionFilter() {
  const filters = [440, 480, 660].map((hz) => {
    const c = 2 * Math.cos((2 * Math.PI * hz) / UP_RATE)
    const r = 0.985
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0
    return (x: number) => {
      const y = r * (x - c * x1 + x2) + r * c * y1 - r * r * y2
      x2 = x1
      x1 = x
      y2 = y1
      y1 = y
      return y
    }
  })
  let remaining = Math.round(UP_RATE * 0.6)
  return (pcm: Buffer) => {
    for (let i = 0; i + 1 < pcm.length && remaining > 0; i += 2, remaining--) {
      let x = pcm.readInt16LE(i)
      for (const notch of filters) x = notch(x)
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x))), i)
    }
    return remaining > 0
  }
}
