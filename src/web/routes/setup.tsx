// /new/<agentId> — setting up a new assistant (a draft). Left: the chat, where it greets you and sets
// itself up as you talk. Right: its live, editable profile (a bottom sheet on phones). The panel alone
// is enough: Done works without chatting at all. Done finishes setup and opens its normal chat, where
// the same conversation continues.
import { useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useNavigate, useParams } from '@tanstack/react-router'
import { Cable, Check, Cpu, MenuIcon, Monitor, PanelRight, RotateCcw, Settings, Trash2, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import type { Agent, BrainStatus, SetupState } from '@shared/types'
import { useNavigateAction, type ActionHandler } from '@web/components/chat/action-card'
import type { ComposerHandle } from '@web/components/chat/composer'
import { ChatGptSignIn } from '@web/components/chatgpt-sign-in'
import { ClaudeSignIn } from '@web/components/claude-sign-in'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { ThreadView } from '@web/components/chat/thread-view'
import type { FlushRegistry } from '@web/components/setup/live-field'
import { ProfilePanel } from '@web/components/setup/profile-panel'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { BottomSheet, Confirm } from '@web/components/ui/dialog'
import { Menu } from '@web/components/ui/menu'
import { Tooltip } from '@web/components/ui/tooltip'
import { api, humanError } from '@web/lib/api'
import { keys, useAgentDetail, useAgents, useBrains, useProfile } from '@web/lib/queries'
import { threadActivity } from '@web/lib/thread-reducer'
import { useThread } from '@web/lib/use-thread'
import { agentName, cn, readLocal, writeLocal } from '@web/lib/utils'
import { clearReturnToSetup, markReturnToSetup } from '@web/lib/return-to-setup'
import { Splash } from './index-redirect'

const seenKey = (id: string) => `igor.setupSeen.${id}`

export function SetupPage() {
  const { agentId } = useParams({ from: '/new/$agentId' })
  const agents = useAgents()
  if (!agents.data) return <Splash />
  const agent = agents.data.find((a) => a.id === agentId)
  // discarded, or finished in another tab
  if (!agent) return <Navigate to="/" replace />
  if (!agent.setup) return <Navigate to="/a/$slug" params={{ slug: agent.slug }} replace />
  const firstRun = !agents.data.some((a) => !a.setup)
  return <Setup key={agent.id} agent={agent} firstRun={firstRun} />
}

function useIsDesktop() {
  const query = '(min-width: 768px)'
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setDesktop(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return desktop
}

function Setup({ agent, firstRun }: { agent: Agent; firstRun: boolean }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const detail = useAgentDetail(agent.id)
  const thread = useThread(agent.mainThreadId, { agentId: agent.id, isMain: true })
  const composer = useRef<ComposerHandle>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const registry = useMemo<FlushRegistry>(() => new Set(), [])
  const desktop = useIsDesktop()
  const [sheetOpen, setSheetOpen] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const navigateAction = useNavigateAction(agent.slug)

  const profile = useProfile()
  const { brain } = useBrainBlock(agent)
  const hasName = agent.name.trim().length > 0
  // first run: your own name is part of the basics too (the panel asks for it)
  const needsOwner = firstRun && !profile.isLoading && !profile.data?.name.trim()
  const blocker = !hasName ? 'Give them a name to finish' : needsOwner ? 'Add your name to finish' : null
  const display = agentName(agent)
  const activity = threadActivity(thread.state)

  // you're here: the "Back to setting up" shortcut elsewhere has done its job
  useEffect(() => clearReturnToSetup(), [])

  // "changed since you looked": the assistant edited itself after the sheet was last open. Compared
  // with the server's own stamp (never this device's clock), and kept current while the sheet is open.
  const [seen, setSeen] = useState(() => readLocal(seenKey(agent.id)))
  const markSeen = () => {
    const stamp = agent.selfEditedAt ?? ''
    writeLocal(seenKey(agent.id), stamp)
    setSeen(stamp)
  }
  const unseen = !sheetOpen && !!agent.selfEditedAt && agent.selfEditedAt !== seen
  useEffect(() => {
    if (sheetOpen && agent.selfEditedAt && agent.selfEditedAt !== seen) markSeen()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetOpen, agent.selfEditedAt])
  const setSheet = (open: boolean) => {
    markSeen()
    setSheetOpen(open)
  }
  /** what the sheet focuses when it opens (a field you were sent to), else its default */
  const sheetFocus = useRef<(() => HTMLElement | null) | null>(null)
  const openSheet = (focus?: () => HTMLElement | null) => {
    sheetFocus.current = focus ?? null
    setSheet(true)
  }

  /** Bring a panel field into view and focus it. On phones the sheet opens in the same tap, so the
   * keyboard comes up (iOS only raises it for a focus() inside the gesture). */
  const focusField = (get: () => HTMLElement | null) => {
    if (desktop) {
      const el = get()
      el?.focus()
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      return
    }
    flushSync(() => openSheet(get))
    get()?.focus()
  }
  const focusName = () => focusField(() => nameRef.current)
  const focusBlocker = () => focusField(() => (!hasName ? nameRef.current : document.getElementById('setup-you')))

  /** a page elsewhere in the app: it offers a way straight back here */
  const leave = (to: '/computer' | '/connectors' | '/settings') => {
    markReturnToSetup(agent.id)
    void navigate({ to })
  }

  const onAction: ActionHandler = (part) => {
    // while it's being set up, its settings are the panel right here
    if (part.action === 'open_assistant_settings') {
      if (desktop) nameRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      else openSheet()
      return
    }
    // a page elsewhere in the app: it offers a way straight back here
    markReturnToSetup(agent.id)
    navigateAction(part)
  }

  // the greeting couldn't run (its brain was signed out, or it failed): it tries again by itself when
  // the brain is ready; this is the button for "now"
  const greeted = thread.state.messages.some((m) => m.role === 'assistant') || !!thread.state.live
  const stalled = thread.state.loaded && !thread.state.running && !greeted && thread.state.messages.length > 0
  // the sign-in card under the chat says it all: no "signed out" note above it
  const signInCard = stalled && brain?.state === 'signed_out'
  const [retrying, setRetrying] = useState(false)
  const retry = async () => {
    setRetrying(true)
    try {
      const { started } = await api.greetAgent(agent.id)
      if (!started) toast(`${display} can’t reply yet. Check the brain in Settings.`)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setRetrying(false)
    }
  }

  const finish = async () => {
    setFinishing(true)
    try {
      await Promise.all([...registry].map((f) => f()))
      const updated = await api.updateAgent(agent.id, { setup: false })
      qc.setQueryData(keys.agent(agent.id), updated)
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.map((a) => (a.id === agent.id ? updated.agent : a)))
      // set before the refetch lands, or the shell's first-run guard (no assistants, no draft) sends us back to /new
      qc.setQueryData(keys.setup, (st: SetupState | undefined) => (st ? { ...st, hasAgents: true } : st))
      void qc.invalidateQueries({ queryKey: keys.agents })
      void qc.invalidateQueries({ queryKey: keys.setup })
      writeLocal(seenKey(agent.id), null)
      void navigate({ to: '/a/$slug', params: { slug: updated.agent.slug }, replace: true })
    } catch (e) {
      toast.error(humanError(e))
      setFinishing(false)
    }
  }

  const discard = async () => {
    setDiscarding(true)
    try {
      await api.deleteAgent(agent.id)
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.filter((a) => a.id !== agent.id))
      void qc.invalidateQueries({ queryKey: keys.agents })
      void qc.invalidateQueries({ queryKey: keys.setup })
      writeLocal(seenKey(agent.id), null)
      void navigate({ to: firstRun ? '/new' : '/', replace: true })
    } catch (e) {
      toast.error(humanError(e))
      setDiscarding(false)
    }
  }

  const status =
    activity === 'working'
      ? { text: 'Typing…', className: 'text-brand' }
      : activity === 'approval'
        ? { text: 'Needs your OK', className: 'text-warning-foreground' }
        : agent.setupReady
          ? { text: 'All set', className: 'text-success', icon: true }
          : { text: 'Setting up', className: 'text-muted-foreground' }

  // Done always answers: when something's missing it says what and takes you to the field (a
  // disabled button can't be focused, and its tooltip never shows on touch)
  const onDone = () => {
    if (blocker) {
      toast(blocker)
      focusBlocker()
      return
    }
    void finish()
  }
  const glow = agent.setupReady && !blocker
  const doneButton = (size: 'sm' | 'md' | 'lg', whyId: string) => (
    <Button
      onClick={onDone}
      loading={finishing}
      aria-disabled={blocker ? true : undefined}
      aria-describedby={blocker ? whyId : undefined}
      size={size}
      className={cn(size === 'lg' && 'w-full', blocker && 'opacity-55', glow && 'motion-safe:animate-done-glow ring-2 ring-brand/35')}
    >
      {agent.setupReady ? <Check /> : null}
      Done
    </Button>
  )
  const doneWhy = blocker ? (
    <p id="setup-done-why" className="text-[12.5px] text-muted-foreground">
      {blocker}.
    </p>
  ) : null

  const panel = (
    <ProfilePanel agent={agent} detail={detail.data} firstRun={firstRun} registry={registry} nameRef={nameRef} inSheet={!desktop} />
  )

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background">
      <header className="z-10 shrink-0 border-b bg-background/85 pt-safe backdrop-blur-md">
        <div className="flex h-14 items-center gap-2 px-2 sm:px-4">
          {!firstRun ? (
            <Tooltip label="Close (you can finish later)">
              <Link to="/" aria-label="Close. You can finish later." className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
                <X strokeWidth={1.75} />
              </Link>
            </Tooltip>
          ) : (
            // the first one: there's nothing to go back to yet, but the rest of igor is there to look at
            <Menu
              align="start"
              trigger={
                <Button variant="quiet" size="icon" aria-label="Menu">
                  <MenuIcon strokeWidth={1.75} />
                </Button>
              }
              items={[
                { label: 'Pick another brain', icon: <Cpu />, onSelect: () => void navigate({ to: '/new' }) },
                { label: 'Computer', icon: <Monitor />, onSelect: () => leave('/computer') },
                { label: 'Connectors', icon: <Cable />, onSelect: () => leave('/connectors') },
                { label: 'Settings', icon: <Settings />, onSelect: () => leave('/settings') },
              ]}
            />
          )}
          <AgentAvatar name={agent.name} src={agent.avatar} size={30} status={activity === 'idle' ? null : activity} />
          <div className="min-w-0 flex-1 leading-tight">
            <h1 className="truncate text-[15px] font-semibold tracking-tight">{display}</h1>
            <p className={cn('flex items-center gap-1 truncate text-[12.5px] transition-colors', status.className)}>
              {'icon' in status ? <Check className="size-3" strokeWidth={2.5} /> : null}
              {status.text}
            </p>
          </div>
          <button
            type="button"
            onClick={() => openSheet()}
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            aria-label={unseen ? `Details, ${display} changed something` : 'Details'}
            className="relative inline-flex h-8 items-center gap-1.5 rounded-full border border-border-strong bg-card px-3 text-[13px] font-medium shadow-soft outline-none focus-visible:ring-[3px] focus-visible:ring-ring active:scale-[0.98] md:hidden"
          >
            <PanelRight className="size-3.5" strokeWidth={1.75} />
            Details
            {unseen ? <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-brand ring-2 ring-background" aria-hidden="true" /> : null}
          </button>
          {/* phones: a compact Done next to Details once there's a name (the chat keeps its room) */}
          {!desktop && hasName ? doneButton('sm', 'setup-done-why-header') : null}
          {desktop ? (
            <Tooltip label={blocker ?? `Finish and start using ${display}`}>
              <span className="inline-flex">{doneButton('md', 'setup-done-why-header')}</span>
            </Tooltip>
          ) : null}
          {blocker ? (
            <span id="setup-done-why-header" className="sr-only">
              {blocker}
            </span>
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col" aria-label={`Chat with ${display}`}>
          <ThreadView
            thread={thread}
            threadId={agent.mainThreadId}
            agent={agent}
            composerRef={composer}
            onAction={onAction}
            empty={<Waiting agent={agent} onPick={(t) => composer.current?.setText(t)} onLeave={() => markReturnToSetup(agent.id)} />}
            hideNotes={signInCard}
            afterItems={
              stalled ? (
                <Stalled agent={agent} wrote={thread.state.messages.some((m) => m.role === 'user')} retrying={retrying} onRetry={() => void retry()} onLeave={() => markReturnToSetup(agent.id)} />
              ) : null
            }
            aboveComposer={
              !hasName ? (
                <div className="mb-2 flex items-center justify-center">
                  <button
                    type="button"
                    onClick={focusName}
                    className="rounded text-[12.5px] text-subtle-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring"
                  >
                    Skip — I’ll set it up myself
                  </button>
                </div>
              ) : null
            }
          />
        </section>
        <aside className="hidden w-[380px] shrink-0 flex-col border-l bg-sidebar md:flex lg:w-[420px]" aria-label={`${display}'s profile`}>
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
            {desktop ? panel : null}
            <DiscardLink onClick={() => setConfirmDiscard(true)} />
          </div>
        </aside>
      </div>

      {!desktop ? (
        <BottomSheet
          open={sheetOpen}
          onOpenChange={setSheet}
          title="Details"
          initialFocus={() => sheetFocus.current?.() ?? true}
          footer={
            <div className="space-y-2 text-center">
              {doneWhy}
              {doneButton('lg', 'setup-done-why')}
            </div>
          }
        >
          {panel}
          <DiscardLink onClick={() => setConfirmDiscard(true)} />
        </BottomSheet>
      ) : null}

      <Confirm
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Discard this assistant?"
        description="They go away, along with the conversation so far."
        confirmLabel="Discard"
        destructive
        loading={discarding}
        onConfirm={() => void discard()}
      />
    </div>
  )
}

function DiscardLink({ onClick }: { onClick: () => void }) {
  return (
    <div className="px-4 pb-8 sm:px-5">
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center gap-1.5 rounded text-[12.5px] text-subtle-foreground outline-none hover:text-destructive focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <Trash2 className="size-3.5" /> Discard this assistant
      </button>
    </div>
  )
}

/** Whether the draft's brain can answer right now, and what to say when it can't. */
function useBrainBlock(agent: Agent) {
  const brains = useBrains()
  const brain = brains.data?.find((b) => b.id === agent.brain)
  const blocked = !!brain && brain.state !== 'ready' && brain.state !== 'rate_limited'
  return { brain, blocked }
}

/** What the assistant waits for before it can talk, with the way to fix it right here. */
function BrainHelp({ brain, wrote = false, onLeave, className }: { brain: BrainStatus; wrote?: boolean; onLeave: () => void; className?: string }) {
  const computer = useComputerSetup()
  if (brain.state === 'waiting' && computer && computer.state !== 'running') return <ComputerSetupCard status={computer} className={cn('w-full max-w-md', className)} />
  if (brain.state === 'signed_out')
    return (
      <div className={cn('w-full max-w-md rounded-2xl border bg-card p-4 text-left shadow-soft sm:p-5', className)}>
        <p className="text-[14.5px] font-semibold">Sign in to {brain.name}</p>
        <p className="mt-0.5 mb-3.5 text-[13.5px] leading-snug text-muted-foreground">
          Your assistant thinks with your own {brain.name} plan, and {wrote ? 'answers what you wrote' : 'says hello'} as soon as you’re signed in.
        </p>
        {brain.id === 'chatgpt' ? <ChatGptSignIn brain={brain} primary /> : <ClaudeSignIn brain={brain} primary />}
      </div>
    )
  return (
    <p className={cn('max-w-sm rounded-xl bg-warning-soft px-3 py-2 text-[13.5px] break-words text-warning-foreground', className)}>
      They’ll say hello once {brain.name} {brain.state === 'waiting' ? 'answers' : 'works again'}.{' '}
      {brain.state === 'waiting' ? null : (
        <>
          {brain.detail}{' '}
          <Link to="/settings" hash="brains" onClick={onLeave} className="font-medium underline underline-offset-2">
            Open Settings
          </Link>
        </>
      )}
    </p>
  )
}

/** Before the first words arrive (or while the brain can't answer yet): a calm hello and two openers. */
function Waiting({ agent, onPick, onLeave }: { agent: Agent; onPick: (text: string) => void; onLeave: () => void }) {
  const { brain, blocked } = useBrainBlock(agent)
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex min-h-[50dvh] flex-col items-center justify-center px-2 text-center">
      <AgentAvatar name={agent.name} src={agent.avatar} size={64} />
      <h2 className="mt-4 text-[20px] font-semibold tracking-tight">Say hello</h2>
      <p className="mt-1 max-w-sm text-[15px] text-muted-foreground">
        Tell your new assistant what you’d like help with. They’ll pick a name and set themselves up as you talk.
      </p>
      {blocked && brain ? <BrainHelp brain={brain} onLeave={onLeave} className="mt-5" /> : null}
      <div className="mt-6 flex w-full max-w-md flex-col gap-2">
        {['Hi! Let’s get you set up.', 'I need help with my mail and calendar.'].map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onPick(s)}
            className="rounded-2xl border bg-card px-4 py-3 text-left text-[14.5px] shadow-soft transition-all hover:-translate-y-px hover:border-border-strong hover:shadow-float"
          >
            {s}
          </button>
        ))}
      </div>
    </motion.div>
  )
}

/** The greeting didn't come through (an error is all the chat shows): how to get it going. */
function Stalled({ agent, wrote, retrying, onRetry, onLeave }: { agent: Agent; wrote: boolean; retrying: boolean; onRetry: () => void; onLeave: () => void }) {
  const { brain, blocked } = useBrainBlock(agent)
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="mt-6 flex flex-col items-center gap-3 text-center">
      {blocked && brain ? (
        <BrainHelp brain={brain} wrote={wrote} onLeave={onLeave} />
      ) : (
        <>
          <p className="max-w-sm text-[13.5px] text-muted-foreground">Your new assistant didn’t get to say hello.</p>
          <Button variant="outline" size="sm" onClick={onRetry} loading={retrying}>
            <RotateCcw /> Try again
          </Button>
        </>
      )}
    </motion.div>
  )
}
