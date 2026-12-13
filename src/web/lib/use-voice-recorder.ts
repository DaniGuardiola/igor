// Records a voice note with MediaRecorder. Owns the mic stream, the recorder, the audio context that hears how loud it is,
// and its timers; all are released on stop, cancel and unmount.
import { useCallback, useEffect, useRef, useState } from 'react'

export type RecorderState = 'idle' | 'starting' | 'recording'

const MAX_MS = 5 * 60_000
/** how often it listens how loud it is */
const STEP_MS = 80
const LEVELS = 120

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(m)) return m
  }
  return undefined
}

export class MicrophoneBlocked extends Error {}

/** How loud it is now. Only for the eye: without it the recording is the same. */
function meter(stream: MediaStream, r: { ctx?: AudioContext }): () => number {
  try {
    const ctx = (r.ctx = new AudioContext())
    const analyser = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(analyser)
    const data = new Uint8Array(analyser.fftSize)
    return () => {
      analyser.getByteTimeDomainData(data)
      return Math.min(1, data.reduce((peak, v) => Math.max(peak, Math.abs(v - 128)), 0) / 64)
    }
  } catch {
    return () => 0
  }
}

/** `onRecorded`: it ended, by `stop` or because it got too long. Not after `cancel`. */
export function useVoiceRecorder(onRecorded: (recording: Blob) => void) {
  const [state, setState] = useState<RecorderState>('idle')
  const [elapsed, setElapsed] = useState(0)
  /** how loud it was, 0 to 1, newest last */
  const [levels, setLevels] = useState<number[]>([])
  const res = useRef<{ stream?: MediaStream; recorder?: MediaRecorder; ctx?: AudioContext; tick?: ReturnType<typeof setInterval>; limit?: ReturnType<typeof setTimeout>; chunks: Blob[] }>({
    chunks: [],
  })
  const recorded = useRef(onRecorded)
  useEffect(() => void (recorded.current = onRecorded), [onRecorded])

  const release = useCallback(() => {
    const r = res.current
    if (r.tick) clearInterval(r.tick)
    if (r.limit) clearTimeout(r.limit)
    r.stream?.getTracks().forEach((t) => t.stop())
    void r.ctx?.close().catch(() => {})
    res.current = { chunks: [] }
    setState('idle')
    setElapsed(0)
    setLevels([])
  }, [])

  useEffect(() => release, [release])

  const supported = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'

  const start = useCallback(async () => {
    if (state !== 'idle') return
    setState('starting')
    const r = res.current
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      release()
      throw e instanceof DOMException && e.name === 'NotAllowedError' ? new MicrophoneBlocked() : new Error('Couldn’t start the microphone.')
    }
    // cancelled, or the page is gone, while the browser asked
    if (res.current !== r) return stream.getTracks().forEach((t) => t.stop())
    const mimeType = pickMime()
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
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
    const loudness = meter(stream, r)
    const startedAt = Date.now()
    r.tick = setInterval(() => {
      setElapsed(Date.now() - startedAt)
      setLevels((l) => [...l.slice(1 - LEVELS), loudness()])
    }, STEP_MS)
    r.limit = setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), MAX_MS)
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

  return { state, elapsed, levels, supported, start, stop, cancel }
}
