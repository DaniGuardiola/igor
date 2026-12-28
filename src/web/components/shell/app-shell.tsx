import { useCanGoBack, useRouter, Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { humanError } from '@client/api'
import { cn } from '@client/format'
import { useUnsent } from '@client/use-thread'
import { hangUp } from '@client/call'
import { useAgents } from '@client/queries'
import { CallElsewhere } from '@screens/chat/call-bar'
import { useAgentSlug } from '@web/lib/attention'
import { isMac, useDesktopCommand } from '@web/lib/desktop'
import { isPhoneApp } from '@web/lib/phone'
import { readLocal, writeLocal } from '@web/lib/storage'
import { Sheet } from '../ui/dialog'
import { LoadError } from '../ui/misc'
import { Button } from '../ui/button'
import { Announcer } from './announcer'
import { focusTitle, ShellContext, useShell } from './context'
import { MenuButton, NavContent } from './nav'
import { Palette } from './palette'
import { Reconnecting } from './reconnecting'

const SIDEBAR_KEY = 'igor.sidebar'
/** where the app was opened: nothing to announce there */
let opened: string | null = location.pathname

export function AppShell() {
  const [navOpen, setNavOpen] = useState(false)
  // only the desktop app has a way to hide it
  const [sidebarHidden, setSidebarHidden] = useState(() => readLocal(SIDEBAR_KEY) === 'hidden')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const agents = useAgents()
  const navigate = useNavigate()
  const slug = useAgentSlug()
  useKnownAssistant(slug)
  useUnsent()

  // Close the mobile drawer on navigation.
  useEffect(() => setNavOpen(false), [pathname])

  // ⌘K on a Mac, Ctrl+K elsewhere; in the terminal, Ctrl+K cuts the line
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || e.shiftKey || e.altKey || !(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return
      if (!isMac && (e.target as Element).closest?.('.xterm')) return
      e.preventDefault()
      setPaletteOpen((o) => !o)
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
    else if (command === 'hang-up') hangUp()
    else return false
    return true
  })

  const openPalette = () => {
    setNavOpen(false)
    setPaletteOpen(true)
  }

  return (
    <ShellContext.Provider value={{ toggleNav, sidebarHidden, openPalette }}>
      <div className="flex h-dvh overflow-hidden bg-background">
        <aside data-sidebar={!sidebarHidden || undefined} className={cn('hidden w-68 shrink-0 flex-col border-r bg-sidebar', !sidebarHidden && 'lg:flex')}>
          <NavContent />
        </aside>
        <Sheet open={navOpen} onOpenChange={setNavOpen} side="left" title="Navigation">
          <NavContent />
        </Sheet>
        <main className="flex min-w-0 flex-1 flex-col">
          {slug && agents.error && !agents.data ? (
            <>
              <PageHeader>
                <span />
              </PageHeader>
              <LoadError text={humanError(agents.error)} onRetry={() => void agents.refetch()} loading={agents.isFetching} className="pt-24" />
            </>
          ) : (
            <Outlet />
          )}
        </main>
      </div>
      <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+4rem)] z-30 flex flex-col items-center gap-2 *:[[role=group]]:pointer-events-auto">
        <Reconnecting className={cn(!sidebarHidden && 'lg:hidden')} />
        <CallElsewhere onOpen={(slug) => void navigate({ to: '/a/$slug', params: { slug } })} />
      </div>
      <Palette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <Announcer />
    </ShellContext.Provider>
  )
}

/** An address of an assistant who isn't there goes to one who is. Before there's any, to making one. */
function useKnownAssistant(slug: string | null) {
  const navigate = useNavigate()
  const { data, isFetching } = useAgents()
  const nobody = data?.length === 0
  const known = !!slug && !!data?.some((a) => a.slug === slug || a.previousSlugs?.includes(slug))
  const unknown = !!slug && !!data && !known && !isFetching
  const before = useRef<string | null>(null)
  useEffect(() => {
    if (known) before.current = slug
  }, [known, slug])
  useEffect(() => {
    if (!unknown) return
    // one who was here until now was removed: no need to say so
    if (!nobody && before.current !== slug) toast('No assistant by that name')
    void navigate({ to: nobody ? '/new' : '/', replace: true, ignoreBlocker: true })
  }, [unknown, nobody, slug, navigate])
}

/** Page header: menu button on phones (or Back, on a page that is inside another), title, actions. `back`: the page it's inside,
    for when igor was opened right here; else Back is to where they came from. What scrolls goes away under it softly. */
export function PageHeader({ children, actions, back, className }: { children: ReactNode; actions?: ReactNode; back?: string; className?: string }) {
  const navigate = useNavigate()
  const { history } = useRouter()
  const canGoBack = useCanGoBack()
  const { sidebarHidden } = useShell()
  useEffect(() => {
    if (location.pathname === opened || document.activeElement?.matches('input, textarea, [contenteditable]')) return
    opened = null
    focusTitle()
  }, [])
  const toParent = () => (canGoBack ? history.back() : void navigate({ href: back, replace: true }))
  const goBack = back ? toParent : isPhoneApp ? () => location.assign('/') : undefined
  return (
    <header
      className={cn(
        'relative z-10 flex shrink-0 flex-col bg-background pt-safe after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3.5 after:bg-gradient-to-b after:from-background',
        className,
      )}
    >
      <div className="top-bar flex h-14 w-full items-center gap-2 px-2 sm:px-4">
        {isPhoneApp ? null : <MenuButton className={cn(!sidebarHidden && 'lg:hidden', back && 'max-lg:hidden')} />}
        {goBack ? (
          <Button variant="quiet" size="icon" aria-label="Back" onClick={goBack}>
            <ArrowLeft strokeWidth={1.75} />
          </Button>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">{children}</div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      <BackToFirstRun />
    </header>
  )
}

/** Looking around before there's any assistant: the way back. */
function BackToFirstRun() {
  const agents = useAgents()
  if (agents.data?.length !== 0) return null
  return (
    <div className="mb-2.5 flex w-full items-center border-y border-brand/15 bg-brand-soft px-3 py-1.5 sm:px-4">
      <Link to="/new" className="flex items-center gap-2 rounded text-[13.5px] font-medium text-brand-text outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
        <ArrowLeft className="size-4 shrink-0" /> Back to setting up your first assistant
      </Link>
    </div>
  )
}
