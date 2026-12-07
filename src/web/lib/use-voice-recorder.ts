// Records a voice note with MediaRecorder. Owns the mic stream, the recorder, the audio context used
// for the level meter, and its timers; all are released on stop, cancel and unmount.
import { useCallback, useEffect, useRef, useState } from 'react'

export type RecorderState = 'idle' | 'starting' | 'recording'

const MAX_MS = 5 * 60_000

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(m)) return m
  }
  return undefined
}

export class MicrophoneBlocked extends Error {}

/** `onRecorded`: it ended, by `stop` or because it got too long. Not after `cancel`. */
export function useVoiceRecorder(onRecorded: (recording: Blob) => void) {
  const [state, setState] = useState<RecorderState>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const res = useRef<{
    stream?: MediaStream
    recorder?: MediaRecorder
    ctx?: AudioContext
    frame?: number
    tick?: ReturnType<typeof setInterval>
    limit?: ReturnType<typeof setTimeout>
    chunks: Blob[]
  }>({ chunks: [] })
  const recorded = useRef(onRecorded)
  useEffect(() => void (recorded.current = onRecorded), [onRecorded])

  const release = useCallback(() => {
    const r = res.current
    if (r.frame) cancelAnimationFrame(r.frame)
    if (r.tick) clearInterval(r.tick)
    if (r.limit) clearTimeout(r.limit)
    r.stream?.getTracks().forEach((t) => t.stop())
    void r.ctx?.close().catch(() => {})
    res.current = { chunks: [] }
    setState('idle')
    setElapsed(0)
    setLevel(0)
  }, [])

  useEffect(() => release, [release])

  const supported = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'

  const start = useCallback(async () => {
    if (state !== 'idle') return
    setState('starting')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      release()
      throw e instanceof DOMException && e.name === 'NotAllowedError' ? new MicrophoneBlocked() : new Error("Couldn't start the microphone.")
    }
    const mimeType = pickMime()
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    const r = res.current
    r.stream = stream
    r.recorder = recorder
    r.chunks = []
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) r.chunks.push(ev.data)
    }
    recorder.onstop = () => {
      const { chunks } = r
      release()
      if (chunks.length) recorded.current(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
    }
    recorder.start(250)
    const startedAt = Date.now()
    r.tick = setInterval(() => setElapsed(Date.now() - startedAt), 200)
    r.limit = setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), MAX_MS)

    // Level meter
    try {
      const ctx = new AudioContext()
      r.ctx = ctx
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      ctx.createMediaStreamSource(stream).connect(analyser)
      const data = new Uint8Array(analyser.frequencyBinCount)
      const loop = () => {
        analyser.getByteTimeDomainData(data)
        let peak = 0
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128))
        setLevel(Math.min(1, peak / 64))
        r.frame = requestAnimationFrame(loop)
      }
      loop()
    } catch {
      // meter is cosmetic
    }
    setState('recording')
  }, [state, release])

  const stop = useCallback(() => {
    const { recorder } = res.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    else release()
  }, [release])

  const cancel = useCallback(() => {
    const r = res.current
    if (r.recorder && r.recorder.state !== 'inactive') {
      r.recorder.onstop = null
      r.recorder.stop()
    }
    release()
  }, [release])

  return { state, elapsed, level, supported, start, stop, cancel }
}
