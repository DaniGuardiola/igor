import { ArrowUp, Check, FileText, Loader2, Mic, Paperclip, Square, X } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { toast } from 'sonner'
import type { UploadedFile } from '@shared/api'
import { api, humanError } from '@web/lib/api'
import { microphoneHelp } from '@web/lib/desktop'
import { useVoiceNotes } from '@web/lib/queries'
import { MicrophoneBlocked, useVoiceRecorder } from '@web/lib/use-voice-recorder'
import { cn, formatBytes, formatDuration, readLocal, writeLocal } from '@web/lib/utils'
import { Button } from '../ui/button'
import { Confirm } from '../ui/dialog'
import { Spinner } from '../ui/spinner'
import { Tooltip } from '../ui/tooltip'

const MAX_FILE = 25 * 1024 * 1024

interface Attachment {
  key: string
  name: string
  size: number
  mime: string
  preview: string | null
  uploaded: UploadedFile | null
  error: string | null
  ctrl: AbortController
}

export interface ComposerHandle {
  addFiles: (files: File[]) => void
  setText: (text: string) => void
  focus: () => void
}

interface ComposerProps {
  threadId: string
  running: boolean
  placeholder: string
  onSend: (text: string, files: UploadedFile[]) => void
  onStop: () => void
  ref?: Ref<ComposerHandle>
}

const draftKey = (threadId: string) => `igor.draft.${threadId}`
const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

export function Composer({ threadId, running, placeholder, onSend, onStop, ref }: ComposerProps) {
  const [text, setText] = useState(() => readLocal(draftKey(threadId)) ?? '')
  const [files, setFiles] = useState<Attachment[]>([])
  const [transcribing, setTranscribing] = useState(false)
  const [stopping, setStopping] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const filesRef = useRef(files)
  filesRef.current = files
  const navigate = useNavigate()
  const voiceNotes = useVoiceNotes()
  const [askSetUp, setAskSetUp] = useState(false)
  /** a recording that couldn't become text: it can be tried again */
  const [kept, setKept] = useState<Blob | null>(null)

  // Persist the draft (debounced), so a reload or a phone switching apps doesn't lose it.
  useEffect(() => {
    const t = setTimeout(() => writeLocal(draftKey(threadId), text.trim() ? text : null), 300)
    return () => clearTimeout(t)
  }, [text, threadId])

  // Release previews and abort uploads on unmount.
  useEffect(
    () => () => {
      for (const f of filesRef.current) {
        f.ctrl.abort()
        if (f.preview) URL.revokeObjectURL(f.preview)
      }
    },
    [],
  )

  useEffect(() => {
    if (!running) setStopping(false)
  }, [running])

  // Autosize
  useLayoutEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`
  }, [text])

  const addFiles = useCallback((list: File[]) => {
    for (const file of list) {
      if (file.size > MAX_FILE) {
        toast.error(`${file.name} is over 25 MB.`)
        continue
      }
      const a: Attachment = {
        key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name || 'pasted file',
        size: file.size,
        mime: file.type,
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
        uploaded: null,
        error: null,
        ctrl: new AbortController(),
      }
      setFiles((fs) => [...fs, a])
      api
        .uploadFile(file, a.name, a.ctrl.signal)
        .then((uploaded) => setFiles((fs) => fs.map((x) => (x.key === a.key ? { ...x, uploaded } : x))))
        .catch((e) => {
          if (a.ctrl.signal.aborted) return
          setFiles((fs) => fs.map((x) => (x.key === a.key ? { ...x, error: humanError(e) } : x)))
        })
    }
  }, [])

  const removeFile = (key: string) => {
    setFiles((fs) => {
      const f = fs.find((x) => x.key === key)
      f?.ctrl.abort()
      if (f?.preview) URL.revokeObjectURL(f.preview)
      return fs.filter((x) => x.key !== key)
    })
  }

  useImperativeHandle(
    ref,
    () => ({
      addFiles,
      setText: (t: string) => {
        setText(t)
        requestAnimationFrame(() => {
          taRef.current?.focus()
          taRef.current?.setSelectionRange(t.length, t.length)
        })
      },
      focus: () => taRef.current?.focus(),
    }),
    [addFiles],
  )

  const uploading = files.some((f) => !f.uploaded && !f.error)
  const ready = files.filter((f) => f.uploaded).map((f) => f.uploaded!)
  const canSend = (text.trim().length > 0 || ready.length > 0) && !uploading

  const submit = () => {
    if (!canSend) return
    onSend(text.trim(), ready)
    setText('')
    writeLocal(draftKey(threadId), null)
    for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview)
    setFiles([])
    if (isTouch()) taRef.current?.blur()
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !isTouch()) {
      e.preventDefault()
      submit()
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    const pasted = Array.from(e.clipboardData.files)
    if (pasted.length) {
      e.preventDefault()
      addFiles(pasted)
    }
  }

  const transcribe = async (blob: Blob) => {
    if (blob.size < 1200) return
    setKept(null)
    setTranscribing(true)
    try {
      const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
      const { text: said } = await api.transcribe(blob, `voice-note.${ext}`)
      if (said.trim()) {
        setText((t) => (t.trim() ? `${t.trimEnd()} ${said.trim()}` : said.trim()))
        requestAnimationFrame(() => taRef.current?.focus())
      } else toast("Didn't catch anything in that recording.")
    } catch (e) {
      setKept(blob)
      toast.error(humanError(e))
    } finally {
      setTranscribing(false)
    }
  }
  const voice = useVoiceRecorder(transcribe)

  const startVoice = async () => {
    if (voiceNotes.data && !voiceNotes.data.isSetUp) return setAskSetUp(true)
    try {
      await voice.start()
    } catch (e) {
      if (e instanceof MicrophoneBlocked) toast.error(...microphoneHelp())
      else toast.error(humanError(e))
    }
  }

  const stop = () => {
    setStopping(true)
    onStop()
  }

  const recording = voice.state !== 'idle'

  return (
    <div className="relative rounded-[26px] border border-border-strong/70 bg-card shadow-float transition-shadow focus-within:border-border-strong focus-within:shadow-pop">
      <AnimatePresence initial={false}>
        {files.length > 0 ? (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="flex gap-2 overflow-x-auto px-3 pt-3 scrollbar-thin">
              {files.map((f) => (
                <div key={f.key} className={cn('relative flex h-14 shrink-0 items-center gap-2.5 rounded-xl border bg-muted/60 pr-8 pl-1.5', f.error && 'border-destructive/40 bg-destructive-soft')}>
                  {f.preview ? (
                    <img src={f.preview} alt="" className="size-11 rounded-lg object-cover" />
                  ) : (
                    <span className="flex size-11 items-center justify-center rounded-lg bg-card text-muted-foreground">
                      <FileText className="size-5" strokeWidth={1.75} />
                    </span>
                  )}
                  <span className="max-w-36 min-w-0">
                    <span className="block truncate text-[13px] font-medium">{f.name}</span>
                    <span className={cn('block text-[11.5px] text-muted-foreground', f.error && 'text-destructive')}>{f.error ? f.error : f.uploaded ? formatBytes(f.size) : 'Uploading…'}</span>
                  </span>
                  {!f.uploaded && !f.error ? <Spinner className="absolute top-1.5 right-7 size-3 text-muted-foreground" /> : null}
                  <button
                    type="button"
                    onClick={() => removeFile(f.key)}
                    aria-label={`Remove ${f.name}`}
                    className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {recording ? (
        <div className="flex h-[52px] items-center gap-3 px-4" role="status" aria-live="polite">
          <span className="size-2.5 animate-pulse-dot rounded-full bg-destructive" />
          <span className="text-[14px] font-medium tabular-nums">{formatDuration(voice.elapsed)}</span>
          <span className="flex h-6 flex-1 items-center gap-[3px] overflow-hidden" aria-hidden="true">
            {Array.from({ length: 28 }, (_, i) => {
              const wave = Math.sin((i + voice.elapsed / 90) * 0.7) * 0.5 + 0.5
              const h = 4 + voice.level * 20 * (0.35 + wave * 0.65)
              return <span key={i} className="w-[3px] rounded-full bg-foreground/35" style={{ height: `${h}px` }} />
            })}
          </span>
          <span className="hidden text-[12.5px] text-muted-foreground sm:inline">Listening…</span>
        </div>
      ) : (
        <textarea
          ref={taRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          rows={1}
          placeholder={transcribing ? 'Transcribing your voice note…' : placeholder}
          aria-label="Message"
          enterKeyHint={isTouch() ? 'enter' : 'send'}
          className="block max-h-60 min-h-[52px] w-full resize-none bg-transparent px-4 pt-[15px] pb-1 text-[16px] leading-[1.45] outline-none placeholder:text-subtle-foreground sm:text-[15.5px]"
        />
      )}

      {kept && !recording ? (
        <div role="status" className="mx-2 mb-2 flex items-center gap-2 rounded-2xl bg-muted py-1.5 pr-1.5 pl-3.5 text-[13.5px]">
          <span className="min-w-0 flex-1">Your recording is still here.</span>
          <Button variant="outline" size="sm" onClick={() => void transcribe(kept)}>
            Try again
          </Button>
          <Button variant="quiet" size="icon-sm" aria-label="Delete the recording" onClick={() => setKept(null)}>
            <X />
          </Button>
        </div>
      ) : null}

      <div className="flex items-center gap-1 px-2 pb-2">
        {recording ? (
          <>
            <Button variant="quiet" size="sm" onClick={voice.cancel}>
              Cancel
            </Button>
            <div className="flex-1" />
            <Button variant="primary" size="icon" onClick={voice.stop} aria-label="Finish voice note">
              <Check strokeWidth={2.25} />
            </Button>
          </>
        ) : (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
            <Tooltip label="Attach files">
              <Button variant="quiet" size="icon" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
                <Paperclip strokeWidth={1.75} />
              </Button>
            </Tooltip>
            {voice.supported ? (
              <Tooltip label="Voice note">
                <Button variant="quiet" size="icon" aria-label="Record a voice note" onClick={startVoice} disabled={transcribing}>
                  {transcribing ? <Loader2 className="animate-spin" /> : <Mic strokeWidth={1.75} />}
                </Button>
              </Tooltip>
            ) : null}
            <div className="flex-1" />
            {running ? (
              <Tooltip label="Stop">
                <Button variant={canSend ? 'secondary' : 'primary'} size="icon" aria-label="Stop" onClick={stop} loading={stopping}>
                  {stopping ? null : <Square className="!size-3.5 fill-current" />}
                </Button>
              </Tooltip>
            ) : null}
            {!running || canSend ? (
              <Button
                variant="primary"
                size="icon"
                aria-label={running ? 'Send (adds to what it is doing)' : 'Send'}
                onClick={submit}
                disabled={!canSend}
                className="disabled:bg-muted-foreground/30 disabled:opacity-100 disabled:text-card"
              >
                <ArrowUp strokeWidth={2.25} />
              </Button>
            ) : null}
          </>
        )}
      </div>
      <Confirm
        open={askSetUp}
        onOpenChange={setAskSetUp}
        title="Voice notes need a key first"
        description="Another service, Groq, turns what you say into text. igor needs a key from them, which is free and takes a minute."
        confirmLabel="Set it up"
        onConfirm={() => void navigate({ to: '/settings', hash: 'voice' })}
      />
    </div>
  )
}
