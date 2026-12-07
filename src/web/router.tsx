import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Navigate, Outlet, redirect } from '@tanstack/react-router'
import type { ComputerTab } from '@shared/types'
import { AppShell } from './components/shell/app-shell'
import { PageError } from './components/shell/page-error'
import { UnsavedGuard } from './components/shell/unsaved-guard'
import { IndexRedirect } from './routes/index-redirect'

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

// the old step-by-step onboarding: making an assistant is now always the chat-first flow
const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/welcome',
  beforeLoad: () => {
    throw redirect({ to: '/new', replace: true })
  },
})

/** Step 1: pick a brain (makes a draft) */
const newAgentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/new',
  component: lazyRouteComponent(() => import('./routes/new-assistant'), 'NewAssistantPage'),
})

/** Then: chat with the draft on one side, its live profile on the other */
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/new/$agentId',
  component: lazyRouteComponent(() => import('./routes/setup'), 'SetupPage'),
})

const takeoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/takeover/$token',
  component: lazyRouteComponent(() => import('./routes/takeover'), 'TakeoverPage'),
})

const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: 'shell', component: AppShell })

const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug',
  component: lazyRouteComponent(() => import('./routes/chat'), 'ChatPage'),
})

const agentSettingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/a/$slug/settings',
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

const routeTree = rootRoute.addChildren([
  indexRoute,
  welcomeRoute,
  newAgentRoute,
  setupRoute,
  takeoverRoute,
  shellRoute.addChildren([chatRoute, agentSettingsRoute, taskRoute, connectorsRoute, connectorRoute, computerRoute, settingsRoute]),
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
