import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Navigate, Outlet, redirect } from '@tanstack/react-router'
import type { ComputerTab } from '@shared/types'
import { AppShell } from './components/shell/app-shell'
import { PageError } from './components/shell/page-error'
import { PageTitle } from './components/shell/page-title'
import { Ringing } from './components/shell/ring'
import { UnsavedGuard } from './components/shell/unsaved-guard'
import { firstRunSearch } from '@client/first-run'
import { IndexRedirect } from './routes/index-redirect'
import { WelcomePage } from './routes/welcome'
import { MissingPart } from './lib/stale'
import { COMPUTER_TAB, readLocal } from './lib/storage'

/** A page that's loaded when it's needed, or before (loadAllPages). That it can't be loaded is PageError's to handle: the router would just load the whole app again. */
const page = <T extends Record<string, any>, K extends keyof T>(load: () => Promise<T>, name: K) =>
  lazyRouteComponent(
    () =>
      load().catch((e: unknown) => {
        throw new MissingPart('A part of igor couldn’t be loaded', { cause: e })
      }),
    name,
  )

const rootRoute = createRootRoute({
  component: () => (
    <>
      <PageTitle />
      <Outlet />
      <UnsavedGuard />
      <Ringing />
    </>
  ),
  notFoundComponent: () => <Navigate to="/" replace />,
})

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: IndexRedirect })

const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/welcome',
  component: WelcomePage,
})

/** A new assistant; the first one comes after the rest of the first run, one step at a time */
const newAgentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/new',
  validateSearch: firstRunSearch,
  component: page(() => import('./routes/new-assistant'), 'NewAssistantPage'),
})

/** Also before there is any assistant: a new Mac that gets the old one's igor */
const restoreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/restore',
  component: page(() => import('./routes/restore'), 'RestorePage'),
})

const takeoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/takeover/$token',
  component: page(() => import('./routes/takeover'), 'TakeoverPage'),
})

const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: 'shell', component: AppShell })

const PANELS = ['background', 'later', 'todos'] as const
export type PanelTab = (typeof PANELS)[number]

const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug',
  // ?panel=later&open=<id> opens the panel beside the chat, at one thing in it; ?m=<id> goes to a message
  validateSearch: (s: Record<string, unknown>): { panel?: PanelTab; open?: string; m?: string } => ({
    ...((PANELS as readonly unknown[]).includes(s.panel) ? { panel: s.panel as PanelTab } : {}),
    ...(typeof s.open === 'string' && s.open ? { open: s.open } : {}),
    ...(typeof s.m === 'string' && s.m ? { m: s.m } : {}),
  }),
  component: page(() => import('./routes/chat'), 'ChatPage'),
})

const agentSettingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/settings',
  component: page(() => import('./routes/agent-settings'), 'AgentSettingsPage'),
})

const agentSettingsSectionRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/settings/$section',
  // /memory?note=<path>: one note
  validateSearch: (s: Record<string, unknown>): { note?: string } => (typeof s.note === 'string' && s.note ? { note: s.note } : {}),
  component: page(() => import('./routes/agent-settings'), 'AgentSettingsPage'),
})

const taskRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/t/$threadId',
  component: page(() => import('./routes/task'), 'TaskPage'),
})

const pluginsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/plugins',
  // ?q= is looked for (action cards link here); ?add=1: one of the owner's own, which the phone app has no page for
  validateSearch: (s: Record<string, unknown>): { q?: string; add?: 1 } => ({ ...(s.q ? { q: String(s.q) } : {}), ...(s.add ? { add: 1 } : {}) }),
  component: page(() => import('./routes/plugins'), 'PluginsPage'),
})

const pluginRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/plugins/$id',
  // ?edit=1: how igor reaches one of the owner's own, which the phone app has no page for
  validateSearch: (s: Record<string, unknown>): { edit?: 1 } => (s.edit ? { edit: 1 } : {}),
  component: page(() => import('./routes/plugin'), 'PluginPage'),
})

// bookmarks, and links in old messages
const connectorsRoute = createRoute({ getParentRoute: () => shellRoute, path: '/connectors', beforeLoad: () => redirect({ to: '/plugins', throw: true }) })
const connectorRoute = createRoute({ getParentRoute: () => shellRoute, path: '/connectors/$id', beforeLoad: ({ params }) => redirect({ to: '/plugins/$id', params, throw: true }) })

const COMPUTER_TABS = ['screen', 'terminal', 'files', 'health'] as const satisfies readonly ComputerTab[]
const isComputerTab = (t: unknown): t is ComputerTab => (COMPUTER_TABS as readonly unknown[]).includes(t)

const computerRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/computer',
  // ?tab=files&path=shared/USER.md opens a file (file chips, links from chat), &history=1 what it was
  validateSearch: (s: Record<string, unknown>): { tab?: ComputerTab; path?: string; history?: 1 } => ({
    ...(isComputerTab(s.tab) ? { tab: s.tab } : {}),
    ...(typeof s.path === 'string' && s.path ? { path: s.path } : {}),
    ...(s.history ? { history: 1 } : {}),
  }),
  // the last one used, in the address from then on: another window may go to another one
  beforeLoad: ({ search }) => {
    if (search.tab) return
    const last = readLocal(COMPUTER_TAB)
    throw redirect({ to: '/computer', search: { ...search, tab: isComputerTab(last) ? last : 'screen' }, replace: true })
  },
  component: page(() => import('./routes/computer'), 'ComputerPage'),
})

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  component: page(() => import('./routes/settings'), 'SettingsPage'),
})

const settingsSectionRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings/$section',
  component: page(() => import('./routes/settings'), 'SettingsPage'),
})

const routeTree = rootRoute.addChildren([
  indexRoute,
  welcomeRoute,
  newAgentRoute,
  restoreRoute,
  takeoverRoute,
  shellRoute.addChildren([
    chatRoute,
    agentSettingsRoute,
    agentSettingsSectionRoute,
    taskRoute,
    pluginsRoute,
    pluginRoute,
    connectorsRoute,
    connectorRoute,
    computerRoute,
    settingsRoute,
    settingsSectionRoute,
  ]),
])

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultErrorComponent: PageError,
  defaultPendingMs: 400,
  scrollRestoration: false,
})

/** Every page's code, once there's nothing better to do: then they also open while igor can't be reached. */
export async function loadAllPages() {
  const parts = [() => import('./components/computer/terminal-panel'), () => import('./components/computer/files-panel'), () => import('./components/computer/health-panel')]
  await Promise.allSettled([...Object.values(router.routesById).map((route) => router.loadRouteChunk(route)), ...parts.map((load) => load())])
}

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
