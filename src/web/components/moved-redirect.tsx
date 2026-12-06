import { Navigate } from '@tanstack/react-router'
import type { useAgentBySlug } from '@web/lib/queries'

/** An old link (renamed since) or one to an assistant still being set up. */
export function MovedRedirect({ moved, suffix }: { moved: NonNullable<ReturnType<typeof useAgentBySlug>['moved']>; suffix?: 'settings' }) {
  if (moved.to === 'setup') return <Navigate to="/new/$agentId" params={{ agentId: moved.id }} replace />
  if (suffix === 'settings') return <Navigate to="/a/$slug/settings" params={{ slug: moved.slug }} replace />
  return <Navigate to="/a/$slug" params={{ slug: moved.slug }} replace />
}

