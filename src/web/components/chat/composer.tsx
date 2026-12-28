import { ArrowUp, AudioLines, FileText, Loader2, Mic, Paperclip, Pencil, RotateCw, Square, X } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { toast } from 'sonner'
import type { UploadedFile } from '@shared/api'
import type { ReplyPart } from '@shared/types'
import { api, humanError } from '@client/api'
import { readDraft, writeDraft } from '@client/draft'
import { cn, formatBytes, formatDuration } from '@client/format'
import { useCall } from '@client/call'
import { useVoiceNotes } from '@client/queries'
import { joinWords, oneLine } from '@client/reply'
import { CallBar } from '@screens/chat/call-bar'
import { microphoneHelp } from '@web/lib/desktop'
import { MicrophoneBlocked, useVoiceRecorder } from '@web/lib/use-voice-recorder'
import { Button } from '../ui/button'
import { Confirm } from '../ui/dialog'
import { Spinner } from '../ui/spinner'
import { useAttachments, type Attachment } from './attachments'
import { useViewer, Viewer } from './viewer'
import { useVoiceNote } from './voice-note'

export interface ComposerHandle {
  addFiles: (files: File[]) => void
  setText: (text: string) => void
  /** a message that didn't go: before what's there by now */
  takeBack: (message: { text: string; files: UploadedFile[]; reply: ReplyPart | null }) => void
  /** answer this one */
  reply: (to: ReplyPart) => void
  focus: () => void
}

interface ComposerProps {
  threadId: string
  agentName: string
  running: boolean
  placeholder: string
  /** what the owner said last: ↑ brings it back */
  last: string
  onSend: (text: string, files: UploadedFile[], reply: ReplyPart | null) => void
  onStop: () => void
  /** talk instead of writing; not there: it can't be, here or now */
  onCall?: () => void
  ref?: Ref<ComposerHandle>
}

/** a finger, and no keys to type on: a keyboard comes up over the chat when the box has the focus */
const isTouch = () => matchMedia('(pointer: coarse)').matches

/** What's typed while nothing that takes words has the focus goes to the composer. */
const isForUs = (e: KeyboardEvent) =>
  (e.key.length === 1 || e.key === 'Dead') &&
  e.key !== ' ' &&
  !(e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) &&
  !document.activeElement?.closest('input, textarea, select, iframe, [contenteditable]') &&
  !document.querySelector('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]')

/** The browser asks before a reload: it would stop what's on its way. */
function useStay(on: boolean) {
  useEffect(() => {
    if (!on) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [on])
}

export function Composer({ threadId, agentName, running, placeholder, last, onSend, onStop, onCall, ref }: ComposerProps) {
  const [draft] = useState(() => readDraft(threadId))
  const [text, setText] = useState(draft.text)
  const [reply, setReply] = useState(draft.reply)
  const { files, add: addFiles, upload, remove, restore, clear } = useAttachments(threadId)
  const [stopping, setStopping] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const voiceNotes = useVoiceNotes()
  const [askSetUp, setAskSetUp] = useState(false)

  const ready = useMemo(() => files.flatMap((f) => f.uploaded ?? []), [files])
  const settled = ready.length === files.length

  // This device keeps the draft: soon after a change, and at once when the page goes.
  const now = useRef(draft)
  const save = useRef(() => writeDraft(threadId, now.current)).current
  useEffect(() => {
    now.current = { text, files: ready, reply }
    const t = setTimeout(save, 300)
    return () => clearTimeout(t)
  }, [text, ready, reply, save])
  useEffect(() => {
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [save])
  useStay(!settled)

  if (stopping && !running) setStopping(false)

  // Autosize
  useLayoutEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`
  })

  const focus = () => {
    const ta = taRef.current
    ta?.focus({ preventScroll: true })
    ta?.setSelectionRange(ta.value.length, ta.value.length)
  }
  // after what had the focus has given it back
  const focusSoon = () => setTimeout(focus, 30)

  // With a mouse and a keyboard, writing is what the page is for.
  useEffect(() => {
    if (isTouch()) return
    if (!document.querySelector('[role=dialog]')) focus()
    const type = (e: KeyboardEvent) => isForUs(e) && focus()
    window.addEventListener('keydown', type)
    return () => window.removeEventListener('keydown', type)
  }, [])

  const put = (t: string) => {
    setText(t)
    focusSoon()
  }
  useImperativeHandle(ref, () => ({
    addFiles,
    setText: put,
    takeBack: (m) => {
      put([m.text, text].filter(Boolean).join('\n\n'))
      restore(m.files)
      setReply(m.reply)
    },
    reply: (to) => {
      setReply(to)
      focusSoon()
    },
    focus,
  }))

  const canSend = (text.trim().length > 0 || files.length > 0) && settled

  const send = (words: string) => {
    onSend(words.trim(), ready, reply)
    setText('')
    setReply(null)
    clear()
    now.current = { text: '', files: [], reply: null }
    save()
  }
  const submit = () => {
    if (!canSend) return
    send(text)
    if (isTouch()) taRef.current?.blur()
  }
  const stop = () => {
    setStopping(true)
    onStop()
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    const isEmpty = !text && !files.length && !reply
    if (e.key === 'Enter' && !e.shiftKey && (!isTouch() || e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      submit()
    } else if (e.key === 'ArrowUp' && isEmpty && last) {
      e.preventDefault()
      put(last)
    } else if (e.key === 'Escape') {
      if (!text && reply) setReply(null)
      else if (isEmpty && running && !stopping) stop()
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    const pasted = Array.from(e.clipboardData.files)
    if (pasted.length) {
      e.preventDefault()
      addFiles(pasted)
    }
  }

  // ---- voice ----------------------------------------------------------------------------------------

  /** what the recording is for, when it ends by itself: to be read first */
  const sends = useRef(false)

  // with the box as it is by then
  const note = useVoiceNote(threadId, (said, isToSend) => (isToSend && settled ? send(joinWords(text, said)) : put(joinWords(text, said))))
  const isWriting = note.state === 'writing'
  useStay(isWriting)
  const voice = useVoiceRecorder((blob) => note.write(blob, sends.current, (words) => onSend(words, [], null)))

  const startVoice = async () => {
    if (voiceNotes.data && !voiceNotes.data.isSetUp) return setAskSetUp(true)
    sends.current = false
    try {
      await voice.start()
    } catch (e) {
      if (e instanceof MicrophoneBlocked) toast.error(...microphoneHelp())
      else toast.error(humanError(e))
    }
  }
  const finish = (isToSend: boolean) => {
    sends.current = isToSend
    voice.stop()
  }
  const isRecording = voice.state !== 'idle'
  // the microphone is taken
  const isCalling = !!useCall()
  useStay(isRecording)
  const { cancel } = voice
  useEffect(() => {
    if (!isRecording) return
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && cancel()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [isRecording, cancel])

  const seen = useMemo(() => ready.map((f) => ({ url: api.fileUrl(f.id), name: f.name, mime: f.mime })), [ready])

  return (
    <Viewer files={seen}>
      <div className="relative rounded-[26px] border border-border-strong/70 bg-card shadow-float transition-shadow focus-within:border-border-strong focus-within:shadow-pop">
        <CallBar threadId={threadId} onOpen={(href) => void navigate({ href })} />
        <Unfold open={!!reply}>{reply ? <ReplyChip to={reply} who={reply.mine ? 'You' : agentName} onRemove={() => setReply(null)} /> : null}</Unfold>
        <Unfold open={files.length > 0}>
          <div className="flex gap-2 overflow-x-auto px-3 pt-3 scrollbar-thin">
            {files.map((f) => (
              <FileChip key={f.key} f={f} onRetry={() => void upload(f.key)} onRemove={() => remove(f.key)} />
            ))}
          </div>
        </Unfold>

        {isRecording ? (
          <div className="flex h-[52px] items-center gap-3 px-4" role="status" aria-label="Recording">
            <span className="size-2.5 shrink-0 animate-pulse-dot rounded-full bg-destructive" />
            <span className="text-[14px] font-medium tabular-nums">{formatDuration(voice.elapsed)}</span>
            <Wave levels={voice.levels} />
          </div>
        ) : (
          <textarea
            ref={taRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            rows={1}
            placeholder={isWriting ? 'Writing down what you said…' : placeholder}
            aria-label="Message"
            enterKeyHint={isTouch() ? 'enter' : 'send'}
            className="block max-h-60 min-h-[52px] w-full resize-none bg-transparent px-4 pt-[15px] pb-1 text-[16px] leading-[1.45] outline-none placeholder:text-subtle-foreground sm:text-[15.5px]"
          />
        )}

        {note.state === 'failed' && !isRecording ? (
          <div role="status" className="mx-2 mb-2 flex items-center gap-2 rounded-2xl bg-muted py-1.5 pr-1.5 pl-3.5 text-[13.5px]">
            <span className="min-w-0 flex-1">Your recording is still here.</span>
            <Button variant="outline" size="sm" onClick={() => void note.retry()}>
              Try again
            </Button>
            <Button variant="quiet" size="icon-sm" aria-label="Delete the recording" onClick={note.drop}>
              <X />
            </Button>
          </div>
        ) : null}

        <div className="flex items-center gap-1 px-2 pb-2">
          {isRecording ? (
            <>
              <Button variant="quiet" size="icon" aria-label="Throw it away" onClick={voice.cancel}>
                <X strokeWidth={1.75} />
              </Button>
              <div className="flex-1" />
              <Button variant="quiet" size="icon" aria-label="Edit first" onClick={() => finish(false)}>
                <Pencil strokeWidth={1.75} />
              </Button>
              <Button variant="primary" size="icon" aria-label="Send" onClick={() => finish(true)}>
                <ArrowUp strokeWidth={2.25} />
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
              <Button variant="quiet" size="icon" aria-label="Attach files" tooltip="Attach" onClick={() => fileInput.current?.click()}>
                <Paperclip strokeWidth={1.75} />
              </Button>
              {voice.supported && !isCalling ? (
                <Button variant="quiet" size="icon" aria-label="Record a voice note" tooltip="Voice note" onClick={startVoice} disabled={isWriting}>
                  {isWriting ? <Loader2 className="animate-spin" /> : <Mic strokeWidth={1.75} />}
                </Button>
              ) : null}
              <div className="flex-1" />
              {running ? (
                <Button variant={canSend ? 'secondary' : 'primary'} size="icon" aria-label="Stop" onClick={stop} loading={stopping}>
                  {stopping ? null : <Square className="!size-3.5 fill-current" />}
                </Button>
              ) : null}
              {onCall && !text && !files.length ? (
                <Button variant={running ? 'quiet' : 'primary'} size="icon" aria-label={`Talk with ${agentName}`} tooltip="Talk" onClick={onCall}>
                  <AudioLines strokeWidth={2} />
                </Button>
              ) : !running || canSend ? (
                <Button variant="primary" size="icon" aria-label="Send" onClick={submit} disabled={!canSend} className="disabled:bg-muted-foreground/30 disabled:text-card disabled:opacity-100">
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
          description="Another service, Groq, turns what you say into text. Its key is free and takes a minute."
          confirmLabel="Set it up"
          onConfirm={() => void navigate({ to: '/settings/$section', params: { section: 'voice' } })}
        />
      </div>
    </Viewer>
  )
}

const Unfold = ({ open, children }: { open: boolean; children: ReactNode }) => (
  <AnimatePresence initial={false}>
    {open ? (
      <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18 }} className="overflow-hidden">
        {children}
      </motion.div>
    ) : null}
  </AnimatePresence>
)

const ReplyChip = ({ to, who, onRemove }: { to: ReplyPart; who: string; onRemove: () => void }) => (
  <div className="flex items-center gap-2 pt-2.5 pr-2 pl-4">
    <div className="min-w-0 flex-1 border-l-2 border-border-strong pl-2.5 leading-snug">
      <p className="truncate text-[12.5px] font-medium">{who}</p>
      <p className="truncate text-[13px] text-muted-foreground">{oneLine(to.text)}</p>
    </div>
    <Button variant="quiet" size="icon-sm" aria-label="Don’t reply to this" onClick={onRemove}>
      <X />
    </Button>
  </div>
)

function FileChip({ f, onRetry, onRemove }: { f: Attachment; onRetry: () => void; onRemove: () => void }) {
  const view = useViewer()
  return (
    <div className={cn('flex h-14 shrink-0 items-center rounded-xl border bg-muted/60 pr-1.5 pl-1.5', f.error && 'border-destructive/40 bg-destructive-soft')}>
      <button
        type="button"
        disabled={!f.uploaded}
        onClick={() => f.uploaded && view(api.fileUrl(f.uploaded.id))}
        className="flex items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <span className="relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-card text-muted-foreground">
          {f.preview ? (
            <img src={f.preview} alt="" className={cn('size-full object-cover', !f.uploaded && 'opacity-50')} />
          ) : f.uploaded || f.error ? (
            <FileText className="size-5" strokeWidth={1.75} />
          ) : null}
          {f.uploaded || f.error ? null : <Spinner className="absolute size-4" />}
        </span>
        <span className="max-w-36 min-w-0 pr-1">
          <span className="block truncate text-[13px] font-medium">{f.name}</span>
          <span className={cn('block truncate text-[11.5px] text-muted-foreground', f.error && 'text-destructive')}>{f.error ?? formatBytes(f.size)}</span>
        </span>
      </button>
      {f.error ? (
        <Button variant="quiet" size="icon-xs" aria-label={`Try ${f.name} again`} tooltip="Try again" onClick={onRetry}>
          <RotateCw />
        </Button>
      ) : null}
      <Button variant="quiet" size="icon-xs" aria-label={`Remove ${f.name}`} tooltip="Remove" onClick={onRemove}>
        <X />
      </Button>
    </div>
  )
}

/** What was said so far, the newest at the end. */
const Wave = ({ levels }: { levels: number[] }) => (
  <span className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden="true">
    {levels.map((level, i) => (
      <span key={i} className="w-[3px] shrink-0 rounded-full bg-foreground/45" style={{ height: 3 + level * 25 }} />
    ))}
  </span>
)
