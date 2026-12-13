import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { humanError } from '@client/api'
import { useAgentBySlug, useAgents } from '@client/queries'
import { back, LoadError } from '@ui'

/** The assistant in the address. An old name of theirs becomes the one they have now; with nobody by it there's nothing to see here. */
export function useRouteAgent() {
  const { slug } = useLocalSearchParams<{ slug: string }>()
  const agents = useAgents()
  const { agent, moved } = useAgentBySlug(slug)
  const isNobody = !!agents.data && !agent && !moved && !agents.isFetching
  useEffect(() => {
    if (moved) router.setParams({ slug: moved })
    else if (isNobody) back()
  }, [moved, isNobody])
  return { agent, trouble: agents.error && !agents.data ? <LoadError text={humanError(agents.error)} onRetry={() => void agents.refetch()} loading={agents.isFetching} /> : null }
}
