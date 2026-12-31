import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { useAgentDetail } from '@client/queries'
import { Asks } from '@screens/agent-settings/asks'
import { Instructions } from '@screens/agent-settings/instructions'
import { AgentMatrix } from '@screens/agent-settings/matrix'
import { Plugins } from '@screens/agent-settings/plugins'
import { Provider } from '@screens/agent-settings/provider'
import { RingtoneOf } from '@screens/agent-settings/ringtone'
import { Sees } from '@screens/agent-settings/sees'
import { Memory, type Looking } from '@screens/memory/list'
import { NewNote, Note } from '@screens/memory/note'
import type { AgentDetail } from '@shared/api'
import { Avatar, back, go, Page } from '@ui'
import { Detail } from '../../../../src/agent-detail'
import { useRouteAgent } from '../../../../src/route-agent'

const SECTIONS: Record<string, { title: string; body: (detail: AgentDetail) => ReactNode }> = {
  instructions: { title: 'Instructions', body: (d) => <Instructions detail={d} /> },
  provider: { title: 'Provider', body: (d) => <Provider detail={d} onConnect={(b) => go(`/settings/connect/${b.id}?for=${d.agent.id}`)} /> },
  asks: { title: 'Asks first', body: (d) => <Asks detail={d} /> },
  plugins: { title: 'Plugins', body: (d) => <Plugins detail={d} /> },
  matrix: { title: 'Matrix', body: (d) => <AgentMatrix detail={d} onConnect={(again) => go(`/settings/connect/matrix?for=${d.agent.id}${again ? `&again=${encodeURIComponent(again)}` : ''}`)} /> },
  ringtone: { title: 'Ringtone', body: (d) => <RingtoneOf detail={d} /> },
  memory: { title: 'Memory', body: (d) => <MemoryPage detail={d} /> },
  sees: { title: 'What they see', body: (d) => <Sees detail={d} /> },
}

export default function AgentSection() {
  const { slug, section, note } = useLocalSearchParams<{ slug: string; section: string; note?: string }>()
  const { agent, trouble } = useRouteAgent()
  const detail = useAgentDetail(agent?.id)
  const at = Object.hasOwn(SECTIONS, section) ? SECTIONS[section] : undefined
  if (!at) return <Redirect href={{ pathname: '/a/[slug]/settings', params: { slug } }} />
  return (
    <Page title={note === NEW ? 'New note' : note ? 'Note' : at.title} icon={agent ? <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={28} /> : null}>
      {note === NEW && agent ? (
        <NewNote agentId={agent.id} onMade={(path) => router.setParams({ note: path })} />
      ) : note ? (
        <Note key={note} path={note} onGone={back} />
      ) : (
        (trouble ?? <Detail of={detail}>{(d) => at.body(d)}</Detail>)
      )}
    </Page>
  )
}

/** ?note=new: the page of one that isn't there yet */
const NEW = 'new'

function MemoryPage({ detail: { agent } }: { detail: AgentDetail }) {
  const [looking, setLooking] = useState<Looking>({ query: '', whose: 'all' })
  return <Memory agent={agent} looking={looking} onLook={setLooking} onNew={() => go(`/a/${encodeURIComponent(agent.slug)}/settings/memory?note=${NEW}`)} />
}
