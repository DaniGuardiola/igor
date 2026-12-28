import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowDown, Upload } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { threadActivity } from '@shared/thread-reducer'
import type { Agent, ReplyPart } from '@shared/types'
import { api } from '@client/api'
import { call, useCall } from '@client/call'
import type { FileToSee } from '@client/files'
import { wordsOf } from '@client/reply'
import { formatMoment } from '@client/format'
import { useAgents, useShowsWork, useVoice } from '@client/queries'
import type { PendingMessage } from '@client/chat'
import { isAtWork, isMine, nearest, newest, type TimelineItem } from '@client/timeline'
import { useTimeline, type ThreadController } from '@client/use-thread'
import { ChatItem } from '@screens/chat/item'
import { Button } from '../ui/button'
import { LoadError, Skeleton } from '../ui/misc'
import { Spinner } from '../ui/spinner'
import { Composer, type ComposerHandle } from './composer'
import { ReplyTo, WebFrame } from './message-frame'
import { useScroll } from './use-scroll'
import { Viewer } from './viewer'

/** what the chat waits for, by what goes on in it */
export const NEEDS: Partial<Record<ReturnType<typeof threadActivity>, string>> = { approval: 'Needs your OK', hands: 'Needs your hands' }

/** To the card that waits for them. */
export function showCard(thread: ThreadController) {
  const card = document.querySelector('[data-asks]')
  if (card) card.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  else void thread.latest()
}

interface ThreadViewProps {
  thread: ThreadController
  threadId: string
  agent: Agent
  empty?: ReactNode
  /** under the last message */
  end?: ReactNode
  composerRef?: RefObject<ComposerHandle | null>
}

export function ThreadView({ thread, threadId, agent, empty, end, composerRef }: ThreadViewProps) {
  const { state, pending, found, latest, markRead, loadOlder, loadNewer, readAt, place } = thread
  const items = useTimeline(thread, agent.id)
  const { showsWork } = useShowsWork()
  const isEmpty = state.loaded && items.length === 0 && !state.hasMore
  const localComposer = useRef<ComposerHandle>(null)
  const composer = composerRef ?? localComposer

  const unread = (readAt && items.find((i) => i.kind === 'assistant' && (i.message ? i.at > readAt : i.parts.length))?.key) || null
  /** what came while they were away and is more than a screen starts here */
  const [newFrom, setNewFrom] = useState<string | null>(null)
  const { scroller, content, look, toEnd, letGo, onOpen, isFar, isNew } = useScroll({
    end: state.loaded && items.length ? newest(items) : null,
    hasNewer: state.hasNewer,
    found,
    nearest: (to) => nearest(items, state.messages, to),
    unread,
    place,
    onPark: (key) => items.some((i) => i.key === key && i.kind === 'assistant' && i.message) && setNewFrom(key),
    onEnd: () => document.visibilityState === 'visible' && markRead(),
  })
  // read: also what came while it was in view, or before the page came to the front
  useEffect(look, [look, state.messages])
  useEffect(() => {
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [look])

  // Sending always brings you back down.
  const sent = pending.filter((p) => p.status === 'sending').length
  useEffect(() => {
    if (sent > 0) toEnd('smooth')
  }, [sent, toEnd])

  const top = useInView(scroller, loadOlder, state.hasMore && state.messages[0]?.id)
  const bottom = useInView(scroller, loadNewer, state.hasNewer && state.messages.at(-1)?.id)

  const isDragging = useDrop((files) => composer.current?.addFiles(files))

  const files = useMemo<FileToSee[]>(
    () => [...state.messages.flatMap((m) => m.parts), ...(state.live?.parts ?? [])].flatMap((p) => (p.type === 'file' ? [{ url: api.fileUrl(p.fileId), name: p.name, mime: p.mime }] : [])),
    [state.messages, state.live?.parts],
  )
  const reply = useCallback((to: ReplyPart) => composer.current?.reply(to), [composer])
  const last = useMemo(() => {
    const mine = state.messages.findLast(isMine)
    return pending.at(-1)?.text ?? (mine ? wordsOf(mine.parts.filter((p) => p.type === 'text')) : '')
  }, [state.messages, pending])
  const running = isAtWork(state, showsWork)
  const isCallable = useVoice().data?.state === 'ready'
  const isInCall = useCall()?.threadId === threadId
  const needs = NEEDS[threadActivity(state, showsWork)]

  /** what had the focus goes; a phone's keyboard would cover the chat */
  const toComposer = useCallback(() => void (matchMedia('(pointer: coarse)').matches || composer.current?.focus()), [composer])

  // an answered question is gone, and the focus with it
  const waits = state.approvals.filter((a) => a.status === 'pending').length
  useEffect(() => () => void (waits && document.activeElement === document.body && toComposer()), [waits, toComposer])

  /** from an empty message box the keys for it turn the chat's pages */
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.key !== 'PageUp' && e.key !== 'PageDown') || !(e.target instanceof HTMLTextAreaElement) || e.target.value) return
    e.preventDefault()
    const el = scroller.current!
    if (e.key === 'PageUp') letGo()
    el.scrollBy({ top: (e.key === 'PageUp' ? -0.9 : 0.9) * el.clientHeight })
  }

  return (
    <Viewer files={files}>
      <FromAddress goTo={thread.goTo} />
      <div onKeyDown={onKeyDown} className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scroller}
          onScroll={look}
          // in a card its buttons stay in view, and a message's open nothing in the chat
          onClickCapture={(e) => {
            const opens = (e.target as Element).closest('[aria-expanded]')
            if (opens && !opens.closest('[role=group], [role=toolbar]')) onOpen(opens)
          }}
          className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none] scrollbar-thin"
        >
          <div ref={content} className="mx-auto w-full max-w-[740px] px-4 pb-6 sm:px-6">
            <div ref={top} />
            {thread.loadError ? (
              <LoadError text={thread.loadError} onRetry={thread.reload} className="py-24" />
            ) : !state.loaded ? (
              <LoadingSkeleton />
            ) : isEmpty ? (
              empty
            ) : (
              <ReplyTo value={reply}>
                {state.hasMore ? <More loading={thread.loadingOlder} /> : null}
                {items.map((item) => (
                  <One key={item.key} item={item} thread={thread} agent={agent} isNew={item.key === newFrom} onEdit={(m) => composer.current?.takeBack(m)} />
                ))}
                {end}
                {state.hasNewer ? <More loading={thread.loadingNewer} /> : null}
              </ReplyTo>
            )}
            <div ref={bottom} />
          </div>
        </div>

        <AnimatePresence>
          {(isFar || isNew) && state.loaded && !isEmpty ? (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.15 }}
              className="pointer-events-none absolute inset-x-0 z-10 flex justify-center"
              style={{ bottom: 'calc(var(--composer-h, 120px) + 12px)' }}
            >
              {needs ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="pointer-events-auto border-warning/35 bg-warning-soft text-warning-foreground shadow-float hover:bg-warning-soft"
                  onClick={() => showCard(thread)}
                >
                  {needs}
                  <ArrowDown />
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="pointer-events-auto shadow-float"
                  aria-label={isNew ? 'Jump to latest, there’s something new' : 'Jump to latest'}
                  tooltip="Jump to latest"
                  onClick={() => {
                    void latest()
                    toEnd('smooth')
                    toComposer()
                  }}
                >
                  <ArrowDown />
                  {isNew ? <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-background bg-brand" /> : null}
                </Button>
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>

        <ComposerDock>
          <Composer
            key={threadId}
            ref={composer}
            threadId={threadId}
            agentName={agent.name}
            running={running}
            placeholder={running ? `Add something for ${agent.name}…` : `Message ${agent.name}`}
            last={last}
            onSend={thread.send}
            onStop={thread.interrupt}
            onCall={isCallable && !isInCall ? () => void call(threadId) : undefined}
          />
        </ComposerDock>

        <AnimatePresence>
          {isDragging ? (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
              className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-brand/50 bg-background/80 backdrop-blur-sm"
            >
              <Upload className="size-6 text-brand-text" />
              <p className="text-[14px] font-medium">Drop to attach</p>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </Viewer>
  )
}

/** One thing in the chat. A message is an article with its writer and time for a name, so a screen reader goes from one to the next. */
const One = memo(
  ({ item, thread, agent, isNew, onEdit }: { item: TimelineItem; thread: ThreadController; agent: Agent; isNew: boolean; onEdit: (m: PendingMessage) => void }) => {
    const agents = useAgents().data
    const isSaid = item.kind === 'user' || item.kind === 'assistant'
    const who = item.kind === 'assistant' ? agent.name : item.kind === 'user' && !isMine(item.message) ? (agents?.find((a) => a.id === item.message.fromAgent)?.name ?? '') : 'You'
    return (
      <div
        className="rounded-xl"
        data-key={item.key}
        data-asks={item.kind === 'takeover' || (item.kind === 'approval' && item.approval.status === 'pending') || undefined}
        data-id={'message' in item && item.message ? item.message.id : undefined}
        {...(isSaid ? { role: 'article', 'aria-label': `${who}, ${formatMoment(item.at)}` } : item.kind === 'pending' ? { role: 'article', 'aria-label': who } : {})}
      >
        {isNew ? (
          <div className="flex items-center gap-3 pt-5 text-[11.5px] font-medium text-brand-text before:h-px before:flex-1 before:bg-brand/25 after:h-px after:flex-1 after:bg-brand/25">New</div>
        ) : null}
        <ChatItem item={item} thread={thread} agent={agent} Frame={WebFrame} onEdit={onEdit} />
      </div>
    )
  },
  (a, b) => a.item === b.item && a.agent === b.agent && a.thread.id === b.thread.id && a.isNew === b.isNew,
)

/** `?m=` is a message to go to, once: a reload is at the end again. A component of its own: its effect is there before the chat starts to load, so it loads that part only. */
function FromAddress({ goTo }: Pick<ThreadController, 'goTo'>) {
  const { m } = useSearch({ strict: false })
  const navigate = useNavigate()
  useEffect(() => {
    if (!m) return
    goTo(m)
    void navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, m: undefined }), replace: true })
  }, [m, goTo, navigate])
  return null
}

const More = ({ loading }: { loading: boolean }) => <div className="flex h-10 items-center justify-center text-muted-foreground">{loading ? <Spinner /> : null}</div>

/** Loads more when an end of what's here is near. `at`: what is at that end, so it looks again when that changes; false: that's all. */
function useInView(root: RefObject<HTMLElement | null>, load: () => void, at: string | false | undefined) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!at) return
    const io = new IntersectionObserver(([e]) => e.isIntersecting && load(), { root: root.current, rootMargin: '600px 0px' })
    io.observe(ref.current!)
    return () => io.disconnect()
  }, [root, load, at])
  return ref
}

/** Files can be let go anywhere over the page. */
function useDrop(add: (files: File[]) => void) {
  const [over, setOver] = useState(false)
  const latest = useRef(add)
  useEffect(() => void (latest.current = add))
  useEffect(() => {
    // every element it moves over says so: it's gone when it left as many as it entered
    let inside = 0
    // a picture of the page that's dragged comes as a file, too
    let isOurs = false
    const start = () => void (isOurs = true)
    const end = () => void (isOurs = false)
    window.addEventListener('dragstart', start)
    window.addEventListener('dragend', end)
    const on = (type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', fn: (e: DragEvent) => void) => {
      const listen = (e: DragEvent) => !isOurs && e.dataTransfer?.types.includes('Files') && fn(e)
      window.addEventListener(type, listen)
      return () => window.removeEventListener(type, listen)
    }
    const offs = [
      () => window.removeEventListener('dragstart', start),
      () => window.removeEventListener('dragend', end),
      on('dragenter', () => setOver(++inside > 0)),
      on('dragleave', () => setOver((inside = Math.max(0, inside - 1)) > 0)),
      on('dragover', (e) => {
        e.preventDefault()
        e.dataTransfer!.dropEffect = 'copy'
      }),
      on('drop', (e) => {
        e.preventDefault()
        inside = 0
        setOver(false)
        const files = Array.from(e.dataTransfer!.files)
        if (files.length) latest.current(files)
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [])
  return over
}

/** Bottom dock for the composer; publishes its height for the jump button and the toasts (main.tsx). */
function ComposerDock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--composer-h', `${el.offsetHeight}px`)
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      document.documentElement.style.removeProperty('--composer-h')
    }
  }, [])
  return (
    <div ref={ref} className="relative shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5">
      <div className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent" />
      <div className="mx-auto w-full max-w-[740px]">{children}</div>
    </div>
  )
}

/** A few messages of nobody. */
export function LoadingSkeleton() {
  return (
    <div className="flex flex-col items-start gap-1 pt-8 *:rounded-[20px]" aria-busy="true" aria-label="Loading messages">
      <Skeleton className="h-[42px] w-56 self-end" />
      <Skeleton className="mt-8 h-24 w-4/5" />
      <Skeleton className="h-[42px] w-44" />
      <Skeleton className="mt-8 h-[42px] w-40 self-end" />
      <Skeleton className="mt-8 h-[68px] w-3/5" />
    </div>
  )
}
