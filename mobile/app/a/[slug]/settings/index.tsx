import { router } from 'expo-router'
import { useAgentDetail } from '@client/queries'
import { AgentOverview } from '@screens/agent-settings/overview'
import { Page } from '@ui'
import { useRouteAgent } from '../../../../src/route-agent'
import { Detail } from '../../../../src/agent-detail'

/** Who an assistant is, and a row for everything else */
export default function AgentSettings() {
  const { agent, trouble } = useRouteAgent()
  const detail = useAgentDetail(agent?.id)
  return (
    <Page title={agent ? `${agent.name}’s settings` : 'Settings'}>
      {trouble ?? <Detail of={detail}>{(d) => <AgentOverview key={d.agent.id} detail={d} onGone={() => router.dismissTo('/')} />}</Detail>}
    </Page>
  )
}
