import { Tooltip } from '@web/components/ui/tooltip'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { Command } from 'cmdk'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { ArrowLeft, Menu, Monitor, Moon, PanelLeft, Plug, Plus, Search, Settings, Sparkles, Sun, SunMoon, X } from 'lucide-react'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Agent } from '@shared/types'
import { useAgents, useApprovals, useComputer, useSetup, useThreadMeta } from '@web/lib/queries'
import { setThemePref, useThemePref } from '@web/lib/theme'
import { agentName, cn, readLocal, writeLocal } from '@web/lib/utils'
import { useDesktopCommand } from '@web/lib/desktop'
import { clearReturnToSetup, useReturnToSetup } from '@web/lib/return-to-setup'
import { AgentAvatar } from '../ui/avatar'
import { Button } from '../ui/button'
import { Sheet } from '../ui/dialog'
import { Kbd, Skeleton } from '../ui/misc'
import { Dot } from '../ui/pill'
import { OwnerPrompt } from '../owner-prompt'
import { Logo } from './logo'

interface ShellCtx {
  /** show or hide the navigation: the sidebar where there's room for it, else a drawer */
  toggleNav: () => void
  sidebarHidden: boolean
  openPalette: () => void
}
const ShellContext = createContext<ShellCtx>({ toggleNav: () => {}, sidebarHidden: false, openPalette: () => {} })
const SIDEBAR_KEY = 'igor.sidebar'

export const useShell = () => useContext(ShellContext)

export function AppShell() {
  const [navOpen, setNavOpen] = useState(false)
  // only the desktop app has a way to hide it
  const [sidebarHidden, setSidebarHidden] = useState(() => readLocal(SIDEBAR_KEY) === 'hidden')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const navigate = useNavigate()
  const setup = useSetup()
  const agents = useAgents()

  // Close the mobile drawer on navigation.
  useEffect(() => setNavOpen(false), [pathname])

  // First run: no assistants yet → make one. The other pages stay reachable (the welcome page's menu and
  // a draft's action cards lead there), with a way back.
  const noAssistants = !!setup.data && !setup.data.hasAgents && !!agents.data && !agents.data.some((a) => !a.setup)
  const slug = /^\/a\/([^/]+)/.exec(pathname)?.[1]
  // a draft's address leads to its setup (MovedRedirect)
  const nobody = noAssistants && !!slug && !agents.data?.some((a) => a.slug === slug || a.previousSlugs.includes(slug))
  useEffect(() => {
    if (nobody) void navigate({ to: '/new', replace: true })
  }, [nobody, navigate])

  // ⌘K / Ctrl+K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleNav = () => {
    if (!window.matchMedia('(width >= 64rem)').matches) return setNavOpen((o) => !o)
    writeLocal(SIDEBAR_KEY, sidebarHidden ? null : 'hidden')
    setSidebarHidden(!sidebarHidden)
  }
  useDesktopCommand((command) => {
    if (command === 'sidebar') toggleNav()
    else if (command === 'search') setPaletteOpen((o) => !o)
    else return false
    return true
  })

  return (
    <ShellContext.Provider value={{ toggleNav, sidebarHidden, openPalette: () => setPaletteOpen(true) }}>
      <div className={cn('flex h-dvh overflow-hidden bg-background', sidebarHidden ? '[--sidebar-width:0px]' : '[--sidebar-width:272px]')}>
        <aside className={cn('hidden w-[272px] shrink-0 flex-col border-r bg-sidebar', !sidebarHidden && 'lg:flex')}>
          <NavContent />
        </aside>
        <Sheet open={navOpen} onOpenChange={setNavOpen} side="left" title="Navigation">
          <NavContent />
        </Sheet>
        <main className="flex min-w-0 flex-1 flex-col">
          <Outlet />
        </main>
      </div>
      <Palette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <OwnerPrompt />
    </ShellContext.Provider>
  )
}

/** The navigation's button. In the desktop app it is next to the window's buttons, wherever the navigation is. */
function NavButton({ label, className }: { label: string; className?: string }) {
  const { toggleNav } = useShell()
  return (
    <Button variant="quiet" size="icon" aria-label={label} className={className} onClick={toggleNav}>
      <Menu strokeWidth={1.75} className="desktop:hidden" />
      <PanelLeft strokeWidth={1.75} className="not-desktop:hidden" />
    </Button>
  )
}

/** Page header: menu button on phones, title, actions. */
export function PageHeader({ children, actions, className }: { children: ReactNode; actions?: ReactNode; className?: string }) {
  const { sidebarHidden } = useShell()
  return (
    <header className={cn('z-10 flex shrink-0 flex-col bg-background/85 pt-safe backdrop-blur-md', className)}>
      <div className="top-bar flex h-14 w-full items-center gap-2 px-2 sm:px-4">
        <NavButton label="Open menu" className={sidebarHidden ? undefined : 'lg:hidden'} />
        <div className="flex min-w-0 flex-1 items-center gap-2.5">{children}</div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      <BackToSetup />
    </header>
  )
}

/** Came here from an assistant's setup (a card or a panel link): one tap back to that chat. */
function BackToSetup() {
  const id = useReturnToSetup()
  const agents = useAgents()
  const draft = id ? agents.data?.find((a) => a.id === id) : undefined
  // finished or discarded meanwhile: nothing to go back to
  useEffect(() => {
    if (id && agents.data && !draft?.setup) clearReturnToSetup()
  }, [id, agents.data, draft])
  // looking around before there's any assistant: back to the welcome page
  if (agents.data?.length === 0)
    return (
      <div className="mb-2.5 flex w-full items-center border-y border-brand/15 bg-brand-soft px-3 py-1.5 sm:px-4">
        <Link to="/new" className="flex items-center gap-2 rounded text-[13.5px] font-medium text-brand outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
          <ArrowLeft className="size-4 shrink-0" /> Back to setting up your first assistant
        </Link>
      </div>
    )
  if (!draft?.setup) return null
  return (
    <div className="mb-2.5 flex w-full items-center gap-2 border-y border-brand/15 bg-brand-soft px-3 py-1.5 sm:px-4">
      <Link
        to="/new/$agentId"
        params={{ agentId: draft.id }}
        onClick={() => clearReturnToSetup()}
        className="flex min-w-0 flex-1 items-center gap-2 rounded text-[13.5px] font-medium text-brand outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <ArrowLeft className="size-4 shrink-0" />
        <AgentAvatar name={draft.name} src={draft.avatar} size={20} />
        <span className="truncate">Back to setting up {agentName(draft)}</span>
      </Link>
      <Tooltip label="Hide">
        <button
          type="button"
          onClick={() => clearReturnToSetup()}
          aria-label="Hide"
          className="rounded p-1 text-brand/70 outline-none hover:text-brand focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      </Tooltip>
    </div>
  )
}

function NavContent() {
  const agents = useAgents()
  const computer = useComputer()
  const { openPalette } = useShell()
  const computerTone =
    computer.data?.takeover && (computer.data.takeover.status === 'requested' || computer.data.takeover.status === 'active')
      ? 'warning'
      : computer.data?.state === 'running'
        ? 'success'
        : computer.data?.state === 'starting'
          ? 'brand'
          : 'neutral'
  return (
    <div className="flex h-full flex-col pt-safe pb-safe">
      <div className="top-bar top-bar-sidebar flex h-14 shrink-0 items-center gap-2 px-4">
        <NavButton label="Hide the sidebar" className="not-desktop:hidden" />
        <Link to="/" className="flex items-center gap-2 rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring desktop:hidden">
          <Logo className="size-6" />
          <span className="text-[16px] font-semibold tracking-tight">igor</span>
        </Link>
        <div className="flex-1" />
        <Button variant="quiet" size="icon-sm" aria-label="Search (⌘K)" onClick={openPalette}>
          <Search strokeWidth={1.75} />
        </Button>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3 scrollbar-thin" aria-label="Assistants">
        <p className="px-2.5 pt-3 pb-1.5 text-[12px] font-medium text-subtle-foreground">Assistants</p>
        <ul className="space-y-0.5">
          {agents.isLoading ? (
            [0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-3 px-2.5 py-2">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="h-3.5 w-24" />
              </li>
            ))
          ) : (
            <>
              {agents.data
                ?.filter((a) => !a.setup)
                .map((a) => (
                  <AgentRow key={a.id} agent={a} />
                ))}
              {agents.data
                ?.filter((a) => a.setup)
                .map((a) => (
                  <DraftRow key={a.id} agent={a} />
                ))}
            </>
          )}
          <li>
            <Link to="/new" className="flex items-center gap-3 rounded-xl px-2.5 py-2 text-[14px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
              <span className="flex size-8 items-center justify-center rounded-full border border-dashed border-border-strong">
                <Plus className="size-4" strokeWidth={1.75} />
              </span>
              New assistant
            </Link>
          </li>
        </ul>
      </nav>

      <div className="shrink-0 space-y-0.5 border-t px-2.5 py-2.5">
        <NavLink to="/connectors" icon={<Plug strokeWidth={1.75} />}>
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
      className="flex h-10 items-center gap-3 rounded-xl px-2.5 text-[14px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[status=active]:bg-accent data-[status=active]:font-medium data-[status=active]:text-foreground [&_svg]:size-[18px]"
    >
      {icon}
      <span className="flex-1">{children}</span>
      {trailing}
    </Link>
  )
}

function useAgentStatus(agent: Agent): 'idle' | 'working' | 'approval' {
  const thread = useThreadMeta(agent.mainThreadId)
  const approvals = useApprovals(agent.id)
  if (approvals.data?.some((a) => a.status === 'pending')) return 'approval'
  if (thread.data?.status === 'running') return 'working'
  return 'idle'
}

function AgentRow({ agent }: { agent: Agent }) {
  const status = useAgentStatus(agent)
  return (
    <li>
      <Link
        to="/a/$slug"
        params={{ slug: agent.slug }}
        activeOptions={{ exact: false }}
        className="group flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-accent data-[status=active]:bg-accent"
      >
        <AgentAvatar name={agent.name} src={agent.avatar} size={32} status={status} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium">{agent.name}</span>
          <span className={cn('block truncate text-[12.5px] text-muted-foreground', status === 'approval' && 'text-warning-foreground', status === 'working' && 'text-brand')}>
            {status === 'approval' ? 'Needs your OK' : status === 'working' ? 'Working…' : agent.description}
          </span>
        </span>
      </Link>
    </li>
  )
}

/** An assistant still being set up: leads back to its setup. */
function DraftRow({ agent }: { agent: Agent }) {
  return (
    <li>
      <Link to="/new/$agentId" params={{ agentId: agent.id }} className="group flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-accent">
        <AgentAvatar name={agent.name} src={agent.avatar} size={32} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium">{agentName(agent)}</span>
          <span className="flex items-center gap-1 truncate text-[12.5px] text-brand">
            <Sparkles className="size-3" strokeWidth={2} /> Finish setting up
          </span>
        </span>
      </Link>
    </li>
  )
}

function Palette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const agents = useAgents()
  const navigate = useNavigate()
  const theme = useThemePref()
  const go = (fn: () => void) => {
    onOpenChange(false)
    fn()
  }
  const item = 'flex h-10 cursor-pointer items-center gap-3 rounded-lg px-2.5 text-[14px] text-foreground data-[selected=true]:bg-accent [&_svg]:size-4 [&_svg]:text-muted-foreground'
  return (
    <BaseDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-40 bg-black/20 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/50" />
        <BaseDialog.Popup className="fixed top-[12dvh] left-1/2 z-50 w-[min(560px,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-2xl border bg-popover shadow-pop outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
          <BaseDialog.Title className="sr-only">Go to</BaseDialog.Title>
          <Command label="Go to" loop>
            <div className="flex items-center gap-2 border-b px-4">
              <Search className="size-4 text-muted-foreground" />
              <Command.Input
                autoFocus
                placeholder="Go to an assistant, page, or action…"
                className="h-12 flex-1 bg-transparent text-[16px] outline-none placeholder:text-subtle-foreground sm:text-[15px]"
              />
              <Kbd>esc</Kbd>
            </div>
            <Command.List className="max-h-[50dvh] overflow-y-auto p-2 scrollbar-thin">
              <Command.Empty className="px-3 py-6 text-center text-[14px] text-muted-foreground">Nothing matches.</Command.Empty>
              <Command.Group
                heading="Assistants"
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-subtle-foreground"
              >
                {agents.data
                  ?.filter((a) => a.setup)
                  .map((a) => (
                    <Command.Item
                      key={a.id}
                      value={`finish setting up ${agentName(a)} ${a.id}`}
                      className={item}
                      onSelect={() => go(() => void navigate({ to: '/new/$agentId', params: { agentId: a.id } }))}
                    >
                      <AgentAvatar name={a.name} src={a.avatar} size={22} />
                      Finish setting up {agentName(a)}
                    </Command.Item>
                  ))}
                {agents.data
                  ?.filter((a) => !a.setup)
                  .map((a) => (
                    <Command.Item key={a.id} value={`${a.name} ${a.description}`} className={item} onSelect={() => go(() => void navigate({ to: '/a/$slug', params: { slug: a.slug } }))}>
                      <AgentAvatar name={a.name} src={a.avatar} size={22} />
                      {a.name}
                      <span className="truncate text-[12.5px] text-muted-foreground">{a.description}</span>
                    </Command.Item>
                  ))}
                <Command.Item value="new assistant" className={item} onSelect={() => go(() => void navigate({ to: '/new' }))}>
                  <Plus /> New assistant
                </Command.Item>
              </Command.Group>
              <Command.Group
                heading="Pages"
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-subtle-foreground"
              >
                <Command.Item className={item} onSelect={() => go(() => void navigate({ to: '/connectors' }))}>
                  <Plug /> Connectors
                </Command.Item>
                <Command.Item className={item} onSelect={() => go(() => void navigate({ to: '/computer' }))}>
                  <Monitor /> Computer
                </Command.Item>
                <Command.Item className={item} onSelect={() => go(() => void navigate({ to: '/settings' }))}>
                  <Settings /> Settings
                </Command.Item>
              </Command.Group>
              <Command.Group
                heading="Theme"
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-subtle-foreground"
              >
                {(
                  [
                    ['system', 'Match the system', SunMoon],
                    ['light', 'Light', Sun],
                    ['dark', 'Dark', Moon],
                  ] as const
                ).map(([v, label, Icon]) => (
                  <Command.Item key={v} value={`theme ${label}`} className={item} onSelect={() => go(() => setThemePref(v))}>
                    <Icon /> {label}
                    {theme === v ? <span className="ml-auto text-[12px] text-muted-foreground">current</span> : null}
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
          </Command>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
