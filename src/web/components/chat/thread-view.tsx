import { ArrowDown, RefreshCw, Upload } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Agent } from '@shared/types'
import { formatClock } from '@client/format'
import { buildTimeline } from '@client/timeline'
import type { ThreadController } from '@client/use-thread'
import { ChatItem } from '@screens/chat/item'
import { PendingBubble, WorkingIndicator } from '@screens/chat/messages'
import { Button } from '../ui/button'
import { Skeleton } from '../ui/misc'
import { Spinner } from '../ui/spinner'
import { Composer, type ComposerHandle } from './composer'

interface ThreadViewProps {
  thread: ThreadController
  threadId: string
  agent: Agent
  readOnly?: boolean
  empty?: ReactNode
  /** under the last message */
  end?: ReactNode
  composerRef?: React.Ref<ComposerHandle>
}

const NEAR_BOTTOM = 96

export function ThreadView({ thread, threadId, agent, readOnly, empty, end, composerRef }: ThreadViewProps) {
  const { state, pending } = thread
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const [dragging, setDragging] = useState(false)
  const localComposer = useRef<ComposerHandle>(null)
  const prependAnchor = useRef<{ height: number; top: number } | null>(null)

  const items = useMemo(() => buildTimeline(state), [state])
  const isEmpty = state.loaded && items.length === 0 && pending.length === 0 && !state.running
  // the empty page reads from its top, also where it doesn't fit (phones)
  const emptyNow = useRef(isEmpty)
  emptyNow.current = isEmpty

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  // Track whether the reader is at the bottom.
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
    stuck.current = near || emptyNow.current
    setShowJump(!near)
  }

  // Stick to the bottom while content grows (streaming), unless the reader scrolled up.
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const ro = new ResizeObserver(() => {
      if (prependAnchor.current) return
      if (stuck.current && !emptyNow.current) scrollToBottom()
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [scrollToBottom])

  // First load lands at the bottom.
  useLayoutEffect(() => {
    if (state.loaded) {
      stuck.current = true
      if (!emptyNow.current) scrollToBottom()
    }
  }, [state.loaded, scrollToBottom])

  // Sending always brings you back down.
  const pendingCount = pending.length
  useEffect(() => {
    if (pendingCount > 0) {
      stuck.current = true
      scrollToBottom(true)
    }
  }, [pendingCount, scrollToBottom])

  // Keep the reading position when older messages are prepended.
  useLayoutEffect(() => {
    const a = prependAnchor.current
    const el = scrollRef.current
    if (!a || !el || thread.loadingOlder) return
    el.scrollTop = el.scrollHeight - a.height + a.top
    prependAnchor.current = null
  }, [state.messages, thread.loadingOlder])

  // Infinite scroll up.
  const { loadOlder, loadingOlder } = thread
  useEffect(() => {
    const el = topRef.current
    const root = scrollRef.current
    if (!el || !root || !state.hasMore) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !loadingOlder) {
          prependAnchor.current = { height: root.scrollHeight, top: root.scrollTop }
          void loadOlder()
        }
      },
      { root, rootMargin: '400px 0px 0px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [state.hasMore, loadOlder, loadingOlder])

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (readOnly) return
    const files = Array.from(e.dataTransfer.files)
    if (files.length) (composerRef && 'current' in composerRef ? composerRef.current : localComposer.current)?.addFiles(files)
  }

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        if (readOnly || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin">
        <div ref={contentRef} className="mx-auto w-full max-w-[740px] px-4 pt-4 pb-6 sm:px-6">
          <div ref={topRef} />
          {thread.loadError ? (
            <div className="flex flex-col items-center gap-3 py-24 text-center">
              <p className="text-[14px] text-muted-foreground">{thread.loadError}</p>
              <Button variant="outline" size="sm" onClick={thread.reload}>
                <RefreshCw /> Try again
              </Button>
            </div>
          ) : !state.loaded ? (
            <LoadingSkeleton />
          ) : isEmpty ? (
            empty
          ) : (
            <>
              {state.hasMore ? <div className="flex h-10 items-center justify-center text-muted-foreground">{loadingOlder ? <Spinner /> : null}</div> : null}
              <div className="space-y-6">
                {items.map((item) => (
                  <ChatItem key={item.key} item={item} thread={thread} agent={agent} SentAt={SentAt} />
                ))}
                {state.running && !state.live ? <WorkingIndicator activity={state.activity} /> : null}
                {pending.map((p) => (
                  <PendingBubble key={p.id} p={p} onRetry={() => thread.retry(p.id)} onDiscard={() => thread.discard(p.id)} />
                ))}
                {end}
              </div>
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {showJump && state.loaded && !isEmpty ? (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className="pointer-events-none absolute inset-x-0 z-10 flex justify-center"
            style={{ bottom: readOnly ? 16 : 'calc(var(--composer-h, 120px) + 12px)' }}
          >
            <Button
              variant="outline"
              size="icon-sm"
              className="pointer-events-auto shadow-float"
              aria-label="Jump to latest"
              onClick={() => {
                stuck.current = true
                scrollToBottom(true)
              }}
            >
              <ArrowDown />
            </Button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {!readOnly ? (
        <ComposerDock>
          <Composer
            key={threadId}
            ref={composerRef ?? localComposer}
            threadId={threadId}
            running={state.running}
            placeholder={state.running ? `Add something for ${agent.name}…` : `Message ${agent.name}`}
            onSend={thread.send}
            onStop={thread.interrupt}
          />
        </ComposerDock>
      ) : null}

      <AnimatePresence>
        {dragging ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-brand/50 bg-background/80 backdrop-blur-sm"
          >
            <Upload className="size-6 text-brand-text" />
            <p className="text-[14px] font-medium">Drop to attach</p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

/** Bottom dock for the composer; publishes its height for the jump button. */
function ComposerDock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      el.parentElement?.style.setProperty('--composer-h', `${el.offsetHeight}px`)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={ref} className="relative shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5">
      <div className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent" />
      <div className="mx-auto w-full max-w-[740px]">{children}</div>
    </div>
  )
}

function SentAt({ at }: { at: string }) {
  return (
    <time className="text-[11.5px] text-subtle-foreground opacity-0 transition-opacity group-hover:opacity-100" dateTime={at}>
      {formatClock(at)}
    </time>
  )
}

function LoadingSkeleton() {
  return (
    <div className="space-y-8 pt-8" aria-busy="true" aria-label="Loading messages">
      <div className="flex justify-end">
        <Skeleton className="h-10 w-56 rounded-[20px]" />
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-9/12" />
        <Skeleton className="h-4 w-10/12" />
      </div>
      <div className="flex justify-end">
        <Skeleton className="h-10 w-40 rounded-[20px]" />
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-8/12" />
        <Skeleton className="h-4 w-6/12" />
      </div>
    </div>
  )
}
