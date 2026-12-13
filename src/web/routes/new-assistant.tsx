// /new: an assistant, made in one form (components/setup/new-assistant-form.tsx). The first one comes with everything it needs
// before that, one step at a time (first-run.tsx).
import { Navigate, useNavigate, useSearch } from '@tanstack/react-router'
import { RotateCcw } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import type { BrainId, BrainStatus } from '@shared/types'
import { ConnectProvider, stopSignIn } from '@web/components/setup/connect-provider'
import { isConnected } from '@client/brains'
import { BLANK, NewAssistantForm } from '@web/components/setup/new-assistant-form'
import { PickProvider } from '@web/components/setup/pick-provider'
import { StepFrame } from '@web/components/setup/step-frame'
import { Logo } from '@web/components/shell/logo'
import { Button } from '@web/components/ui/button'
import { humanError } from '@client/api'
import { isDesktopApp } from '@web/lib/desktop'
import { useAgents, useBrains } from '@client/queries'
import { FirstRun } from './first-run'
import { Splash } from './index-redirect'

export function NewAssistantPage() {
  const brains = useBrains()
  const agents = useAgents()
  const { step } = useSearch({ from: '/new' })
  const error = brains.error ?? agents.error
  const ready = !!brains.data && !!agents.data
  const [shown, setShown] = useState(ready)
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
        <Button variant="outline" onClick={() => void Promise.all([brains.refetch(), agents.refetch()])}>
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
  const [assistant, setAssistant] = useState(BLANK)
  const connected = brains.filter(isConnected)
  const provider = brains.find((b) => b.id === open)
  const go = (to?: BrainId) => void navigate({ to: '/new', search: to ? { open: to } : {}, replace: !to, viewTransition: true })
  const back = () => {
    stopSignIn(provider!.id)
    go()
  }
  return (
    <StepFrame closable onBack={provider && back}>
      {provider ? (
        <ConnectProvider key={provider.id} brain={provider} onDone={() => go()} />
      ) : connected.length ? (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          <NewAssistantForm brains={connected} value={assistant} onChange={setAssistant} />
        </motion.div>
      ) : (
        <PickProvider title="Connect a provider" brains={brains} onPick={(b) => go(b.id)} />
      )}
    </StepFrame>
  )
}
