import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { AlertTriangle, ChevronRight, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ConnectorInfo } from '@shared/types'
import { AddConnectorDialog } from '@web/components/connector-editor'
import { ConnectorIcon } from '@web/components/icons'
import { PageHeader } from '@web/components/shell/app-shell'
import { connectorTone } from '@web/components/status'
import { Button } from '@web/components/ui/button'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { Switch } from '@web/components/ui/switch'
import { api, humanError } from '@web/lib/api'
import { storeConnector, useConnectorToggle, useConnectors } from '@web/lib/queries'
import { cn } from '@web/lib/utils'

export function ConnectorsPage() {
  const connectors = useConnectors()
  const ready = connectors.data?.filter((c) => c.state === 'ready').length ?? 0
  const on = connectors.data?.filter((c) => c.state !== 'disabled').length ?? 0
  const [adding, setAdding] = useState(false)
  // /connectors?add=1 (from an assistant's card) opens the dialog once
  const { add } = useSearch({ from: '/shell/connectors' })
  const navigate = useNavigate()
  useEffect(() => {
    if (!add) return
    setAdding(true)
    void navigate({ to: '/connectors', search: {}, replace: true })
  }, [add, navigate])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus /> Add connector
          </Button>
        }
      >
        <h1 className="text-[15px] font-semibold tracking-tight">Connectors</h1>
      </PageHeader>
      <AddConnectorDialog open={adding} onOpenChange={setAdding} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto w-full max-w-[880px] px-4 pt-2 pb-16 sm:px-6">
          <div className="mb-6 pt-2 sm:pt-6">
            <h2 className="text-[24px] font-semibold tracking-[-0.02em]">What your assistants can reach</h2>
            <p className="mt-1 text-[15px] text-muted-foreground">
              {!connectors.data
                ? 'Mail, calendar, chats, passwords and more.'
                : on === 0
                  ? 'Nothing yet: turn on what they should be able to use. You choose which assistants get it.'
                  : `${on} on, ${ready} of them ready. Turning one off takes it away from every assistant.`}
            </p>
          </div>
          {connectors.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-40 rounded-2xl" />
              ))}
            </div>
          ) : connectors.error ? (
            <Empty title="Couldn't load connectors">{humanError(connectors.error)}</Empty>
          ) : connectors.data?.length === 0 ? (
            <Empty title="No connectors yet" />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {connectors.data?.map((c) => (
                <ConnectorCard key={c.id} connector={c} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ConnectorCard({ connector: c }: { connector: ConnectorInfo }) {
  const qc = useQueryClient()
  const toggle = useConnectorToggle()
  const [checking, setChecking] = useState(false)
  const st = connectorTone(c)
  const enabled = c.state !== 'disabled'
  const check = async () => {
    setChecking(true)
    try {
      const info = await api.checkConnector(c.id)
      storeConnector(qc, info)
      if (info.state === 'ready') toast.success(`${info.name} is working.`)
      else toast(info.stateDetail ?? `${info.name} still isn't ready.`)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setChecking(false)
    }
  }
  return (
    <article
      className={cn(
        'group relative flex flex-col rounded-2xl border bg-card p-4 shadow-soft transition-[opacity,border-color] has-[a:hover]:border-border-strong has-[a:focus-visible]:ring-[3px] has-[a:focus-visible]:ring-ring sm:p-5',
        !enabled && !c.found && 'opacity-75',
      )}
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground/80">
          <ConnectorIcon name={c.icon} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold">
            {/* the whole card opens the connector; the switch and button sit above this link */}
            <Link to="/connectors/$id" params={{ id: c.id }} className="outline-none after:absolute after:inset-0 after:rounded-2xl">
              {c.name}
            </Link>
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <Pill tone={st.tone} dot pulse={c.state === 'starting'}>
              {st.label}
            </Pill>
            {c.custom ? <Pill className="h-5 px-2 text-[11px]">Added by you</Pill> : null}
            {c.toolCount > 0 && enabled ? <span className="text-[12px] text-subtle-foreground">{c.toolCount} tools</span> : null}
          </div>
        </div>
        <Switch
          className="relative z-10"
          checked={enabled}
          disabled={toggle.isPending}
          onCheckedChange={(v) => toggle.mutate({ id: c.id, enabled: v })}
          aria-label={enabled ? `Turn off ${c.name}` : `Turn on ${c.name}`}
        />
      </div>
      <p className="mt-3 text-[13.5px] leading-snug text-muted-foreground">{c.description}</p>
      {c.state !== 'ready' && c.state !== 'disabled' && c.stateDetail ? (
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-[13px] leading-snug text-warning-foreground">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{c.stateDetail}</span>
        </div>
      ) : null}
      {c.capabilities.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {c.capabilities.map((cap) => (
            <li key={cap} className="rounded-full bg-muted px-2.5 py-0.5 text-[12px] text-muted-foreground">
              {cap}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-auto flex items-center justify-between gap-2 pt-3">
        <span className="flex items-center gap-0.5 text-[12.5px] font-medium text-muted-foreground transition-colors group-has-[a:hover]:text-foreground">
          {c.configurable ? 'Settings and tools' : 'Tools and access'}
          <ChevronRight className="size-3.5" />
        </span>
        <Button variant="quiet" size="xs" className="relative z-10" onClick={check} loading={checking} disabled={!enabled}>
          {checking ? null : <RefreshCw />} Check again
        </Button>
      </div>
    </article>
  )
}
