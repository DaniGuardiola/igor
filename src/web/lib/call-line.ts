// A call from a browser: the microphone and the assistant's voice, over a WebSocket to igor (@shared/voice). The sound is
// made in public/call-audio.js.
import { VOICE_PATH, DOWN_RATE, type CallToClient, type CallToServer } from '@shared/voice'
import type { CallLine, LineEvents } from '@client/call'
import { isDesktopApp } from './desktop'

/** igor keeps a call for this long when its line breaks */
const BACK_MS = 20_000

const blocked = () =>
  isDesktopApp()
    ? 'igor can’t use the microphone. Allow it in System Settings, under Privacy & Security, Microphone.'
    : 'The microphone is blocked. Allow it for igor in your browser, then call again.'

/** A short, soft sound: they were understood. */
function tick(ctx: AudioContext) {
  const o = ctx.createOscillator()
  const gain = ctx.createGain()
  const at = ctx.currentTime
  o.frequency.value = 520
  gain.gain.setValueAtTime(0, at)
  gain.gain.linearRampToValueAtTime(0.05, at + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14)
  o.connect(gain).connect(ctx.destination)
  o.start(at)
  o.stop(at + 0.15)
}

export async function openLine(on: LineEvents): Promise<CallLine> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new Error('This browser can’t make calls.')
  // both at once, while the press of the button still counts: a browser starts no sound by itself. Two, because the voice's
  // pieces only fit together without a click at its own rate, and the microphone has another
  const hears = new AudioContext()
  const speaks = new AudioContext({ sampleRate: DOWN_RATE })
  let stream: MediaStream | null = null
  let ws: WebSocket | null = null
  let isOver = false
  let peak = 0
  let brokenAt = 0
  let again: ReturnType<typeof setTimeout> | undefined
  const awake = navigator.wakeLock?.request('screen').catch(() => null)

  const close = () => {
    isOver = true
    clearTimeout(again)
    stream?.getTracks().forEach((t) => t.stop())
    ws?.close()
    void hears.close().catch(() => {})
    void speaks.close().catch(() => {})
    void awake?.then((lock) => lock?.release())
  }
  try {
    const modules = Promise.all([hears, speaks].map((ctx) => ctx.audioWorklet.addModule('/call-audio.js')))
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    await modules
    await Promise.all([hears.resume(), speaks.resume()])
  } catch (e) {
    close()
    throw new Error(e instanceof DOMException && e.name === 'NotAllowedError' ? blocked() : 'Couldn’t start the microphone.')
  }

  const mic = new AudioWorkletNode(hears, 'igor-mic', { numberOfOutputs: 0 })
  hears.createMediaStreamSource(stream).connect(mic)
  const voice = new AudioWorkletNode(speaks, 'igor-voice', { numberOfInputs: 0, outputChannelCount: [2] })
  voice.connect(speaks.destination)

  const send = (m: CallToServer) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m))
  mic.port.onmessage = ({ data }: MessageEvent<{ pcm: ArrayBuffer; peak: number }>) => {
    peak = Math.max(peak, data.peak)
    if (track.enabled && ws?.readyState === WebSocket.OPEN) ws.send(data.pcm)
  }
  voice.port.onmessage = ({ data }: MessageEvent<{ clip: number; ms: number; over: boolean }>) => send({ type: 'played', ...data })

  const [track] = stream.getAudioTracks()
  // unplugged, or the browser took it away
  track.onended = () => !isOver && on.onLost('The microphone is gone.')

  function dial() {
    const mine = (ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${VOICE_PATH}`))
    mine.binaryType = 'arraybuffer'
    mine.onopen = () => {
      brokenAt = 0
      send(on.hello())
      if (!track.enabled) send({ type: 'mute', on: true })
    }
    mine.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data !== 'string') {
        const pcm = data.slice(4)
        return voice.port.postMessage({ clip: new DataView(data).getUint32(0, true), pcm }, [pcm])
      }
      const m = JSON.parse(data) as CallToClient
      if (m.type === 'clip-end') voice.port.postMessage({ whole: m.clip })
      else if (m.type === 'duck') voice.port.postMessage({ duck: m.on })
      else if (m.type === 'hush') voice.port.postMessage({ hush: m.upTo })
      else if (m.type === 'taken') tick(speaks)
      else {
        // `close` comes now, and it isn't the line that broke
        if (m.type === 'ended') isOver = true
        on.onMessage(m)
      }
    }
    mine.onclose = () => {
      if (isOver || ws !== mine) return
      brokenAt ||= Date.now()
      if (Date.now() - brokenAt > BACK_MS) return on.onLost('The connection to igor was lost.')
      // the next line counts its clips from the start
      voice.port.postMessage({ hush: Infinity })
      on.onBroken()
      again = setTimeout(dial, Math.min(2_000, 250 + (Date.now() - brokenAt) / 2))
    }
  }
  dial()

  return {
    send,
    mute(isMuted) {
      track.enabled = !isMuted
    },
    loudness() {
      const p = peak
      peak = 0
      return Math.min(1, p * 2)
    },
    close,
  }
}
