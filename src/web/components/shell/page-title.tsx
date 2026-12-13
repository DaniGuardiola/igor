import { useRouterState } from '@tanstack/react-router'
import { useAgents, useConnectors } from '@client/queries'
import { useAgentSlug, useAttention } from '@web/lib/attention'
import { COMPUTER, useSettingsSections } from '@web/lib/places'
import { readLocal } from '@web/lib/storage'
import { useAddressTitle } from '@web/lib/title'

/** Says in the browser's tab where you are and how many want something. */
export function PageTitle() {
  const { pathname, search } = useRouterState({ select: (s) => s.location })
  const slug = useAgentSlug()
  const agent = useAgents().data?.find((a) => a.slug === slug)
  const [, page, at] = pathname.split('/')
  const section = useSettingsSections().find((s) => page === 'settings' && s.id === at)
  const connector = useConnectors().data?.find((c) => page === 'connectors' && c.id === at)

  const title = () => {
    if (agent) return pathname.startsWith(`/a/${slug}/settings`) ? `Settings · ${agent.name}` : agent.name
    if (page === 'new') return 'New assistant'
    if (page === 'restore') return 'Restore a backup'
    if (page === 'connectors') return connector ? `${connector.name} · Connectors` : 'Connectors'
    if (page === 'computer') {
      const tab = search.tab ?? readLocal('igor.computer.tab') ?? 'screen'
      return `${COMPUTER.find((t) => t.id === tab)?.name ?? 'Screen'} · Computer`
    }
    if (page === 'settings') return section ? `${section.name} · Settings` : 'Settings'
    if (page === 'takeover') return 'Take over'
  }
  useAddressTitle(title())
  useAttention()
  return null
}
