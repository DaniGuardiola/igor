import { useLocalSearchParams } from 'expo-router'
import { Background } from '@screens/panel/background'
import { Later } from '@screens/panel/later'
import { Todos } from '@screens/panel/todos'
import type { Agent } from '@shared/types'
import { go } from '@ui'
import { CalendarClock, CheckSquare, Layers } from '@ui/icons'
import { Screen } from '@ui/page'
import { Pages, Tabs, usePages } from '../../../src/pages'
import { useRouteAgent } from '../../../src/route-agent'

const TABS = [
  { id: 'background', label: 'Background', icon: Layers },
  { id: 'later', label: 'Later', icon: CalendarClock },
  { id: 'todos', label: 'Todos', icon: CheckSquare },
]

/** What an assistant does by itself */
export default function PanelPage() {
  const { tab } = useLocalSearchParams<{ tab?: string }>()
  return <Panel key={tab} tab={tab} />
}

function Panel({ tab }: { tab?: string }) {
  const { agent, trouble } = useRouteAgent()
  const pages = usePages(
    TABS.length,
    TABS.findIndex((t) => t.id === tab),
  )
  return <Screen title={<Tabs of={pages} label="Panel" tabs={TABS} />}>{agent ? <Pages of={pages}>{(i) => <Inside agent={agent} tab={TABS[i]!.id} />}</Pages> : trouble}</Screen>
}

const Inside = ({ agent, tab }: { agent: Agent; tab: string }) =>
  tab === 'background' ? (
    <Background agent={agent} />
  ) : tab === 'later' ? (
    <Later agent={agent} onOpen={(id) => go(`/a/${encodeURIComponent(agent.slug)}/plan/${encodeURIComponent(id)}`)} />
  ) : (
    <Todos agent={agent} />
  )
