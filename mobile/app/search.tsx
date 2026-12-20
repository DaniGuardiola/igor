import { useDeferredValue, useEffect, useState, type ReactNode } from 'react'
import { Keyboard, View as Box } from 'react-native'
import { humanError } from '@client/api'
import { useAssistants } from '@client/attention'
import { find, type Findable } from '@client/find'
import { formatWhen } from '@client/format'
import { COMPUTER, PANELS, useSettingsSections } from '@client/places'
import { usePlugins } from '@client/plugins'
import { useConnectors, useSearch } from '@client/queries'
import { ConnectorIcon } from '@screens/icons'
import type { FoundThing, SearchHit } from '@shared/types'
import { Avatar, Button, Empty, go, Icon, Input, Press, Text, View } from '@ui'
import { CalendarClock, CheckSquare, Eye, Layers, Monitor, NotebookPen, Plug, Plus, Settings, Settings2, Smartphone } from '@ui/icons'
import { Body, Screen } from '@ui/page'

interface Entry extends Findable {
  path: string
  icon: ReactNode
  /** beside the name */
  about?: string
}

const open = (path: string) => {
  Keyboard.dismiss()
  go(path)
}

/** Everything there is to go to, and what was said. */
export default function Search() {
  const [query, setQuery] = useState('')
  const typed = useDeferredValue(query.trim())
  const entries = useEntries()
  const found = find(entries, typed).slice(0, 8)

  const asked = useSettled(typed, 150)
  const search = useSearch(asked)
  const results = typed.length >= 2 ? (search.data?.pages ?? []) : []
  const things = results[0]?.things ?? []
  const said = results.flatMap((p) => p.messages)
  const isLooking = typed.length >= 2 && (asked !== typed || search.isFetching)
  return (
    <Screen
      title={
        <Box className="pl-1">
          <Input label="Search" placeholder="Search" kind="name" value={query} onChange={setQuery} autoFocus className="min-h-11 rounded-full py-1.5" />
        </Box>
      }
    >
      <Body className="px-2">
        {found.map((e) => (
          <Press key={e.path} onPress={() => open(e.path)} className={ROW}>
            <Box className="w-7 items-center">{e.icon}</Box>
            <Text className="shrink truncate text-[15px]">{e.name}</Text>
            {e.about ? <Text className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{e.about}</Text> : null}
          </Press>
        ))}
        {things.map((t) => (
          <Thing key={`${t.kind} ${t.id}`} of={t} />
        ))}
        {said.length ? (
          <>
            <Text heading className="px-3 pt-4 pb-1 text-[12px] font-medium text-subtle-foreground">
              Messages
            </Text>
            {said.map((hit) => (
              <Said key={hit.messageId} hit={hit} />
            ))}
            {search.hasNextPage ? (
              <Box className="items-center pt-2">
                <Button variant="quiet" size="sm" loading={search.isFetchingNextPage} onPress={() => void search.fetchNextPage()}>
                  More
                </Button>
              </Box>
            ) : null}
          </>
        ) : null}
        {typed && !found.length && !things.length && !said.length && !isLooking ? <Empty title={search.error ? humanError(search.error) : 'Nothing found'} /> : null}
      </Body>
    </Screen>
  )
}

const ROW = 'min-h-12 flex-row items-center gap-3 rounded-2xl px-3 py-2 active:bg-accent active:opacity-100'

const THING_ICON = { todo: CheckSquare, schedule: CalendarClock, watch: Eye, task: Layers, note: NotebookPen }

function Thing({ of: t }: { of: FoundThing }) {
  const agent = useAssistants().find((a) => a.agent.id === t.agentId)?.agent
  const about = t.kind === 'note' && t.id.startsWith('shared/') ? 'Everybody' : agent?.name
  return (
    <Press onPress={() => open(t.href)} className={ROW}>
      <Box className="w-7 items-center">
        <Icon of={THING_ICON[t.kind]} className={ICON} />
      </Box>
      <Text className="shrink truncate text-[15px]">{t.name}</Text>
      {about ? <Text className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{about}</Text> : null}
    </Press>
  )
}

/** What was found is in the two lines there's room for, so little of what's before it. */
const close = ([first, ...rest]: SearchHit['excerpt']) =>
  first && !first.hit && first.text.length > 40 ? [{ ...first, text: `…${first.text.slice(first.text.indexOf(' ', first.text.length - 30) + 1)}` }, ...rest] : first ? [first, ...rest] : []

function Said({ hit }: { hit: SearchHit }) {
  const agent = useAssistants().find((a) => a.agent.id === hit.agentId)?.agent
  if (!agent) return null
  return (
    <Press onPress={() => open(`/a/${encodeURIComponent(agent.slug)}?m=${encodeURIComponent(hit.messageId)}`)} className={`${ROW} items-start`}>
      <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={28} />
      <View className="min-w-0 flex-1">
        <Text className="line-clamp-2 text-[14.5px] leading-snug text-muted-foreground">
          {close(hit.excerpt).map((piece, i) =>
            piece.hit ? (
              <Text key={i} className="font-semibold text-foreground">
                {piece.text}
              </Text>
            ) : (
              piece.text
            ),
          )}
        </Text>
      </View>
      <Text className="pt-px text-[12px] text-subtle-foreground">{formatWhen(hit.at)}</Text>
    </Press>
  )
}

const ICON = 'size-[18px] text-muted-foreground'
const LOGO = 'size-[22px] text-muted-foreground'
const PANEL_ICON = { background: Layers, later: CalendarClock, todos: CheckSquare }
/** pages about the machine igor runs on, and how the browser looks */
const NOT_HERE = ['machine', 'backups', 'appearance']

function useEntries(): Entry[] {
  const people = useAssistants()
  const connectors = useConnectors().data ?? []
  const plugins = usePlugins().data ?? []
  const sections = useSettingsSections()
  const chat = (slug: string) => `/a/${encodeURIComponent(slug)}`
  const plugin = (id: string) => `/plugins/${encodeURIComponent(id)}`
  return [
    ...people.map(({ agent: a }) => ({ path: chat(a.slug), name: a.name, about: a.description, icon: <Avatar name={a.name} src={a.avatar} colorOf={a.folder} size={28} /> })),
    { path: '/new', name: 'New assistant', words: 'add create', icon: <Icon of={Plus} className={ICON} /> },
    { path: '/plugins', name: 'Plugins', words: 'connectors apps accounts connect', icon: <Icon of={Plug} className={ICON} /> },
    { path: '/computer', name: 'Computer', icon: <Icon of={Monitor} className={ICON} /> },
    { path: '/settings', name: 'Settings', icon: <Icon of={Settings} className={ICON} /> },
    ...COMPUTER.map((t) => ({ path: `/computer?tab=${t.id}`, name: t.name, words: t.words, about: 'Computer', icon: <Icon of={Monitor} className={ICON} /> })),
    ...people.flatMap(({ agent: a }) => [
      ...PANELS.map((p) => ({ path: `${chat(a.slug)}/panel?tab=${p.id}`, name: `${a.name}: ${p.name}`, words: p.words, icon: <Icon of={PANEL_ICON[p.id]} className={ICON} /> })),
      { path: `${chat(a.slug)}/settings`, name: `${a.name}: Settings`, words: 'instructions memory model approvals picture', icon: <Icon of={Settings2} className={ICON} /> },
    ]),
    ...connectors.map((c) => ({ path: plugin(c.id), name: c.name, words: 'plugin connector', icon: <ConnectorIcon name={c.icon} className={LOGO} /> })),
    ...plugins
      .filter((p) => !connectors.some((c) => c.id === p.id))
      .map((p) => ({ path: plugin(p.id), name: p.name, words: `connect ${p.category}`, about: 'Connect', icon: <ConnectorIcon name={p.icon} className={LOGO} /> })),
    ...sections
      .filter((s) => !NOT_HERE.includes(s.id))
      .map((s) => ({ path: `/settings/${s.id}`, name: s.name, words: `settings ${s.words}`, about: 'Settings', icon: <Icon of={Settings} className={ICON} /> })),
    { path: '/settings/phone', name: 'This phone', words: 'settings appearance theme dark light disconnect', about: 'Settings', icon: <Icon of={Smartphone} className={ICON} /> },
  ]
}

/** What it was when it last stayed the same for `ms`. */
function useSettled(value: string, ms: number) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const t = setTimeout(setSettled, ms, value)
    return () => clearTimeout(t)
  }, [value, ms])
  return settled
}
