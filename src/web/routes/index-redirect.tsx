import { Navigate } from '@tanstack/react-router'
import { RefreshCw } from 'lucide-react'
import { Button } from '@web/components/ui/button'
import { Logo } from '@web/components/shell/logo'
import { humanError } from '@web/lib/api'
import { useAgents, useSetup } from '@web/lib/queries'
import { readLocal } from '@web/lib/utils'

export const LAST_AGENT_KEY = 'igor.lastAgent'

/** "/" → making the first assistant on first run (resuming its setup), otherwise the one you used last. */
export function IndexRedirect() {
  const setup = useSetup()
  const agents = useAgents()
  const error = setup.error ?? agents.error
  if (error) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <Logo className="size-10" />
        <p className="max-w-sm text-[15px] text-muted-foreground">{humanError(error)}</p>
        <Button variant="outline" onClick={() => void Promise.all([setup.refetch(), agents.refetch()])}>
          <RefreshCw /> Try again
        </Button>
      </div>
    )
  }
  if (!setup.data || !agents.data) return <Splash />
  const finished = agents.data.filter((a) => !a.setup)
  if (!setup.data.hasAgents || finished.length === 0) {
    const draft = agents.data.find((a) => a.setup)
    return draft ? <Navigate to="/new/$agentId" params={{ agentId: draft.id }} replace /> : <Navigate to="/new" replace />
  }
  const last = readLocal(LAST_AGENT_KEY)
  const agent = finished.find((a) => a.slug === last) ?? finished[0]
  return <Navigate to="/a/$slug" params={{ slug: agent.slug }} replace />
}

export function Splash() {
  return (
    <div className="flex h-dvh items-center justify-center">
      <Logo className="size-10 animate-pulse" />
    </div>
  )
}
