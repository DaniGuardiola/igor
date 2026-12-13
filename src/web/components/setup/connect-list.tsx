// A list of things to connect, each through what or as whom. What connecting one takes is on its own screen (connect-screen.tsx).
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { humanError } from '@client/api'
import { isYours, lineOf, usePlugins } from '@client/plugins'
import { useConnectors } from '@client/queries'
import { IconTile } from '@screens/connect/parts'
import type { ConnectorInfo } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { Skeleton } from '@web/components/ui/misc'

export const ConnectList = ({ children }: { children: ReactNode }) => <ul className="divide-y overflow-hidden rounded-3xl border bg-card shadow-soft">{children}</ul>

interface RowProps {
  icon: string | null
  name: string
  line?: ReactNode
  /** connected, and working */
  ready: boolean
  /** what's there to press when it isn't */
  action?: string
  onOpen?: () => void
}

/** The whole row opens it: its button says what for. */
export function ConnectRow({ icon, name, line, ready, action, onOpen }: RowProps) {
  return (
    <li className="relative flex min-h-16 items-center gap-3.5 py-2.5 pr-3 pl-4 transition-colors has-[button:hover]:bg-accent/50">
      <IconTile small name={icon} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">{name}</span>
        {line ? <span className="block truncate text-[13px] text-muted-foreground">{line}</span> : null}
      </span>
      {ready ? <Check className="size-[18px] shrink-0 text-success" strokeWidth={2.5} aria-label="Connected" /> : null}
      {!onOpen ? (
        <span className="w-1" />
      ) : action ? (
        <Button variant="outline" size="sm" aria-label={`${action} ${name}`} className="static after:absolute after:inset-0" onClick={onOpen}>
          {action}
        </Button>
      ) : (
        <button
          type="button"
          aria-label={name}
          onClick={onOpen}
          className="rounded-full p-1 text-subtle-foreground outline-none after:absolute after:inset-0 focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </li>
  )
}

/** as whom, or what's wrong */
export const linkLine = (c: ConnectorInfo) => (isYours(c) ? lineOf(c) : undefined)

/** what there is to press: to connect it, or to put one right that doesn't work (or soon won't) */
export const fixLabel = (c: ConnectorInfo) => (isYours(c) ? c.link?.fix?.label : 'Connect')

/** that many are seen at first, or one more when that's all */
const FIRST = 6

/** What's connected and igor's own plugins, for the first run. Other people's wait on the Plugins page. */
export function AppsToConnect({ onOpen }: { onOpen: (id: string) => void }) {
  const connectors = useConnectors()
  const plugins = usePlugins()
  const [all, setAll] = useState(false)
  const error = connectors.error ?? plugins.error
  if (!connectors.data || !plugins.data) return error ? <p className="text-center text-[14.5px] text-muted-foreground">{humanError(error)}</p> : <Skeleton className="h-100 rounded-3xl" />
  const had = connectors.data.filter((c) => c.link)
  const rest = plugins.data.filter((p) => !p.by && !had.some((c) => c.id === p.id))
  const shown = all || had.length + rest.length <= FIRST + 1 ? rest : rest.slice(0, Math.max(0, FIRST - had.length))
  return (
    <ConnectList>
      {had.map((c) => (
        <ConnectRow key={c.id} icon={c.icon} name={c.name} line={linkLine(c)} ready={c.state === 'ready'} action={fixLabel(c)} onOpen={() => onOpen(c.id)} />
      ))}
      {shown.map((p) => (
        <ConnectRow key={p.id} icon={p.icon} name={p.name} ready={false} action="Connect" onOpen={() => onOpen(p.id)} />
      ))}
      {shown.length < rest.length ? (
        <li>
          <button
            type="button"
            onClick={() => setAll(true)}
            className="flex h-12 w-full items-center justify-center gap-1.5 text-[14px] text-muted-foreground transition-colors outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset"
          >
            More <ChevronDown className="size-4" />
          </button>
        </li>
      ) : null}
    </ConnectList>
  )
}
