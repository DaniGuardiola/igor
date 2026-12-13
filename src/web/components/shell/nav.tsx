import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Menu, Monitor, PanelLeft, Plug, Plus, Search, Settings } from 'lucide-react'
import { Reorder, useDragControls } from 'motion/react'
import { useRef, useState, type ReactNode } from 'react'
import { api } from '@client/api'
import { useAssistants, useOpenTakeover, wantsYou } from '@client/attention'
import { usePluginsNeedYou } from '@client/plugins'
import { keys, useAgents, useComputer } from '@client/queries'
import { useNow } from '@client/use-now'
import { AssistantRow } from '@screens/assistant-row'
import type { Agent } from '@shared/types'
import { useChatInView, useChatSlug } from '@web/lib/attention'
import { SHORTCUT } from '@web/lib/desktop'
import { Button } from '../ui/button'
import { Skeleton } from '../ui/misc'
import { Dot } from '../ui/pill'
import { useShell } from './context'
import { Logo } from './logo'
import { Reconnecting } from './reconnecting'

const RING = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring'

/** The navigation's button. In the desktop app it is next to the window's buttons, wherever the navigation is. */
export function NavButton({ label, className }: { label: string; className?: string }) {
  const { toggleNav } = useShell()
  return (
    <Button variant="quiet" size="icon" aria-label={label} className={className} onClick={toggleNav}>
      <Menu strokeWidth={1.75} className="desktop:hidden" />
      <PanelLeft strokeWidth={1.75} className="not-desktop:hidden" />
    </Button>
  )
}

/** The same where the navigation isn't to be seen: it says when another assistant needs you or wrote. */
export function MenuButton({ className }: { className?: string }) {
  const here = useChatSlug()
  const others = useAssistants().filter((a) => a.agent.slug !== here && wantsYou(a))
  const needs = others.some((a) => a.status !== 'working' && a.status !== 'idle')
  return (
    <span className={className}>
      <span className="relative block">
        <NavButton label={others.length ? 'Open menu (news)' : 'Open menu'} />
        {others.length ? <Dot tone={needs ? 'warning' : 'brand'} className="pointer-events-none absolute top-1.5 right-1.5 ring-2 ring-background" /> : null}
      </span>
    </span>
  )
}

export function NavContent() {
  const agents = useAgents()
  const computer = useComputer()
  const takeover = useOpenTakeover()
  const pluginsNeedYou = usePluginsNeedYou()
  const { openPalette } = useShell()
  const computerTone = takeover ? 'warning' : computer.data?.state === 'running' ? 'success' : computer.data?.state === 'starting' ? 'brand' : 'neutral'
  return (
    <div className="flex h-full flex-col pt-safe pb-safe">
      <div className="top-bar top-bar-sidebar flex h-14 shrink-0 items-center gap-2 px-4">
        <NavButton label="Hide the sidebar" className="not-desktop:hidden" />
        <Link to="/" className={`flex items-center gap-2 rounded-lg desktop:hidden ${RING}`}>
          <Logo className="size-6" />
          <span className="text-[16px] font-semibold tracking-tight">igor</span>
        </Link>
        <div className="flex-1" />
        <Button variant="quiet" size="icon-sm" aria-label={`Search (${SHORTCUT})`} onClick={openPalette}>
          <Search strokeWidth={1.75} />
        </Button>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3 scrollbar-thin" aria-label="Assistants">
        <p className="px-2.5 pt-3 pb-1.5 text-[12px] font-medium text-subtle-foreground">Assistants</p>
        <Assistants />
        <ul className="space-y-0.5">
          {agents.data
            ? null
            : [0, 1, 2].map((i) => (
                <li key={i} className="flex items-center gap-3 px-2.5 py-2">
                  <Skeleton className="size-9 rounded-full" />
                  <Skeleton className="h-3.5 w-24" />
                </li>
              ))}
          <li>
            <Link to="/new" className={`flex items-center gap-3 rounded-xl px-2.5 py-2 text-[14px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${RING}`}>
              <span className="flex size-9 items-center justify-center rounded-full border border-dashed border-border-strong">
                <Plus className="size-4" strokeWidth={1.75} />
              </span>
              New assistant
            </Link>
          </li>
        </ul>
      </nav>

      <div className="relative shrink-0 space-y-0.5 border-t px-2.5 py-2.5">
        <Reconnecting className="absolute inset-x-0 bottom-full pb-2.5" />
        <NavLink to="/plugins" icon={<Plug strokeWidth={1.75} />} trailing={pluginsNeedYou ? <Dot tone="warning" label="Needs you" /> : null}>
          Plugins
        </NavLink>
        <NavLink to="/computer" icon={<Monitor strokeWidth={1.75} />} trailing={<Dot tone={computerTone} pulse={computerTone === 'warning'} label={takeover ? 'Needs your hands' : undefined} />}>
          Computer
        </NavLink>
        <NavLink to="/settings" icon={<Settings strokeWidth={1.75} />}>
          Settings
        </NavLink>
      </div>
    </div>
  )
}

/** Dragged, or moved with Alt and an arrow, they stay where they're put. */
function Assistants() {
  const assistants = useAssistants(useChatInView())
  const now = useNow()
  const qc = useQueryClient()
  /** while one is dragged */
  const [order, setOrder] = useState<string[] | null>(null)
  const save = useMutation({ mutationFn: api.orderAgents, onError: () => void qc.invalidateQueries({ queryKey: keys.agents }) })
  const ids = order ?? assistants.map((a) => a.agent.id)
  const put = (next: string[]) => {
    setOrder(null)
    qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.toSorted((a, b) => next.indexOf(a.id) - next.indexOf(b.id)))
    save.mutate(next)
  }
  const move = (id: string, by: 1 | -1) => {
    const at = ids.indexOf(id)
    if (ids[at + by]) put(ids.with(at, ids[at + by]!).with(at + by, id))
  }
  return (
    <Reorder.Group as="ul" axis="y" values={ids} onReorder={setOrder} className="mb-0.5 space-y-0.5">
      {ids.map((id) => {
        const of = assistants.find((a) => a.agent.id === id)
        return of ? (
          <Draggable key={id} id={id} onDrop={() => order && put(order)} onMove={(by) => move(id, by)}>
            <Link
              to="/a/$slug"
              params={{ slug: of.agent.slug }}
              draggable={false}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              className={`flex rounded-xl px-2.5 py-2 transition-colors hover:bg-accent data-[status=active]:bg-accent ${RING}`}
            >
              <AssistantRow of={of} now={now} />
            </Link>
          </Draggable>
        ) : null
      })}
    </Reorder.Group>
  )
}

function Draggable({ id, onDrop, onMove, children }: { id: string; onDrop: () => void; onMove: (by: 1 | -1) => void; children: ReactNode }) {
  const controls = useDragControls()
  /** letting go of it isn't a press on it */
  const dragged = useRef(false)
  return (
    <Reorder.Item
      value={id}
      dragListener={false}
      dragControls={controls}
      // a finger scrolls the list
      onPointerDown={(e) => {
        dragged.current = false
        if (e.pointerType === 'mouse' && e.button === 0) controls.start(e)
      }}
      onDragStart={() => (dragged.current = true)}
      onDragEnd={onDrop}
      onClickCapture={(e) => {
        if (!dragged.current) return
        e.preventDefault()
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
        e.preventDefault()
        const row = e.target as HTMLElement
        onMove(e.key === 'ArrowUp' ? -1 : 1)
        // its place in the page changed, and the focus doesn't come along
        requestAnimationFrame(() => row.focus())
      }}
    >
      {children}
    </Reorder.Item>
  )
}

function NavLink({ to, icon, children, trailing }: { to: '/plugins' | '/computer' | '/settings'; icon: ReactNode; children: ReactNode; trailing?: ReactNode }) {
  return (
    <Link
      to={to}
      className={`flex h-10 items-center gap-3 rounded-xl px-2.5 text-[14px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:font-medium data-[status=active]:text-foreground [&_svg]:size-4.5 [&_svg]:shrink-0 ${RING}`}
    >
      {icon}
      <span className="flex-1">{children}</span>
      {trailing}
    </Link>
  )
}
