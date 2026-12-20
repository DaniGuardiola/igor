// A list of things to connect, each through what or as whom. What connecting one takes is on its own screen (connect-screen.tsx).
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { humanError } from '@client/api'
import { isYours, lineOf, steady, usePlugins } from '@client/plugins'
import { useConnectors } from '@client/queries'
import { IconTile } from '@screens/connect/parts'
import type { ConnectorInfo } from '@shared/types'
import { Button } from '@web/components/ui/button'
import { LoadError, Skeleton } from '@web/components/ui/misc'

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
  ref?: Ref<HTMLLIElement>
}

/** The whole row opens it: its button says what for. */
export function ConnectRow({ icon, name, line, ready, action, onOpen, ref }: RowProps) {
  return (
    <li ref={ref} className="relative flex min-h-16 items-center gap-3.5 py-2.5 pr-3 pl-4 transition-colors has-[button:hover]:bg-accent/50">
      <IconTile small name={icon} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">{name}</span>
        {line ? <span className="line-clamp-2 text-[13px] leading-snug break-words text-muted-foreground">{line}</span> : null}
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
const linkLine = (c: ConnectorInfo) => (isYours(c) ? lineOf(c) : undefined)

/** what there is to press: to connect it, or to put one right that doesn't work (or soon won't) */
const fixLabel = (c: ConnectorInfo) => (isYours(c) ? c.link?.fix?.label : 'Connect')

/** that many are seen at first, or one more when that's all */
const FIRST = 6

/** The list as it was when one of its apps was opened: it comes back like that, with that one in view. */
export interface AppsPlace {
  order: string[]
  all: boolean
  opened: string | null
}

/** What's connected and igor's own plugins, for the first run. Other people's wait on the Plugins page. */
export function AppsToConnect({ place, onOpen }: { place: AppsPlace; onOpen: (id: string) => void }) {
  const connectors = useConnectors()
  const plugins = usePlugins()
  const [all, setAll] = useState(place.all)
  const opened = useRef<HTMLLIElement>(null)
  useLayoutEffect(() => void opened.current?.scrollIntoView({ block: 'center' }), [])
  if (!connectors.data || !plugins.data) {
    const q = connectors.data ? plugins : connectors
    return q.error ? <LoadError text={humanError(q.error)} onRetry={() => void q.refetch()} loading={q.isFetching} /> : <Skeleton className="h-100 rounded-3xl" />
  }
  const had = connectors.data.filter((c) => c.link)
  const rest = plugins.data.filter((p) => !p.by && !had.some((c) => c.id === p.id))
  const ids = steady(
    place.order,
    [...had, ...rest].map((p) => p.id),
  )
  const isLong = !all && ids.length > FIRST + 1
  const shown = isLong ? ids.slice(0, Math.max(FIRST, ids.findLastIndex((id) => had.some((c) => c.id === id)) + 1)) : ids
  const open = (id: string) => {
    Object.assign(place, { order: ids, all, opened: id })
    onOpen(id)
  }
  return (
    <ConnectList>
      {shown.map((id) => {
        const c = had.find((c) => c.id === id)
        const p = c ?? rest.find((p) => p.id === id)!
        return (
          <ConnectRow
            key={id}
            ref={id === place.opened ? opened : undefined}
            icon={p.icon}
            name={p.name}
            line={c ? linkLine(c) : p.description}
            ready={c?.state === 'ready'}
            action={c ? fixLabel(c) : 'Connect'}
            onOpen={() => open(id)}
          />
        )
      })}
      {shown.length < ids.length ? (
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
