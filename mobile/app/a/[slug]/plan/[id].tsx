import { useLocalSearchParams } from 'expo-router'
import { useSchedules, useWatches } from '@client/queries'
import { PlanView, usePlan } from '@screens/panel/later'
import type { Agent } from '@shared/types'
import { back, Empty, Page } from '@ui'
import { useRouteAgent } from '../../../../src/route-agent'

/** One schedule or watch */
export default function PlanPage() {
  const { agent } = useRouteAgent()
  return agent ? <Plan agent={agent} /> : <Page>{null}</Page>
}

function Plan({ agent }: { agent: Agent }) {
  const { id } = useLocalSearchParams<{ id: string }>()
  const plan = usePlan(agent.id, id)
  const schedules = useSchedules(agent.id).data
  const watches = useWatches(agent.id).data
  return <Page title={plan?.title}>{plan ? <PlanView agent={agent} plan={plan} onGone={back} /> : schedules && watches ? <Empty title="It isn’t planned any more" /> : null}</Page>
}
