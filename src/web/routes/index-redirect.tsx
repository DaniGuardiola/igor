import { Navigate } from '@tanstack/react-router'
import { RefreshCw } from 'lucide-react'
import { useState, type CSSProperties } from 'react'
import { Button } from '@web/components/ui/button'
import { Logo } from '@web/components/shell/logo'
import { humanError } from '@web/lib/api'
import { useAgents, useSetup } from '@web/lib/queries'
import { readLocal } from '@web/lib/utils'

export const LAST_AGENT_KEY = 'igor.lastAgent'

/** "/" → the welcome on first run (or the assistant whose setup was begun), otherwise the one you used last. */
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
    return draft ? <Navigate to="/new/$agentId" params={{ agentId: draft.id }} replace /> : <Navigate to="/welcome" replace />
  }
  const last = readLocal(LAST_AGENT_KEY)
  const agent = finished.find((a) => a.slug === last) ?? finished[0]
  return <Navigate to="/a/$slug" params={{ slug: agent.slug }} replace />
}

let started: number | undefined
/** for how many milliseconds the mark has been drawing itself */
export const splashSince = () => performance.now() - (started ??= performance.now())

/** The mark draws itself while the page waits. One after another (a page, then its data) they go on as the same one. */
export function Splash() {
  const [drawn] = useState(splashSince)
  return (
    <div className="flex h-dvh items-center justify-center" style={{ '--drawn': `${drawn}ms` } as CSSProperties}>
      <Logo className="mark splash size-10" />
    </div>
  )
}
