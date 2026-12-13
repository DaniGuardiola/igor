import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Navigate, Outlet, redirect } from '@tanstack/react-router'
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
  component: lazyRouteComponent(() => import('./routes/agent-settings'), 'AgentSettingsPage'),
})

const taskRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/t/$threadId',
  component: lazyRouteComponent(() => import('./routes/task'), 'TaskPage'),
})

const pluginsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/plugins',
  // ?add=1 asks for one of the owner's own (action cards link here)
  validateSearch: (s: Record<string, unknown>): { add?: 1 } => (s.add ? { add: 1 } : {}),
  component: lazyRouteComponent(() => import('./routes/plugins'), 'PluginsPage'),
})

const pluginRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/plugins/$id',
  component: lazyRouteComponent(() => import('./routes/plugin'), 'PluginPage'),
})

// bookmarks, and links in old messages
const connectorsRoute = createRoute({ getParentRoute: () => shellRoute, path: '/connectors', beforeLoad: () => redirect({ to: '/plugins', throw: true }) })
const connectorRoute = createRoute({ getParentRoute: () => shellRoute, path: '/connectors/$id', beforeLoad: ({ params }) => redirect({ to: '/plugins/$id', params, throw: true }) })

const COMPUTER_TABS = ['screen', 'terminal', 'files', 'health'] as const satisfies readonly ComputerTab[]

const computerRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/computer',
  // ?tab=files&path=shared/USER.md opens a file (file chips, links from chat); no tab = the last one used
  validateSearch: (s: Record<string, unknown>): { tab?: ComputerTab; path?: string } => ({
    ...(typeof s.tab === 'string' && (COMPUTER_TABS as readonly string[]).includes(s.tab) ? { tab: s.tab as ComputerTab } : {}),
    ...(typeof s.path === 'string' && s.path ? { path: s.path } : {}),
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

const backupsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings/backups',
  component: lazyRouteComponent(() => import('./routes/backups'), 'BackupsPage'),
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
    backupsRoute,
  ]),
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
