import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Activity, FolderOpen, Maximize2, Monitor, MoreHorizontal, RefreshCw, SquareTerminal, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { Agent, ComputerStatus, ComputerTab, Takeover } from '@shared/types'
import { ComputerSetupCard } from '@web/components/computer/computer-setup'
import { LiveView, NoView, useAboveKeyboard } from '@web/components/computer/view'
import { PageHeader } from '@web/components/shell/app-shell'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Menu } from '@web/components/ui/menu'
import { LoadError, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { Segmented, tabId } from '@web/components/ui/segmented'
import { Spinner } from '@web/components/ui/spinner'
import { humanError } from '@client/api'
import { useAgents, useComputer } from '@client/queries'
import { cn } from '@client/format'
import { readLocal, writeLocal } from '@web/lib/storage'
import { useTitle } from '@web/lib/title'
import { useMedia } from '@web/lib/media'

// xterm is the big one: load each panel when its tab is first opened
const TerminalPanel = lazy(() => import('@web/components/computer/terminal-panel').then((m) => ({ default: m.TerminalPanel })))
const FilesPanel = lazy(() => import('@web/components/computer/files-panel').then((m) => ({ default: m.FilesPanel })))
const HealthPanel = lazy(() => import('@web/components/computer/health-panel').then((m) => ({ default: m.HealthPanel })))

export function takeoverToken(url: string, id: string) {
  return url.split('/').filter(Boolean).pop() ?? id
}

const TABS: { value: ComputerTab; label: string; icon: typeof Monitor }[] = [
  { value: 'screen', label: 'Screen', icon: Monitor },
  { value: 'terminal', label: 'Terminal', icon: SquareTerminal },
  { value: 'files', label: 'Files', icon: FolderOpen },
  { value: 'health', label: 'Health', icon: Activity },
]
const TAB_KEY = 'igor.computer.tab'
const PANEL_ID = 'computer-tabpanel'

function lastTab(): ComputerTab {
  const v = readLocal(TAB_KEY)
  return TABS.some((t) => t.value === v) ? (v as ComputerTab) : 'screen'
}

/** Health, with something to do there */
const HealthNews = ({ className, ...props }: ComponentProps<typeof Activity>) => (
  <span className={cn('relative', className)}>
    <Activity {...props} className="size-full" />
    <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-brand" />
  </span>
)

export function ComputerPage() {
  useTitle('Computer')
  const search = useSearch({ from: '/shell/computer' })
  const navigate = useNavigate({ from: '/computer' })
  const tab = search.tab ?? lastTab()
  const computer = useComputer(5_000)
  const agents = useAgents()
  // a phone on its side: one row for the title, the tabs and the buttons
  const low = useMedia('(max-height: 500px)')
  const screen = useFullScreen()
  const aboveKeyboard = useAboveKeyboard()
  const [reloaded, setReloaded] = useState(0)
  // the terminal keeps its socket while you look at another tab (tmux keeps the session either way)
  const [terminalOpened, setTerminalOpened] = useState(tab === 'terminal')
  useEffect(() => {
    if (tab === 'terminal') setTerminalOpened(true)
  }, [tab])
  useEffect(() => writeLocal(TAB_KEY, tab), [tab])

  const c = computer.data
  const running = c?.state === 'running'
  const viewUrl = running ? c.viewUrl : null
  const takeover = c?.takeover && (c.takeover.status === 'requested' || c.takeover.status === 'active') ? c.takeover : null

  const tabs = (
    <Segmented
      kind="tabs"
      label="Computer"
      panel={PANEL_ID}
      compact
      value={tab}
      onChange={(t) => void navigate({ search: (s) => ({ ...s, tab: t }), state: true, replace: true })}
      options={running && c.image?.updateReady ? TABS.map((t) => (t.value === 'health' ? { ...t, icon: HealthNews } : t)) : TABS}
      className={low ? undefined : 'w-full sm:w-auto'}
    />
  )
  const instead = computer.isLoading ? (
    <Skeleton className="h-full rounded-2xl" />
  ) : !c ? (
    <LoadError text={humanError(computer.error)} onRetry={() => void computer.refetch()} loading={computer.isFetching} className="h-full justify-center" />
  ) : !running ? (
    <div className="flex h-full items-center justify-center">
      <ComputerSetupCard status={c} className="w-full max-w-sm" />
    </div>
  ) : null

  return (
    // an open file has a phone's whole page: its own bar takes the place of what is above it
    <div className="group/page flex min-h-0 flex-1 flex-col">
      <PageHeader
        className="max-md:group-has-data-file/page:hidden"
        actions={
          tab === 'screen' && viewUrl ? (
            <>
              <Button variant="quiet" size="icon" aria-label="Full screen" onClick={screen.enter}>
                <Maximize2 strokeWidth={1.75} />
              </Button>
              <Menu
                trigger={
                  <Button variant="quiet" size="icon" aria-label="More">
                    <MoreHorizontal strokeWidth={1.75} />
                  </Button>
                }
                items={[{ label: 'Reload the view', icon: <RefreshCw />, onSelect: () => setReloaded((n) => n + 1) }]}
              />
            </>
          ) : null
        }
      >
        <h1 className={cn('text-[15px] font-semibold tracking-tight', low && 'sr-only')}>Computer</h1>
        {low ? tabs : null}
        {c && !running ? <State status={c} /> : null}
      </PageHeader>

      {low ? null : <div className="shrink-0 px-3 pb-2.5 max-md:group-has-data-file/page:hidden sm:px-4">{tabs}</div>}
      {takeover ? <TakeoverLine takeover={takeover} agent={agents.data?.find((a) => a.id === takeover.agentId)} /> : null}

      <div
        className="relative min-h-0 flex-1 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-md:group-has-data-file/page:p-0 sm:px-4 sm:pb-4"
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={tabId(PANEL_ID, tab)}
      >
        <Suspense fallback={<Spinner className="mx-auto mt-16 size-5 text-muted-foreground" />}>
          {tab === 'screen' ? (
            viewUrl ? (
              <div
                ref={screen.box}
                style={screen.on ? aboveKeyboard : undefined}
                className={cn('overflow-hidden bg-[#101010]', screen.on ? 'below-lights fixed inset-0 z-50 pt-safe pb-safe' : 'relative h-full rounded-2xl border shadow-soft')}
              >
                <div className="relative size-full">
                  <LiveView key={reloaded} url={viewUrl} />
                </div>
                {screen.on ? <Leave onClick={screen.leave} /> : null}
              </div>
            ) : (
              (instead ?? <NoView status={c!} />)
            )
          ) : null}
          {terminalOpened && running ? (
            <div className={cn('h-full', tab !== 'terminal' && 'hidden')}>
              <TerminalPanel active={tab === 'terminal'} />
            </div>
          ) : null}
          {tab === 'terminal' ? instead : null}
          {tab === 'files' ? <FilesPanel path={search.path ?? ''} history={!!search.history} /> : null}
          {tab === 'health' ? <HealthPanel /> : null}
        </Suspense>
      </div>
    </div>
  )
}

const State = ({ status: c }: { status: ComputerStatus }): ReactNode =>
  c.state === 'starting' ? (
    <Pill tone="brand" dot pulse>
      Setting up
    </Pill>
  ) : (
    <Pill tone={c.failed ? 'danger' : 'neutral'} dot>
      {c.failed ? 'Couldn’t start' : 'Off'}
    </Pill>
  )

function TakeoverLine({ takeover: t, agent }: { takeover: Takeover; agent: Agent | undefined }) {
  const name = agent?.name ?? 'An assistant'
  return (
    <div className="mx-3 mb-2.5 flex shrink-0 items-center gap-2.5 rounded-full bg-brand-soft py-1 pr-1 pl-1.5 max-md:group-has-data-file/page:hidden sm:mx-4">
      <AgentAvatar name={name} src={agent?.avatar} size={26} />
      <p className="min-w-0 flex-1 truncate text-[13.5px]">
        <span className="font-medium">{name}:</span> {t.reason}
      </p>
      <Link to="/takeover/$token" params={{ token: takeoverToken(t.url, t.id) }} className={buttonVariants({ variant: 'brand', size: 'sm' })}>
        Take over
      </Link>
    </div>
  )
}

/** Out of the full screen: in the corner across from the view's own buttons. With a keyboard, Esc does it in a browser's own. */
const Leave = ({ onClick }: { onClick: () => void }) => (
  <button
    type="button"
    aria-label="Leave full screen"
    onClick={onClick}
    className="absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 grid size-11 place-items-center rounded-full border border-white/15 bg-[#262523]/90 text-white outline-none focus-visible:ring-[3px] focus-visible:ring-ring active:scale-95 [:fullscreen>&]:pointer-fine:hidden"
  >
    <X className="size-5" strokeWidth={1.75} />
  </button>
)

/** The browser's own full screen, or where an element can't have that (an iPhone) the whole page. */
function useFullScreen() {
  const box = useRef<HTMLDivElement>(null)
  const [on, setOn] = useState(false)
  useEffect(() => {
    const changed = () => setOn(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  useEffect(() => {
    if (!on) return
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOn(false)
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [on])
  return {
    box,
    on,
    enter: () => void (box.current?.requestFullscreen?.() ?? Promise.reject()).catch(() => setOn(true)),
    leave: () => (document.fullscreenElement ? void document.exitFullscreen() : setOn(false)),
  }
}
