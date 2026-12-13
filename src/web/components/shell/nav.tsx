import { Link } from '@tanstack/react-router'
import { Menu, Monitor, PanelLeft, Plug, Plus, Search, Settings } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAssistants, useOpenTakeover, wantsYou } from '@client/attention'
import { useAgents, useComputer, useConnectors } from '@client/queries'
import { useNow } from '@client/use-now'
import { AssistantRow } from '@screens/assistant-row'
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
  const assistants = useAssistants(useChatInView())
  const computer = useComputer()
  const takeover = useOpenTakeover()
  const connectors = useConnectors()
  const { openPalette } = useShell()
  const now = useNow()
  const computerTone = takeover ? 'warning' : computer.data?.state === 'running' ? 'success' : computer.data?.state === 'starting' ? 'brand' : 'neutral'
  const broken = connectors.data?.some((c) => c.state !== 'disabled' && c.link?.fix)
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
        <ul className="space-y-0.5">
          {agents.data
            ? assistants.map((a) => (
                <li key={a.agent.id}>
                  <Link to="/a/$slug" params={{ slug: a.agent.slug }} className={`flex rounded-xl px-2.5 py-2 transition-colors hover:bg-accent data-[status=active]:bg-accent ${RING}`}>
                    <AssistantRow of={a} now={now} />
                  </Link>
                </li>
              ))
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
        <NavLink to="/connectors" icon={<Plug strokeWidth={1.75} />} trailing={broken ? <Dot tone="warning" label="Needs you" /> : null}>
          Connectors
        </NavLink>
        <NavLink to="/computer" icon={<Monitor strokeWidth={1.75} />} trailing={<Dot tone={computerTone} pulse={computerTone === 'warning'} />}>
          Computer
        </NavLink>
        <NavLink to="/settings" icon={<Settings strokeWidth={1.75} />}>
          Settings
        </NavLink>
      </div>
    </div>
  )
}

function NavLink({ to, icon, children, trailing }: { to: '/connectors' | '/computer' | '/settings'; icon: ReactNode; children: ReactNode; trailing?: ReactNode }) {
  return (
    <Link
      to={to}
      className={`flex h-10 items-center gap-3 rounded-xl px-2.5 text-[14px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:font-medium data-[status=active]:text-foreground [&_svg]:size-[18px] ${RING}`}
    >
      {icon}
      <span className="flex-1">{children}</span>
      {trailing}
    </Link>
  )
}
