// A call from a browser: the microphone and the assistant's voice, over a WebSocket to igor (@shared/voice). The sound is
// made in public/call-audio.js.
import { BACK_MS, DEAD_MS, DOWN_RATE, VOICE_PATH, type CallToClient, type CallToServer, type Played } from '@shared/voice'
import type { CallLine, LineEvents } from '@client/call'
import { isDesktopApp } from './desktop'

/** a try to get back that takes longer is worth another */
const TRY_MS = 5_000

const blocked = () =>
  isDesktopApp()
    ? 'igor can’t use the microphone. Allow it in System Settings, under Privacy & Security, Microphone.'
    : 'The microphone is blocked. Allow it for igor in your browser, then call again.'

function tone(ctx: AudioContext, hz: number, at = ctx.currentTime) {
  const o = ctx.createOscillator()
  const gain = ctx.createGain()
  o.frequency.value = hz
  gain.gain.setValueAtTime(0, at)
  gain.gain.linearRampToValueAtTime(0.05, at + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14)
  o.connect(gain).connect(ctx.destination)
  o.start(at)
  o.stop(at + 0.15)
  return o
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
  /** when igor last said something: every few seconds, or the line is dead and the browser doesn't know */
  let heardAt = Date.now()
  /** igor has this call */
  let isIn = false
  let connected = false
  let again: ReturnType<typeof setTimeout> | undefined
  let awake: Promise<WakeLockSentinel | null> | undefined
  /** the browser takes it back each time the page is hidden */
  const stayAwake = () => {
    if (document.visibilityState === 'visible') awake = navigator.wakeLock?.request('screen').catch(() => null)
  }
  document.addEventListener('visibilitychange', stayAwake)
  stayAwake()

  const listening = setInterval(() => ws && Date.now() - heardAt > (brokenAt ? TRY_MS : DEAD_MS) && broke(ws), 1_000)

  const close = (connected = false) => {
    isOver = true
    clearTimeout(again)
    clearInterval(listening)
    document.removeEventListener('visibilitychange', stayAwake)
    stream?.getTracks().forEach((t) => t.stop())
    ws?.close()
    ws = null
    void hears.close().catch(() => {})
    const finish = () => void speaks.close().catch(() => {})
    if (connected && speaks.state !== 'closed') {
      if (speaks.state !== 'running') void speaks.resume().catch(() => {})
      // Stop speech now. Keep its already unlocked output until the two notes have played.
      voice.disconnect()
      const at = speaks.currentTime
      tone(speaks, 660, at)
      const last = tone(speaks, 440, at + 0.1)
      const fallback = setTimeout(finish, 1000)
      last.onended = () => {
        clearTimeout(fallback)
        finish()
      }
    } else finish()
    void awake?.then((lock) => lock?.release())
  }
  try {
    const modules = Promise.all([hears, speaks].map((ctx) => ctx.audioWorklet.addModule('/call-audio.js?v=2')))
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
  voice.port.postMessage({ ringing: true })
  voice.connect(speaks.destination)

  const send = (m: CallToServer) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m))
  mic.port.onmessage = ({ data }: MessageEvent<{ pcm: ArrayBuffer; peak: number }>) => {
    peak = Math.max(peak, data.peak)
    if (connected && track.enabled && ws?.readyState === WebSocket.OPEN) ws.send(data.pcm)
  }
  let played: Played | undefined
  voice.port.onmessage = ({ data }: MessageEvent<Played>) => send({ type: 'played', ...(played = data) })

  const [track] = stream.getAudioTracks()
  // unplugged, or the browser took it away
  track.onended = () => !isOver && on.onLost('The microphone is gone.')

  function dial() {
    heardAt = Date.now()
    const mine = (ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${VOICE_PATH}`))
    mine.binaryType = 'arraybuffer'
    mine.onopen = () => {
      if (ws !== mine) return
      send({ ...on.hello(isIn), ...(isIn && { played }) })
      if (!track.enabled) send({ type: 'mute', on: true })
    }
    mine.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (ws !== mine) return
      heardAt = Date.now()
      brokenAt = 0
      if (typeof data !== 'string') {
        const pcm = data.slice(4)
        return voice.port.postMessage({ clip: new DataView(data).getUint32(0, true), pcm }, [pcm])
      }
      const m = JSON.parse(data) as CallToClient
      if (m.type === 'clip-end') voice.port.postMessage({ whole: m.clip })
      else if (m.type === 'duck') voice.port.postMessage({ duck: m.on })
      else if (m.type === 'hush') voice.port.postMessage({ hush: m.upTo })
      else if (m.type === 'taken') tone(speaks, 520)
      else if (m.type !== 'alive') {
        if (!connected && m.type === 'state' && m.state !== 'starting') {
          connected = true
          voice.port.postMessage({ connected: true })
          send({ type: 'connected' })
        }
        isIn = true
        // `close` comes now, and it isn't the line that broke
        if (m.type === 'ended') isOver = true
        on.onMessage(m)
      }
    }
    mine.onclose = () => broke(mine)
  }

  function broke(which: WebSocket) {
    if (isOver || ws !== which) return
    ws = null
    which.close()
    brokenAt ||= Date.now()
    if (Date.now() - brokenAt > BACK_MS) return on.onLost('The connection to igor was lost.')
    // igor goes on with it from there
    voice.port.postMessage({ hush: Infinity })
    on.onBroken()
    again = setTimeout(dial, Math.min(2_000, 250 + (Date.now() - brokenAt) / 2))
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
