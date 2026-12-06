import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Activity, FolderOpen, Hand, Maximize2, Monitor, MousePointerClick, RefreshCw, SquareTerminal } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ComputerStatus, ComputerTab } from '@shared/types'
import { ComputerOff } from '@web/components/computer/computer-off'
import { NO_VIEW } from '@web/components/computer/no-view'
import { PageHeader } from '@web/components/shell/app-shell'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Confirm } from '@web/components/ui/dialog'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Pill, type Tone } from '@web/components/ui/pill'
import { Spinner } from '@web/components/ui/spinner'
import { useAgents, useComputer } from '@web/lib/queries'
import { setUnsaved, unsavedFile } from '@web/lib/unsaved'
import { cn, readLocal, writeLocal } from '@web/lib/utils'

// xterm is the big one: load each panel when its tab is first opened
const TerminalPanel = lazy(() => import('@web/components/computer/terminal-panel').then((m) => ({ default: m.TerminalPanel })))
const FilesPanel = lazy(() => import('@web/components/computer/files-panel').then((m) => ({ default: m.FilesPanel })))
const HealthPanel = lazy(() => import('@web/components/computer/health-panel').then((m) => ({ default: m.HealthPanel })))

const STATE: Record<ComputerStatus['state'], { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'success' },
  starting: { label: 'Starting', tone: 'brand' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  unavailable: { label: 'Unavailable', tone: 'danger' },
}

export function takeoverToken(url: string, id: string) {
  return url.split('/').filter(Boolean).pop() ?? id
}

const TABS: { value: ComputerTab; label: string; icon: ReactNode }[] = [
  { value: 'screen', label: 'Screen', icon: <Monitor /> },
  { value: 'terminal', label: 'Terminal', icon: <SquareTerminal /> },
  { value: 'files', label: 'Files', icon: <FolderOpen /> },
  { value: 'health', label: 'Health', icon: <Activity /> },
]
const TAB_KEY = 'igor.computer.tab'

function lastTab(): ComputerTab {
  const v = readLocal(TAB_KEY)
  return TABS.some((t) => t.value === v) ? (v as ComputerTab) : 'screen'
}

export function ComputerPage() {
  const search = useSearch({ from: '/shell/computer' })
  const navigate = useNavigate({ from: '/computer' })
  const tab = search.tab ?? lastTab()
  const computer = useComputer(5_000)
  const agents = useAgents()
  const [frameKey, setFrameKey] = useState(0)
  // the terminal keeps its socket while you look at another tab (tmux keeps the session either way)
  const [terminalOpened, setTerminalOpened] = useState(tab === 'terminal')
  useEffect(() => {
    if (tab === 'terminal') setTerminalOpened(true)
  }, [tab])
  const c = computer.data
  const st = c ? STATE[c.state] : null
  const running = c?.state === 'running'
  const takeover = c?.takeover && (c.takeover.status === 'requested' || c.takeover.status === 'active') ? c.takeover : null
  const who = takeover ? agents.data?.find((a) => a.id === takeover.agentId)?.name.trim() || 'Your assistant' : null

  const [leaving, setLeaving] = useState<ComputerTab | null>(null)
  const show = (t: ComputerTab) => {
    writeLocal(TAB_KEY, t)
    void navigate({ search: (s) => ({ ...s, tab: t, path: t === 'files' ? s.path : undefined }), replace: true })
  }
  // an edit in Files that isn't saved yet: ask before the tab (and the editor) goes away
  const pick = (t: ComputerTab) => {
    if (t !== tab && tab === 'files' && unsavedFile()) setLeaving(t)
    else show(t)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          tab === 'screen' && running && c.viewUrl ? (
            <>
              <Button variant="quiet" size="icon" aria-label="Reload the view" onClick={() => setFrameKey((k) => k + 1)}>
                <RefreshCw strokeWidth={1.75} />
              </Button>
              <a href={c.viewUrl} target="_blank" rel="noopener" aria-label="Open full screen" className={buttonVariants({ variant: 'quiet', size: 'icon' })}>
                <Maximize2 strokeWidth={1.75} />
              </a>
            </>
          ) : null
        }
      >
        <h1 className="text-[15px] font-semibold tracking-tight">Computer</h1>
        {st ? (
          <Pill tone={st.tone} dot pulse={c?.state === 'starting'}>
            {st.label}
          </Pill>
        ) : null}
        {tab === 'screen' && running && c.viewUrl ? (
          <span className="hidden items-center gap-1.5 text-[12.5px] text-muted-foreground xl:flex">
            <MousePointerClick className="size-3.5" /> Click and type right in the view. You and the assistants share it.
          </span>
        ) : null}
      </PageHeader>

      <Tabs value={tab} onChange={pick} />

      {takeover ? (
        <div className="mx-3 mb-2 flex flex-col gap-2 rounded-2xl border border-brand/30 bg-brand-soft/70 px-4 py-3 sm:mx-4 sm:flex-row sm:items-center">
          <Hand className="size-[18px] shrink-0 text-brand" strokeWidth={1.75} />
          <p className="min-w-0 flex-1 text-[14px]">
            <span className="font-medium">{who} needs your hands:</span> <span className="text-muted-foreground">{takeover.reason}</span>
          </p>
          <Link
            to="/takeover/$token"
            params={{ token: takeoverToken(takeover.url, takeover.id) }}
            className={buttonVariants({ variant: 'brand', size: 'sm' })}
          >
            Take over
          </Link>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 px-3 pb-3 sm:px-4 sm:pb-4" role="tabpanel" id={PANEL_ID} aria-labelledby={tabId(tab)}>
        <Suspense fallback={<PanelLoading />}>
          {tab === 'screen' ? (
            <div className={cn('relative h-full overflow-hidden rounded-2xl border shadow-soft', running && c.viewUrl ? 'bg-[#101010]' : 'bg-card')}>
              {computer.isLoading ? (
                <Skeleton className="h-full w-full rounded-none" />
              ) : running && c.viewUrl ? (
                <iframe
                  key={frameKey}
                  src={c.viewUrl}
                  title="The assistants' computer"
                  className="absolute inset-0 size-full border-0"
                  allow="clipboard-read; clipboard-write; fullscreen; autoplay"
                />
              ) : running ? (
                <Empty icon={<Monitor />} title="No screen here" className="flex h-full flex-col items-center justify-center">
                  {NO_VIEW}
                </Empty>
              ) : (
                <ComputerOff status={c} error={computer.error} />
              )}
            </div>
          ) : null}
          {terminalOpened && running ? (
            <div className={cn('h-full', tab !== 'terminal' && 'hidden')}>
              <TerminalPanel active={tab === 'terminal'} />
            </div>
          ) : null}
          {tab === 'terminal' && !running ? (
            <div className="h-full overflow-hidden rounded-2xl border bg-card shadow-soft">
              {computer.isLoading ? <Skeleton className="h-full w-full rounded-none" /> : <ComputerOff status={c} error={computer.error} />}
            </div>
          ) : null}
          {tab === 'files' ? <FilesPanel initialPath={search.path} /> : null}
          {tab === 'health' ? <HealthPanel /> : null}
        </Suspense>
      </div>
      <Confirm
        open={!!leaving}
        onOpenChange={(o) => !o && setLeaving(null)}
        title="Discard your changes?"
        description={`What you typed in ${unsavedFile() ?? 'the file'} isn't saved yet.`}
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          const t = leaving
          setLeaving(null)
          setUnsaved(null)
          if (t) show(t)
        }}
      />
    </div>
  )
}

const PANEL_ID = 'computer-tabpanel'
const tabId = (t: ComputerTab) => `computer-tab-${t}`

/**
 * Screen · Terminal · Files · Health. Scrolls sideways on narrow phones. The ARIA tabs pattern: one
 * Tab stop (the selected tab), arrows / Home / End move between tabs and select them.
 */
function Tabs({ value, onChange }: { value: ComputerTab; onChange: (t: ComputerTab) => void }) {
  const list = useRef<HTMLDivElement>(null)
  const onKeyDown = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.value === value)
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1
    if (next < 0) return
    e.preventDefault()
    onChange(TABS[next].value)
    list.current?.querySelector<HTMLButtonElement>(`#${tabId(TABS[next].value)}`)?.focus()
  }
  return (
    <div className="shrink-0 overflow-x-auto px-3 pb-2.5 scrollbar-none sm:px-4">
      <div ref={list} role="tablist" aria-label="Computer" className="inline-flex rounded-full bg-muted p-1" onKeyDown={onKeyDown}>
        {TABS.map((t) => {
          const active = t.value === value
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              id={tabId(t.value)}
              aria-selected={active}
              aria-controls={PANEL_ID}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(t.value)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-3.5',
                active ? 'bg-card text-foreground shadow-soft' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t.icon}
              {t.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function PanelLoading() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <Spinner />
    </div>
  )
}
