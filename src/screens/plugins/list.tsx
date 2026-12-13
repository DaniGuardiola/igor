// What the owner's assistants can use: what's connected on top, then what can be, and one of their own.
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import { humanError } from '@client/api'
import { cn } from '@client/format'
import { found, isBroken, isYours, lineOf, needsYou, steady, todoOf, useCheck, usePlugins, useWho } from '@client/plugins'
import { useConnectors } from '@client/queries'
import { IconTile } from '@screens/connect/parts'
import type { Agent, ConnectorInfo, PluginInfo } from '@shared/types'
import { Avatar, Button, Empty, Glide, Icon, Input, Link, LoadError, Press, Skeleton, Text, View } from '@ui'
import { ChevronRight, Plus } from '@ui/icons'

/** What was looked for and in which order things were: kept by whoever shows the list, for when the owner comes back to it. */
export interface Place {
  query: string
  yours: string[]
  rest: string[]
}

interface ListProps {
  place: Place
  onConnect: (app: ConnectorInfo | PluginInfo) => void
  /** one of their own */
  onOwn: () => void
}

const byName = (a: ConnectorInfo, b: ConnectorInfo) => a.name.localeCompare(b.name)
const BOX = 'overflow-hidden rounded-2xl border bg-card shadow-soft'

export function PluginList({ place, onConnect, onOwn }: ListProps) {
  const connectors = useConnectors()
  const plugins = usePlugins()
  const agents = useWho() ?? []
  const [query, setQuery] = useState(place.query)
  const searched = useDeferredValue(query)
  const [{ yours, rest }, setOrder] = useState(place)

  const all = useMemo(() => {
    const out = new Map<string, ConnectorInfo | PluginInfo>()
    for (const p of plugins.data ?? []) out.set(p.id, p)
    for (const c of connectors.data ?? []) out.set(c.id, c)
    return out
  }, [connectors.data, plugins.data])

  // those that need the owner first, as it is now; what's shown already stays where it is, also what's just been connected
  const order = useMemo(() => {
    const had = [...(connectors.data ?? [])].sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)) || byName(a, b))
    const now = had.filter((c) => isYours(c) && !rest.includes(c.id)).map((c) => c.id)
    const others = [...all.keys()].filter((id) => !now.includes(id))
    return { yours: steady(yours, now), rest: steady(rest, others) }
  }, [connectors.data, all, yours, rest])
  const isSame = order.yours.join() === yours.join() && order.rest.join() === rest.join()
  if (!isSame && connectors.data && plugins.data) setOrder({ query, ...order })
  useEffect(() => void Object.assign(place, order, { query }))

  if (!connectors.data || !plugins.data) {
    const q = connectors.data ? plugins : connectors
    return q.error ? <LoadError text={humanError(q.error)} onRetry={() => void q.refetch()} loading={q.isFetching} /> : <Loading />
  }
  const shown = (ids: string[]) => ids.flatMap((id) => all.get(id) ?? []).filter((p) => found(searched, p))
  const mine = shown(order.yours)
  const others = shown(order.rest)
  const row = (p: ConnectorInfo | PluginInfo) => ('state' in p && isYours(p) ? <Mine key={p.id} c={p} agents={agents} onConnect={onConnect} /> : <Other key={p.id} p={p} onConnect={onConnect} />)
  return (
    <View className="gap-4">
      <Input label="Search plugins" placeholder="Search" kind="name" value={query} onChange={setQuery} />
      {mine.length ? (
        <View role="list" label="Connected" className={BOX}>
          {mine.map(row)}
        </View>
      ) : null}
      {others.length ? (
        <View role="list" label="More" className={BOX}>
          {others.map(row)}
        </View>
      ) : null}
      {!mine.length && !others.length ? <Empty title={`Nothing for “${searched.trim()}”`} /> : null}
      <View className={BOX}>
        <Press onPress={onOwn} className="min-h-16 flex-row items-center gap-3.5 px-4 hover:bg-accent/50">
          <View className="size-10 items-center justify-center rounded-xl bg-muted">
            <Icon of={Plus} className="size-5 text-muted-foreground" />
          </View>
          <Text className="flex-1 text-[15px] font-medium">Your own</Text>
          <Icon of={ChevronRight} className="size-4 text-subtle-foreground" />
        </Press>
      </View>
    </View>
  )
}

const Loading = () => (
  <View className="gap-4">
    <Skeleton className="h-11 rounded-xl" />
    <Skeleton className="h-80 rounded-2xl" />
  </View>
)

/** Its logo, its name and a line about it, which lead to its page; at the end a button, when there's something to do. */
function Row({ id, icon, name, line, isWrong, end, children }: { id: string; icon: string | null; name: string; line: string; isWrong?: boolean; end?: ReactNode; children?: ReactNode }) {
  return (
    <View role="listitem" className="-mt-px min-h-16 flex-row items-center border-t pr-3 transition-colors hover:bg-accent/50">
      <Link href={`/plugins/${id}`} className="min-w-0 flex-1 flex-row items-center gap-3.5 self-stretch rounded-xl py-2.5 pr-3 pl-4">
        <Glide id={id}>
          <IconTile small name={icon} />
        </Glide>
        <View className="min-w-0 flex-1">
          <Text className="truncate text-[15px] font-medium">{name}</Text>
          <Text className={cn('line-clamp-2 text-[13px] sm:line-clamp-1', isWrong ? 'text-warning-foreground' : 'text-muted-foreground')}>{line}</Text>
        </View>
        {end}
      </Link>
      {children}
    </View>
  )
}

function Mine({ c, agents, onConnect }: { c: ConnectorInfo; agents: Agent[]; onConnect: ListProps['onConnect'] }) {
  const { check, checking } = useCheck(c)
  const todo = todoOf(c)
  return (
    <Row
      id={c.id}
      icon={c.icon}
      name={c.name}
      line={lineOf(c)}
      isWrong={isBroken(c)}
      end={todo?.kind === 'see' ? <Text className="text-[13px] font-medium text-brand-text">{todo.label}</Text> : <Faces agents={agents.filter((a) => a.connectors.includes(c.id))} />}
    >
      {todo && todo.kind !== 'see' ? (
        <Button variant="outline" size="sm" label={`${todo.label}: ${c.name}`} loading={checking} onPress={() => (todo.kind === 'connect' ? onConnect(c) : void check(todo.kind === 'open'))}>
          {todo.label}
        </Button>
      ) : null}
    </Row>
  )
}

/** Somebody else's has to be looked at first: its page is where it's connected. */
const Other = ({ p, onConnect }: { p: ConnectorInfo | PluginInfo; onConnect: ListProps['onConnect'] }) => (
  <Row
    id={p.id}
    icon={p.icon}
    name={p.name}
    line={p.by ? `${p.description} · by ${p.by}` : p.description}
    end={p.by ? <Icon of={ChevronRight} className="size-4 text-subtle-foreground" /> : undefined}
  >
    {p.by ? null : (
      <Button variant="outline" size="sm" label={`Connect ${p.name}`} onPress={() => onConnect(p)}>
        Connect
      </Button>
    )}
  </Row>
)

/** who may use it */
function Faces({ agents }: { agents: Agent[] }) {
  if (!agents.length) return null
  return (
    <View className="flex-row" label={agents.map((a) => a.name).join(', ')} role="group">
      {agents.slice(0, 3).map((a, i) => (
        <View key={a.id} className={cn('rounded-full border-2 border-card', i > 0 && '-ml-2')}>
          <Avatar name={a.name} src={a.avatar} colorOf={a.folder} size={22} />
        </View>
      ))}
    </View>
  )
}
