import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Navigate, Outlet } from '@tanstack/react-router'
import type { ComputerTab } from '@shared/types'
import { AppShell } from './components/shell/app-shell'
import { PageError } from './components/shell/page-error'
import { UnsavedGuard } from './components/shell/unsaved-guard'
import { firstRunSearch } from '@client/first-run'
import { IndexRedirect } from './routes/index-redirect'
import { WelcomePage } from './routes/welcome'

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <UnsavedGuard />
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
  component: lazyRouteComponent(() => import('./routes/new-assistant'), 'NewAssistantPage'),
})

/** Also before there is any assistant: a new Mac that gets the old one's igor */
const restoreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/restore',
  component: lazyRouteComponent(() => import('./routes/restore'), 'RestorePage'),
})

const takeoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/takeover/$token',
  component: lazyRouteComponent(() => import('./routes/takeover'), 'TakeoverPage'),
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
  component: lazyRouteComponent(() => import('./routes/chat'), 'ChatPage'),
})

const agentSettingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/settings',
  component: lazyRouteComponent(() => import('./routes/agent-settings'), 'AgentSettingsPage'),
})

const agentSettingsSectionRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/settings/$section',
  // /memory?note=<path>: one note
  validateSearch: (s: Record<string, unknown>): { note?: string } => (typeof s.note === 'string' && s.note ? { note: s.note } : {}),
  component: lazyRouteComponent(() => import('./routes/agent-settings'), 'AgentSettingsPage'),
})

const taskRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/t/$threadId',
  component: lazyRouteComponent(() => import('./routes/task'), 'TaskPage'),
})

const connectorsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/connectors',
  // ?add=1 opens "Add a connector" (action cards link here)
  validateSearch: (s: Record<string, unknown>): { add?: 1 } => (s.add ? { add: 1 } : {}),
  component: lazyRouteComponent(() => import('./routes/connectors'), 'ConnectorsPage'),
})

const connectorRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/connectors/$id',
  component: lazyRouteComponent(() => import('./routes/connector'), 'ConnectorPage'),
})

const COMPUTER_TABS = ['screen', 'terminal', 'files', 'health'] as const satisfies readonly ComputerTab[]

const computerRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/computer',
  // ?tab=files&path=shared/USER.md opens a file (file chips, links from chat), &history=1 what it was; no tab = the last one used
  validateSearch: (s: Record<string, unknown>): { tab?: ComputerTab; path?: string; history?: 1 } => ({
    ...(typeof s.tab === 'string' && (COMPUTER_TABS as readonly string[]).includes(s.tab) ? { tab: s.tab as ComputerTab } : {}),
    ...(typeof s.path === 'string' && s.path ? { path: s.path } : {}),
    ...(s.history ? { history: 1 } : {}),
  }),
  component: lazyRouteComponent(() => import('./routes/computer'), 'ComputerPage'),
})

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  component: lazyRouteComponent(() => import('./routes/settings'), 'SettingsPage'),
})

const settingsSectionRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings/$section',
  component: lazyRouteComponent(() => import('./routes/settings'), 'SettingsPage'),
})

const routeTree = rootRoute.addChildren([
  indexRoute,
  welcomeRoute,
  newAgentRoute,
  restoreRoute,
  takeoverRoute,
  shellRoute.addChildren([chatRoute, agentSettingsRoute, agentSettingsSectionRoute, taskRoute, connectorsRoute, connectorRoute, computerRoute, settingsRoute, settingsSectionRoute]),
])

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultErrorComponent: PageError,
  defaultPendingMs: 400,
  scrollRestoration: false,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
