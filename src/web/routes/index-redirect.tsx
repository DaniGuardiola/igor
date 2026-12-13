import { Navigate } from '@tanstack/react-router'
import { useState, type CSSProperties } from 'react'
import { Logo } from '@web/components/shell/logo'
import { LoadError } from '@web/components/ui/misc'
import { humanError } from '@client/api'
import { useAgents, useSetup } from '@client/queries'
import { readLocal } from '@web/lib/storage'

export const LAST_AGENT_KEY = 'igor.lastAgent'

/** "/" → the welcome on first run, otherwise the assistant you used last. */
export function IndexRedirect() {
  const setup = useSetup()
  const agents = useAgents()
  if (!setup.data || !agents.data) {
    const error = setup.error ?? agents.error
    if (!error) return <Splash />
    return (
      <div className="flex h-dvh flex-col items-center justify-center">
        <Logo className="size-10" />
        <LoadError text={humanError(error)} onRetry={() => void Promise.all([setup.refetch(), agents.refetch()])} loading={setup.isFetching || agents.isFetching} className="py-4" />
      </div>
    )
  }
  if (!agents.data.length) return <Navigate to="/welcome" replace />
  const last = readLocal(LAST_AGENT_KEY)
  const agent = agents.data.find((a) => a.slug === last) ?? agents.data[0]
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
