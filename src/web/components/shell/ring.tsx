// An assistant calls. While a phone rings, or may still, that's a small card here, without a sound. When none does, it takes the whole
// window and rings. docs/architecture.md, "Calls".
import { Dialog } from '@base-ui/react/dialog'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Phone, PhoneOff } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ringtonePath, type Ring, type Ringtone } from '@shared/ring'
import { api, apiUrl } from '@client/api'
import { call } from '@client/call'
import { keys, useAgents, useRing } from '@client/queries'
import { useDesktopCommand } from '@web/lib/desktop'
import { useCallTitle } from '@web/lib/title'
import { AgentAvatar } from '../ui/avatar'
import { Button } from '../ui/button'
import { Logo } from './logo'

/** igor ends each before this. A page that lost igor doesn't hear of that. */
const LONGEST_MS = 60_000

export function Ringing() {
  const ring = useRing().data ?? null
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [hushed, hush] = useHushed()
  // the Mac app's window closes: nothing would be there to stop the sound with
  useDesktopCommand((command) => {
    if (command === 'hang-up' && ring) hush(ring.id)
    return false
  })
  const id = ring?.id
  useEffect(() => {
    if (!id) return
    const timer = setTimeout(() => {
      qc.setQueryData(keys.ring, null)
      void qc.invalidateQueries({ queryKey: keys.ring })
    }, LONGEST_MS)
    return () => clearTimeout(timer)
  }, [id, qc])

  /** what they do stops it here at once; igor tells the other devices */
  const say = (id: string, did: 'answer' | 'decline') => {
    qc.setQueryData(keys.ring, null)
    // it can be over by now, and then there's nothing left to do
    void api
      .ringSaid(id, did)
      .catch(() => {})
      .finally(() => qc.invalidateQueries({ queryKey: keys.ring }))
  }
  useAnswerFromAddress((id) => say(id, 'answer'))
  const act = ring && {
    ring,
    onAnswer() {
      // in the press itself: that lets the browser play its sound
      void call(ring.chat, ring.id)
      say(ring.id, 'answer')
      void navigate({ to: ring.path })
    },
    onDecline: () => say(ring.id, 'decline'),
  }
  const isLoud = !!ring?.isLoud && hushed !== ring.id
  return (
    <>
      {ring ? <Title from={ring.from} /> : null}
      <AnimatePresence>{act && !isLoud ? <Card key={act.ring.id} {...act} /> : null}</AnimatePresence>
      {act && isLoud ? <InYourFace {...act} onHush={() => hush(act.ring.id)} /> : null}
      <p role="status" className="sr-only">
        {ring ? `${ring.from} is calling. ${ring.topic}` : ''}
      </p>
    </>
  )
}

/** The one they made small and quiet: in every tab, because any of them may be the one that plays. */
function useHushed() {
  const [hushed, setHushed] = useState<string | null>(null)
  const tabs = useRef<BroadcastChannel>(null)
  useEffect(() => {
    const channel = (tabs.current = new BroadcastChannel('igor.ring'))
    channel.onmessage = (e: MessageEvent<string>) => setHushed(e.data)
    return () => channel.close()
  }, [])
  const hush = (id: string) => {
    setHushed(id)
    tabs.current?.postMessage(id)
  }
  return [hushed, hush] as const
}

const Title = ({ from }: { from: string }) => (useCallTitle(`${from} is calling`), null)

interface Act {
  ring: Ring
  onAnswer: () => void
  onDecline: () => void
}

const Card = ({ ring, onAnswer, onDecline }: Act) => (
  <motion.div
    role="group"
    aria-label={`${ring.from} is calling`}
    initial={{ opacity: 0, y: -12 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: -12 }}
    className="fixed top-[calc(env(safe-area-inset-top)+0.75rem)] right-3 z-60 flex w-[min(24rem,calc(100vw-1.5rem))] items-center gap-3 rounded-2xl border bg-popover p-3 text-popover-foreground shadow-pop"
  >
    <AgentAvatar name={ring.from} src={ring.avatar} colorOf={ring.folder} size={44} />
    <div className="min-w-0 flex-1">
      <p className="truncate text-[14px] font-semibold">{`${ring.from} is calling`}</p>
      <p className="line-clamp-2 text-[13px] text-muted-foreground">{ring.topic}</p>
    </div>
    <Button variant="destructive" size="icon" aria-label="Decline" onClick={onDecline}>
      <PhoneOff />
    </Button>
    <Button size="icon" aria-label="Answer" className="bg-success text-white hover:bg-success/88" onClick={onAnswer}>
      <Phone />
    </Button>
  </motion.div>
)

/** Escape makes it the small card, without the sound. Nothing in it has the focus: somebody who is typing shouldn't answer by accident. */
function InYourFace({ ring, onAnswer, onDecline, onHush }: Act & { onHush: () => void }) {
  const popup = useRef<HTMLDivElement>(null)
  useRingtone(ring.ringtone)
  // the computer's screen can fill all of it, and then nothing else is seen
  useEffect(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  }, [])
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onHush()} disablePointerDismissal>
      <Dialog.Portal>
        <Dialog.Popup
          ref={popup}
          initialFocus={popup}
          className="fixed inset-0 z-70 flex flex-col items-center justify-between overflow-hidden bg-[radial-gradient(120%_90%_at_50%_20%,#d98458,#a94f2a_55%,#5c2816)] px-6 pt-[max(12vh,4rem)] pb-[max(10vh,3rem)] text-white outline-none"
        >
          <div className="flex flex-col items-center text-center">
            <Logo className="size-8" />
            <div className="relative mt-16 mb-14">
              {[0, 1, 2].map((i) => (
                <span key={i} className="absolute inset-0 animate-ring-out rounded-full border-2 border-white/70" style={{ animationDelay: `${i}s` }} />
              ))}
              <AgentAvatar name={ring.from} src={ring.avatar} colorOf={ring.folder} size={132} className="relative rounded-full shadow-pop" />
            </div>
            <Dialog.Title className="text-3xl font-semibold tracking-tight">{ring.from}</Dialog.Title>
            <Dialog.Description className="mt-2 max-w-md text-[17px] text-balance text-white/85">{ring.topic}</Dialog.Description>
          </div>
          <div className="flex gap-20">
            <Big label="Decline" className="bg-[#c0362c]" onClick={onDecline}>
              <PhoneOff className="size-7" />
            </Big>
            <Big label="Answer" className="bg-[#2f8f57]" onClick={onAnswer}>
              <Phone className="size-7" />
            </Big>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const Big = ({ label, className, onClick, children }: { label: string; className: string; onClick: () => void; children: React.ReactNode }) => (
  <button type="button" onClick={onClick} className="group flex flex-col items-center gap-2.5 text-[14px] font-medium outline-none">
    <span
      className={`flex size-18 items-center justify-center rounded-full shadow-pop transition-transform group-hover:scale-105 group-focus-visible:ring-4 group-focus-visible:ring-white/80 group-active:scale-95 ${className}`}
    >
      {children}
    </span>
    {label}
  </button>
)

const PRESSES = ['pointerup', 'keydown'] as const
/** Safari plays only what was there in a press: one for all of them, from the first press on. */
const bell = new Audio()
bell.loop = true
const wake = () => {
  if (bell.paused) bell.load()
  for (const press of PRESSES) removeEventListener(press, wake, true)
}
for (const press of PRESSES) addEventListener(press, wake, true)

/** Over and over, in one of igor's tabs. A browser may not let a tab play before somebody pressed something in it: then another one tries. */
function useRingtone(ringtone: Ringtone) {
  useEffect(() => {
    const over = new AbortController()
    const ring = async () => {
      if (over.signal.aborted) return
      // whole first: Safari plays nothing that it can't ask for in parts
      const url = URL.createObjectURL(await (await fetch(apiUrl(ringtonePath(ringtone)), { signal: over.signal })).blob())
      over.signal.addEventListener('abort', () => {
        bell.pause()
        URL.revokeObjectURL(url)
      })
      if (over.signal.aborted) return
      bell.src = url
      await bell.play()
      await new Promise((done) => over.signal.addEventListener('abort', done))
    }
    const done = navigator.locks ? navigator.locks.request('igor.ring', { signal: over.signal }, ring) : ring()
    done.catch(() => {})
    return () => over.abort()
  }, [ringtone])
}

/** /a/juniper?answer=<ring>: somebody pressed Answer outside of the page, in the Mac's notification. Once. `onAnswer`: nothing else rings from then on. */
function useAnswerFromAddress(onAnswer: (id: string) => void) {
  const id = useRouterState({ select: (s) => (s.location.search as { answer?: unknown }).answer })
  const slug = useRouterState({ select: (s) => /^\/a\/([^/]+)/.exec(s.location.pathname)?.[1] })
  const chat = useAgents().data?.find((a) => a.slug === slug)?.mainThreadId
  const navigate = useNavigate()
  const done = useRef<unknown>(null)
  const say = useEffectEvent(onAnswer)
  useEffect(() => {
    if (id === undefined || !chat || done.current === id) return
    done.current = id
    void call(chat, String(id))
    say(String(id))
    void navigate({ to: '.', search: ((was: Record<string, unknown>) => ({ ...was, answer: undefined })) as never, replace: true })
  }, [id, chat, navigate])
}
