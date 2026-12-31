// /a/<assistant>/settings: who they are and a row for everything else. /a/<assistant>/settings/<section>: one of those.
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import type { AgentDetail } from '@shared/api'
import { humanError } from '@client/api'
import { useAgentBySlug, useAgentDetail } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { Asks } from '@screens/agent-settings/asks'
import { Plugins } from '@screens/agent-settings/plugins'
import { Instructions } from '@screens/agent-settings/instructions'
import { AgentMatrix } from '@screens/agent-settings/matrix'
import { AgentOverview } from '@screens/agent-settings/overview'
import { Provider } from '@screens/agent-settings/provider'
import { RingtoneOf } from '@screens/agent-settings/ringtone'
import { Sees } from '@screens/agent-settings/sees'
import { Memory, type Looking } from '@screens/memory/list'
import { NewNote, Note } from '@screens/memory/note'
import { MovedRedirect } from '@web/components/moved-redirect'
import { useMatrixDialog, useProviderDialog } from '@web/components/settings/connect'
import { Column } from '@web/components/settings/frame'
import { PageHeader } from '@web/components/shell/app-shell'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Empty, LoadError, Skeleton } from '@web/components/ui/misc'
import { useTitle } from '@web/lib/title'

const SECTIONS: Record<string, { title: string; body: (detail: AgentDetail) => ReactNode }> = {
  instructions: { title: 'Instructions', body: (d) => <Instructions detail={d} /> },
  provider: { title: 'Provider', body: (d) => <ProviderPage detail={d} /> },
  asks: { title: 'Asks first', body: (d) => <Asks detail={d} /> },
  plugins: { title: 'Plugins', body: (d) => <Plugins detail={d} /> },
  matrix: { title: 'Matrix', body: (d) => <MatrixPage detail={d} /> },
  ringtone: { title: 'Ringtone', body: (d) => <RingtoneOf detail={d} /> },
  memory: { title: 'Memory', body: (d) => <MemoryPage detail={d} /> },
  sees: { title: 'What they see', body: (d) => <Sees detail={d} /> },
}

export function AgentSettingsPage() {
  const { slug = '', section = '' } = useParams({ strict: false })
  const { note } = useSearch({ strict: false })
  const navigate = useNavigate()
  const { agent, moved, isLoading } = useAgentBySlug(slug)
  const detail = useAgentDetail(agent?.id)
  const at = SECTIONS[section]
  const title = note ? 'Note' : at?.title
  useTitle(agent && (title ? `${title} · ${agent.name}` : `${agent.name}’s settings`))
  if (moved) return <MovedRedirect slug={moved} />
  const home = `/a/${encodeURIComponent(slug)}`
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader back={note ? `${home}/settings/memory` : at ? `${home}/settings` : home}>
        {agent && at ? <AgentAvatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={24} /> : null}
        <h1 className="truncate text-[15px] font-semibold tracking-tight">{title ?? (agent ? `${agent.name}’s settings` : 'Settings')}</h1>
      </PageHeader>
      <Column of={note ?? section}>
        {detail.data ? (
          at ? (
            at.body(detail.data)
          ) : (
            <AgentOverview key={detail.data.agent.id} detail={detail.data} onGone={() => void navigate({ to: '/', replace: true, ignoreBlocker: true })} />
          )
        ) : detail.error ? (
          <LoadError text={humanError(detail.error)} onRetry={() => void detail.refetch()} loading={detail.isFetching} className="pt-24" />
        ) : isLoading || agent ? (
          <div className="space-y-4 pt-4">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-80 rounded-2xl" />
          </div>
        ) : (
          <Empty title="No assistant by that name" className="pt-24" />
        )}
      </Column>
    </div>
  )
}

function ProviderPage({ detail }: { detail: AgentDetail }) {
  const [dialog, open] = useProviderDialog()
  return (
    <>
      <Provider detail={detail} onConnect={(b, onConnected) => open(b, { onConnected })} />
      {dialog}
    </>
  )
}

function MatrixPage({ detail }: { detail: AgentDetail }) {
  const save = useSaveAgent(detail.agent.id)
  const [dialog, open] = useMatrixDialog(detail.agent.name, (a) => save.mutate({ matrixBotId: a.id }))
  return (
    <>
      <AgentMatrix detail={detail} onConnect={open} />
      {dialog}
    </>
  )
}

/** ?note=new: the page of one that isn't there yet */
const NEW = 'new'

function MemoryPage({ detail: { agent } }: { detail: AgentDetail }) {
  const { note } = useSearch({ strict: false })
  const navigate = useNavigate()
  const [looking, setLooking] = useState<Looking>({ query: '', whose: 'all' })
  const open = (path?: string, replace = false) =>
    navigate({ to: '/a/$slug/settings/$section', params: { slug: agent.slug, section: 'memory' }, search: path ? { note: path } : {}, replace, ignoreBlocker: true })
  if (note === NEW) return <NewNote agentId={agent.id} onMade={(path) => void open(path, true)} />
  return note ? <Note key={note} path={note} onGone={() => void open(undefined, true)} /> : <Memory agent={agent} looking={looking} onLook={setLooking} onNew={() => void open(NEW)} />
}
