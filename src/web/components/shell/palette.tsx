// ⌘K: everything there is to go to, and what was said.
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, type NavigateOptions } from '@tanstack/react-router'
import { Command } from 'cmdk'
import {
  Activity,
  CalendarClock,
  CheckSquare,
  Eye,
  FolderOpen,
  Hand,
  Layers,
  Monitor,
  Moon,
  NotebookPen,
  Play,
  Plug,
  Plus,
  Search,
  Settings,
  Settings2,
  SquareTerminal,
  Sun,
  SunMoon,
} from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from 'react'
import { toast } from 'sonner'
import { useAssistants, useOpenTakeover } from '@client/attention'
import { api, humanError } from '@client/api'
import { cn, formatWhen } from '@client/format'
import { needsYou, usePlugins } from '@client/plugins'
import { keys, useComputer, useConnectors, useSearch } from '@client/queries'
import { ConnectorIcon } from '@screens/icons'
import { useAgentSlug } from '@web/lib/attention'
import { find, type Findable } from '@web/lib/find'
import { COMPUTER, PANELS, useSettingsSections } from '@web/lib/places'
import { readLocal } from '@web/lib/storage'
import { setThemePref, useThemePref } from '@web/lib/theme'
import { LAST_AGENT_KEY } from '@web/routes/index-redirect'
import { AgentAvatar } from '../ui/avatar'
import { useBack } from '../ui/dialog'
import { Kbd } from '../ui/misc'
import { focusTitle } from './context'

interface Entry extends Findable {
  key: string
  icon: ReactNode
  /** beside the name */
  about?: string
  go: () => void
}

const ITEM =
  'flex h-10 cursor-pointer items-center gap-3 rounded-lg px-2.5 text-[14px] text-foreground data-[selected=true]:bg-popover-accent pointer-coarse:h-11 [&_svg]:size-4 [&_svg]:text-muted-foreground'
const GROUP = '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-subtle-foreground'
const PANEL_ICON = { background: <Layers />, later: <CalendarClock />, todos: <CheckSquare /> }
const COMPUTER_ICON = { screen: <Monitor />, terminal: <SquareTerminal />, files: <FolderOpen />, health: <Activity /> }
const THING_ICON = { todo: <CheckSquare />, schedule: <CalendarClock />, watch: <Eye />, task: <Layers />, note: <NotebookPen /> }
const THEMES = [
  ['system', 'Match the system', <SunMoon key="s" />],
  ['light', 'Light', <Sun key="l" />],
  ['dark', 'Dark', <Moon key="d" />],
] as const

export function Palette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  // a page that was chosen takes the focus; else it goes back to where it was
  const [isLeaving, setIsLeaving] = useState(false)
  useEffect(() => {
    if (open) setIsLeaving(false)
  }, [open])
  // not autoFocus: that is before anybody has looked where the focus was
  const input = useRef<HTMLInputElement>(null)
  useBack(open, () => onOpenChange(false))
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-40 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/50" />
        <BaseDialog.Popup
          initialFocus={input}
          finalFocus={() => !isLeaving}
          className="fixed top-[12dvh] left-1/2 z-50 w-[min(560px,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-2xl border bg-popover shadow-pop outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0"
        >
          <BaseDialog.Title className="sr-only">Go to</BaseDialog.Title>
          <Everything
            input={input}
            onGo={(leaves) => {
              setIsLeaving(leaves)
              onOpenChange(false)
            }}
          />
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

function Everything({ input, onGo }: { input: RefObject<HTMLInputElement | null>; onGo: (leaves: boolean) => void }) {
  const [query, setQuery] = useState('')
  const typed = query.trim()
  const { needs, assistants, pages, rest, openChat, openThing } = useEntries(onGo)
  const found = find([...needs, ...assistants, ...pages, ...rest], typed)

  const asked = useSettled(typed, 150)
  const search = useSearch(asked)
  const results = typed.length >= 2 ? (search.data?.pages ?? []) : []
  const things = results[0]?.things ?? []
  const said = results.flatMap((p) => p.messages).flatMap((hit) => ({ hit, agent: assistants.find((a) => a.agent.id === hit.agentId)?.agent }))
  const looking = typed.length >= 2 && (asked !== typed || search.isFetching)

  return (
    <Command label="Go to" loop shouldFilter={false}>
      <div className="flex items-center gap-3 border-b px-4.5">
        <span className="flex w-5.5 justify-center">
          <Search className="size-4 text-muted-foreground" />
        </span>
        <Command.Input
          ref={input}
          value={query}
          onValueChange={setQuery}
          placeholder="Go to or find…"
          className="h-12 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-subtle-foreground sm:text-[15px]"
        />
        <span className="pointer-coarse:hidden">
          <Kbd>esc</Kbd>
        </span>
      </div>
      <Command.List className="max-h-[min(50dvh,26rem)] scroll-py-2 overflow-y-auto p-2 scrollbar-thin">
        {typed && !found.length && !things.length && !said.length && !looking ? (
          <p className="px-3 py-6 text-center text-[14px] text-muted-foreground">{search.error ? humanError(search.error) : 'Nothing found'}</p>
        ) : null}
        {typed ? (
          <>
            {found.map((e) => (
              <Item key={e.key} entry={e} />
            ))}
            {things.map((t) => (
              <Item
                key={`${t.kind} ${t.id}`}
                entry={{
                  key: `${t.kind} ${t.id}`,
                  name: t.name,
                  about: t.kind === 'note' && t.id.startsWith('shared/') ? 'Everybody' : assistants.find((a) => a.agent.id === t.agentId)?.name,
                  icon: THING_ICON[t.kind],
                  go: openThing(t.href),
                }}
              />
            ))}
          </>
        ) : (
          <>
            <Group heading="Needs you" entries={needs} />
            <Group heading="Assistants" entries={assistants} />
            <Group heading="Pages" entries={pages} />
          </>
        )}
        {said.length ? (
          <Command.Group heading="Messages" className={GROUP}>
            {said.map(({ hit, agent }) =>
              agent ? (
                <Command.Item key={hit.messageId} value={hit.messageId} className={cn(ITEM, 'h-auto min-h-10 py-2 pointer-coarse:h-auto')} onSelect={() => openChat(agent.slug, hit.messageId)}>
                  <AgentAvatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={22} />
                  <span className="line-clamp-2 min-w-0 flex-1 leading-snug text-muted-foreground">
                    {hit.excerpt.map((piece, i) =>
                      piece.hit ? (
                        <mark key={i} className="bg-transparent font-semibold text-foreground">
                          {piece.text}
                        </mark>
                      ) : (
                        piece.text
                      ),
                    )}
                  </span>
                  <span className="shrink-0 text-[12px] text-subtle-foreground">{formatWhen(hit.at)}</span>
                </Command.Item>
              ) : null,
            )}
            {search.hasNextPage && !search.isFetching && !search.isError ? <MoreBelow key={said.length} load={() => void search.fetchNextPage()} /> : null}
          </Command.Group>
        ) : null}
      </Command.List>
    </Command>
  )
}

/** The end of what's there so far: the rest is fetched before it's reached. */
function MoreBelow({ load }: { load: () => void }) {
  const end = useRef<HTMLDivElement>(null)
  const more = useEffectEvent(load)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && more(), { root: end.current!.closest('[cmdk-list]'), rootMargin: '300px 0px' })
    io.observe(end.current!)
    return () => io.disconnect()
  }, [])
  return <div ref={end} className="h-px" />
}

function Group({ heading, entries }: { heading: string; entries: Entry[] }) {
  if (!entries.length) return null
  return (
    <Command.Group heading={heading} className={GROUP}>
      {entries.map((e) => (
        <Item key={e.key} entry={e} />
      ))}
    </Command.Group>
  )
}

function Item({ entry: e }: { entry: Entry }) {
  return (
    <Command.Item value={e.key} className={ITEM} onSelect={e.go}>
      <span className="flex size-5.5 shrink-0 items-center justify-center">{e.icon}</span>
      <span className="max-w-[70%] shrink-0 truncate">{e.name}</span>
      {e.about ? <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{e.about}</span> : null}
    </Command.Item>
  )
}

/** All there is to go to. */
function useEntries(onGo: (leaves: boolean) => void) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const people = useAssistants()
  const connectors = useConnectors().data ?? []
  const plugins = usePlugins().data ?? []
  const computer = useComputer().data
  const takeover = useOpenTakeover()
  const theme = useThemePref()
  const sections = useSettingsSections()
  const here = useAgentSlug() ?? readLocal(LAST_AGENT_KEY)

  const go = async (options: NavigateOptions, focus = focusTitle) => {
    onGo(true)
    await navigate(options)
    requestAnimationFrame(() => {
      // not from something the new page opened
      if (document.activeElement?.matches('body, [cmdk-root] *, main h1')) focus()
    })
  }
  const to = (options: NavigateOptions) => () => void go(options)
  /** the cursor goes in its composer; a phone's keyboard would cover what there is to read */
  const openChat = (slug: string, message?: string) =>
    void go(
      { to: '/a/$slug', params: { slug }, search: message ? { m: message } : {} },
      matchMedia('(pointer: coarse)').matches ? focusTitle : () => document.querySelector<HTMLElement>('main textarea[aria-label="Message"]')?.focus(),
    )
  const face = ({ agent }: (typeof people)[number]) => <AgentAvatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={22} />
  // theirs, the one you're with first
  const mine = people.toSorted((a, b) => Number(b.agent.slug === here) - Number(a.agent.slug === here))

  const needs: Entry[] = [
    ...people.filter((a) => a.status === 'approval').map((a) => ({ key: `ok ${a.agent.id}`, name: `${a.agent.name} needs your OK`, icon: face(a), go: () => openChat(a.agent.slug) })),
    ...people
      .filter((a) => a.status === 'hands')
      .map((a) => ({ key: `hands ${a.agent.id}`, name: `${a.agent.name} needs your hands`, icon: <Hand />, go: to({ to: '/takeover/$token', params: { token: takeover!.url.split('/').pop()! } }) })),
    ...connectors
      .filter(needsYou)
      .map((c) => ({ key: `fix ${c.id}`, name: `${c.name} needs you`, icon: <ConnectorIcon name={c.icon} className="size-5.5" />, go: to({ to: '/plugins/$id', params: { id: c.id } }) })),
  ]
  const assistants = people.map((a) => ({ key: `a ${a.agent.id}`, agent: a.agent, name: a.agent.name, about: a.agent.description, icon: face(a), go: () => openChat(a.agent.slug) }))
  const pages: Entry[] = [
    { key: 'new', name: 'New assistant', words: 'add create', icon: <Plus />, go: to({ to: '/new' }) },
    { key: 'plugins', name: 'Plugins', words: 'connectors apps accounts connect', icon: <Plug />, go: to({ to: '/plugins' }) },
    { key: 'computer', name: 'Computer', icon: <Monitor />, go: to({ to: '/computer' }) },
    { key: 'settings', name: 'Settings', icon: <Settings />, go: to({ to: '/settings' }) },
  ]
  const rest: Entry[] = [
    ...(computer?.state === 'stopped'
      ? [
          {
            key: 'start',
            name: 'Start the computer',
            icon: <Play />,
            go: () => {
              to({ to: '/computer' })()
              void api.startComputer().then(
                (c) => qc.setQueryData(keys.computer, c),
                (e: unknown) => toast.error(humanError(e)),
              )
            },
          },
        ]
      : []),
    ...COMPUTER.map((t) => ({ key: t.id, name: t.name, words: t.words, about: 'Computer', icon: COMPUTER_ICON[t.id], go: to({ to: '/computer', search: { tab: t.id } }) })),
    ...mine.flatMap((a) => [
      ...PANELS.map((p) => ({
        key: `${p.id} ${a.agent.id}`,
        name: `${a.agent.name}: ${p.name}`,
        words: p.words,
        icon: PANEL_ICON[p.id],
        go: to({ to: '/a/$slug', params: { slug: a.agent.slug }, search: { panel: p.id } }),
      })),
      {
        key: `settings ${a.agent.id}`,
        name: `${a.agent.name}: Settings`,
        words: 'instructions memory model approvals picture',
        icon: <Settings2 />,
        go: to({ to: '/a/$slug/settings', params: { slug: a.agent.slug } }),
      },
    ]),
    ...connectors.map((c) => ({
      key: `c ${c.id}`,
      name: c.name,
      words: 'plugin connector',
      icon: <ConnectorIcon name={c.icon} className="size-5.5" />,
      go: to({ to: '/plugins/$id', params: { id: c.id } }),
    })),
    ...plugins
      .filter((p) => !connectors.some((c) => c.id === p.id))
      .map((p) => ({
        key: `p ${p.id}`,
        name: p.name,
        words: `connect ${p.category}`,
        about: 'Connect',
        icon: <ConnectorIcon name={p.icon} className="size-5.5" />,
        go: to({ to: '/plugins/$id', params: { id: p.id } }),
      })),
    ...sections.map((s) => ({ key: `s ${s.id}`, name: s.name, words: `settings ${s.words}`, about: 'Settings', icon: <Settings />, go: to({ to: '/settings/$section', params: { section: s.id } }) })),
    ...THEMES.map(([id, name, icon]) => ({
      key: `theme ${id}`,
      name,
      words: 'theme appearance mode',
      about: theme === id ? 'Theme · current' : 'Theme',
      icon,
      go: () => {
        onGo(false)
        setThemePref(id)
      },
    })),
  ]
  return { needs, assistants, pages, rest, openChat, openThing: (href: string) => to({ href }) }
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
