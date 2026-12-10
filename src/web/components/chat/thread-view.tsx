import { ArrowDown, RefreshCw, Upload } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Agent } from '@shared/types'
import type { ThreadController } from '@web/lib/use-thread'
import { agentName } from '@web/lib/utils'
import { Button } from '../ui/button'
import { Skeleton } from '../ui/misc'
import { Spinner } from '../ui/spinner'
import { ActionProvider, useNavigateAction, type ActionHandler } from './action-card'
import { ApprovalCard } from './approval-card'
import { Composer, type ComposerHandle } from './composer'
import { AssistantParts, DayMarker, OutcomeMarker, PendingBubble, SystemMarker, UserMessage, WorkingIndicator } from './messages'
import { TakeoverCard } from './takeover-card'
import { buildTimeline } from './timeline'

interface ThreadViewProps {
  thread: ThreadController
  threadId: string
  agent: Agent
  readOnly?: boolean
  empty?: ReactNode
  composerRef?: React.Ref<ComposerHandle>
  /** what action cards do; default: navigate to their page */
  onAction?: ActionHandler
  /** shown above the composer (e.g. a quiet "Skip" link during setup) */
  aboveComposer?: ReactNode
  /** shown after the messages, when there are any (e.g. setup's "Try again" when the greeting failed) */
  afterItems?: ReactNode
  /** leave out notes and errors: `afterItems` already says what's wrong and fixes it (setup's sign-in) */
  hideNotes?: boolean
}

const NEAR_BOTTOM = 96

export function ThreadView({ thread, threadId, agent, readOnly, empty, composerRef, onAction, aboveComposer, afterItems, hideNotes }: ThreadViewProps) {
  const { state, pending } = thread
  const navigateAction = useNavigateAction(agent.slug)
  const name = agentName(agent)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const [dragging, setDragging] = useState(false)
  const localComposer = useRef<ComposerHandle>(null)
  const prependAnchor = useRef<{ height: number; top: number } | null>(null)

  const items = useMemo(() => {
    const all = buildTimeline(state)
    return hideNotes ? all.filter((i) => i.kind !== 'system' && i.kind !== 'outcome') : all
  }, [state, hideNotes])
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
    <ActionProvider onAction={onAction ?? navigateAction}>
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
                  {items.map((item) => {
                    switch (item.kind) {
                      case 'day':
                        return <DayMarker key={item.key} label={item.label} />
                      case 'user':
                        return <UserMessage key={item.key} message={item.message} reactions={item.reactions} />
                      case 'system':
                        return <SystemMarker key={item.key} message={item.message} />
                      case 'assistant':
                        return (
                          <AssistantParts
                            key={item.key}
                            parts={item.message.parts}
                            source={item.message.source}
                            after={
                              item.approvals.length || item.outcome ? (
                                <>
                                  {item.approvals.map((a) => (
                                    <ApprovalCard key={a.id} approval={a} onResolve={(ok) => thread.resolveApproval(a.id, ok)} />
                                  ))}
                                  {item.outcome ? <OutcomeMarker {...item.outcome} /> : null}
                                </>
                              ) : null
                            }
                          />
                        )
                      case 'approval':
                        return <ApprovalCard key={item.key} approval={item.approval} onResolve={(ok) => thread.resolveApproval(item.approval.id, ok)} />
                      case 'takeover':
                        return <TakeoverCard key={item.key} takeover={item.takeover} agentName={name} />
                      case 'outcome':
                        return <OutcomeMarker key={item.key} {...item.outcome} />
                      case 'live':
                        return <LiveTurnView key={item.key} item={item} thread={thread} />
                    }
                  })}
                  {state.running && !state.live ? <WorkingIndicator activity={state.activity} /> : null}
                  {pending.map((p) => (
                    <PendingBubble key={p.tempId} p={p} onRetry={() => thread.retry(p.tempId)} onDiscard={() => thread.discard(p.tempId)} />
                  ))}
                </div>
                {afterItems}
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
            {aboveComposer}
            <Composer
              key={threadId}
              ref={composerRef ?? localComposer}
              threadId={threadId}
              running={state.running}
              placeholder={state.running ? `Add something for ${agent.name.trim() || 'them'}…` : agent.name.trim() ? `Message ${name}` : 'Message your new assistant'}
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
              <Upload className="size-6 text-brand" />
              <p className="text-[14px] font-medium">Drop to attach</p>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </ActionProvider>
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

function LiveTurnView({ item, thread }: { item: Extract<ReturnType<typeof buildTimeline>[number], { kind: 'live' }>; thread: ThreadController }) {
  const { approvals, outcome } = item
  // a turn the owner didn't start: what it writes is its own note (only send_to_user reaches them)
  const live = item.live.private ? { ...item.live, parts: item.live.parts.map((p) => (p.type === 'text' ? { ...p, private: true as const } : p)) } : item.live
  const running = live.status === 'running'
  // Split the live parts where messages arrived mid-run, so they show where the agent took them.
  const segments: { parts: typeof live.parts; after?: (typeof live.interjections)[number] }[] = []
  let from = 0
  for (const i of live.interjections) {
    segments.push({ parts: live.parts.slice(from, i.at), after: i })
    from = i.at
  }
  segments.push({ parts: live.parts.slice(from) })
  const last = segments.length - 1
  const tail = live.parts[live.parts.length - 1]
  const showWorking = running && (live.parts.length === 0 || (tail?.type === 'text' && !!thread.state.activity))

  return (
    <div className="space-y-6">
      {segments.map((seg, i) => (
        <div key={i} className="space-y-6">
          {seg.parts.length > 0 ? <AssistantParts parts={seg.parts} live={running && i === last} streaming={running && i === last} /> : null}
          {seg.after ? (
            seg.after.message.role === 'user' ? (
              <UserMessage message={seg.after.message} reactions={thread.state.reactions[seg.after.message.id]} />
            ) : (
              <AssistantParts parts={seg.after.message.parts} source={seg.after.message.source} />
            )
          ) : null}
        </div>
      ))}
      {approvals.length > 0 || outcome || showWorking ? (
        <div>
          {approvals.map((a) => (
            <ApprovalCard key={a.id} approval={a} onResolve={(ok) => thread.resolveApproval(a.id, ok)} />
          ))}
          {showWorking ? <WorkingIndicator activity={thread.state.activity} /> : null}
          {outcome && !running ? <OutcomeMarker {...outcome} /> : null}
        </div>
      ) : null}
    </div>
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
