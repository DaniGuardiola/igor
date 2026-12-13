// A voice note that's being written down. It goes on while another page is open, and one that didn't work is kept to try again.
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { api, humanError } from '@client/api'
import { readDraft, writeDraft } from '@client/draft'

type Take = (said: string, isToSend: boolean) => void

export const joinWords = (a: string, b: string) => [a.trimEnd(), b].filter(Boolean).join(' ')

class VoiceNote {
  private state: 'idle' | 'writing' | 'failed' = 'idle'
  private last: { recording: Blob; isToSend: boolean; onSend: (text: string) => void } | null = null
  private watchers = new Set<() => void>()
  /** the message box, while it's on screen */
  box: Take | null = null

  constructor(private threadId: string) {}

  look = () => this.state
  watch = (fn: () => void) => {
    this.watchers.add(fn)
    return () => void this.watchers.delete(fn)
  }
  private set(state: VoiceNote['state']) {
    this.state = state
    for (const fn of this.watchers) fn()
  }

  write = (recording: Blob, isToSend: boolean, onSend: (text: string) => void) => {
    if (recording.size < 1200) return
    this.last = { recording, isToSend, onSend }
    void this.retry()
  }
  retry = async () => {
    const { recording, isToSend, onSend } = this.last!
    this.set('writing')
    try {
      const ext = recording.type.includes('mp4') ? 'm4a' : recording.type.includes('ogg') ? 'ogg' : 'webm'
      const said = (await api.transcribe(recording, `voice-note.${ext}`)).text.trim()
      this.drop()
      if (!said) toast('Didn’t catch anything in that recording.')
      else if (this.box) this.box(said, isToSend)
      else if (isToSend) onSend(said)
      else {
        const draft = readDraft(this.threadId)
        writeDraft(this.threadId, { ...draft, text: joinWords(draft.text, said) })
      }
    } catch (e) {
      this.set('failed')
      toast.error(humanError(e))
    }
  }
  drop = () => {
    this.last = null
    this.set('idle')
  }
}

const all = new Map<string, VoiceNote>()

/** `take`: what becomes of the words while the chat is on screen */
export function useVoiceNote(threadId: string, take: Take) {
  const note = useMemo(() => {
    const it = all.get(threadId) ?? new VoiceNote(threadId)
    all.set(threadId, it)
    return it
  }, [threadId])
  const now = useRef(take)
  useEffect(() => void (now.current = take))
  useEffect(() => {
    const box: Take = (said, isToSend) => now.current(said, isToSend)
    note.box = box
    return () => {
      if (note.box === box) note.box = null
    }
  }, [note])
  return { state: useSyncExternalStore(note.watch, note.look), write: note.write, retry: note.retry, drop: note.drop }
}
