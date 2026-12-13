// /new: an assistant, made in one form (screens/new-assistant.tsx). With the first one comes everything it needs, one step at a
// time (first-run.tsx).
import { Navigate, useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { RotateCcw } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import type { BrainId, BrainStatus } from '@shared/types'
import { ConnectProvider, stopSignIn } from '@web/components/setup/connect-provider'
import { PickProvider } from '@web/components/setup/pick-provider'
import { Next, StepFrame, StepTitle } from '@web/components/setup/step-frame'
import { Logo } from '@web/components/shell/logo'
import { BrainLogo } from '@web/components/status'
import type { IconType } from '@web/components/ui'
import { Button } from '@web/components/ui/button'
import { NewAssistantFields } from '@screens/new-assistant'
import { humanError } from '@client/api'
import { isConnected } from '@client/brains'
import { isDesktopApp } from '@web/lib/desktop'
import { useMakeAssistant, useNewAssistant } from '@client/new-assistant'
import { useAgents, useBrains, useProfile } from '@client/queries'
import { FirstRun } from './first-run'
import { Splash } from './index-redirect'

const LOGOS: Record<BrainId, IconType> = {
  claude: (look) => <BrainLogo id="claude" {...look} />,
  chatgpt: (look) => <BrainLogo id="chatgpt" {...look} />,
}

export function NewAssistantPage() {
  const brains = useBrains()
  const agents = useAgents()
  const profile = useProfile()
  const { step } = useSearch({ from: '/new' })
  const error = brains.error ?? agents.error ?? profile.error
  const ready = !!brains.data && !!agents.data && profile.data !== undefined
  const [shown, setShown] = useState(ready)
  const router = useRouter()
  useEffect(() => void router.preloadRoute({ to: '/a/$slug', params: { slug: '-' } }), [router])
  useEffect(() => {
    if (!ready || shown) return
    // like from the welcome, also when this is the first page: after the app's own welcome
    const show = () => (document.startViewTransition ? document.startViewTransition(() => flushSync(() => setShown(true))) : setShown(true))
    if (!isDesktopApp()) return void show()
    // its cover goes when the page has loaded
    let t: ReturnType<typeof setTimeout>
    const uncovered = () => (t = setTimeout(show, 250))
    if (document.readyState === 'complete') uncovered()
    else addEventListener('load', uncovered, { once: true })
    return () => {
      removeEventListener('load', uncovered)
      clearTimeout(t)
    }
  }, [ready, shown])
  // once there is an assistant this page is on its way out: it doesn't turn into the other one
  const [first, setFirst] = useState<boolean | null>(null)
  if (first === null && agents.data) setFirst(!agents.data.length)

  if (error && !ready)
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <Logo className="size-10" />
        <p className="max-w-sm text-muted-foreground">{humanError(error)}</p>
        <Button variant="outline" onClick={() => void Promise.all([brains.refetch(), agents.refetch(), profile.refetch()])}>
          <RotateCcw /> Try again
        </Button>
      </div>
    )
  if (!shown || !brains.data || !agents.data) return <Splash />
  // Back from the chat, into a first run that's over
  if (!first && step) return <Navigate to="/" replace />
  return first ? <FirstRun brains={brains.data} /> : <Another brains={brains.data} />
}

/** Connecting a provider comes first only when there is none. */
function Another({ brains }: { brains: BrainStatus[] }) {
  const navigate = useNavigate()
  const { open } = useSearch({ from: '/new' })
  const [assistant, setAssistant] = useNewAssistant()
  const make = useMakeAssistant()
  const connected = brains.filter(isConnected)
  const provider = brains.find((b) => b.id === open)
  const go = (to?: BrainId) => void navigate({ to: '/new', search: to ? { open: to } : {}, replace: !to, viewTransition: { types: [to ? 'forward' : 'back'] } })
  const back = () => {
    stopSignIn(provider!.id)
    go()
  }
  const name = assistant.name.trim()
  const brain = connected.find((b) => b.id === assistant.brain) ?? connected[0]
  const isMaking = make.isPending || make.isSuccess
  const meet = () => {
    if (!name || !brain || isMaking) return
    make.mutate({ ...assistant, brain: brain.id }, { onSuccess: ({ slug }) => void navigate({ to: '/a/$slug', params: { slug }, replace: true, viewTransition: true }) })
  }
  return (
    <StepFrame closable onBack={provider && back}>
      {provider ? (
        <ConnectProvider key={provider.id} brain={provider} onDone={() => go()} />
      ) : brain ? (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          <StepTitle>New assistant</StepTitle>
          <div className="mt-8">
            <NewAssistantFields value={{ ...assistant, brain: brain.id }} onChange={setAssistant} onSubmit={meet} brains={connected} logos={LOGOS} leaving={isMaking} />
          </div>
          <Next>
            <Button size="lg" className="max-w-full min-w-40" loading={isMaking} disabled={!name} onClick={meet}>
              <span className="truncate">{name ? `Meet ${name}` : 'Meet them'}</span>
            </Button>
          </Next>
        </motion.div>
      ) : (
        <PickProvider name="your assistants" brains={brains} onOpen={go} />
      )}
    </StepFrame>
  )
}
