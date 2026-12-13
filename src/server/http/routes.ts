// The REST + SSE API (see src/shared/api.ts for the route table). Thin: every route delegates.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { bus } from '../bus'
import type { Services, SetupService } from '../services'
import { computerPanelRoutes } from './computer-api'
import { agentRoutes } from './routes/agents'
import { approvalRoutes } from './routes/approvals'
import { backupRoutes } from './routes/backups'
import { brainRoutes } from './routes/brains'
import { computerRoutes } from './routes/computer'
import { connectorRoutes } from './routes/connectors'
import { fileRoutes } from './routes/files'
import { matrixRoutes } from './routes/matrix'
import { memoryRoutes } from './routes/memory'
import { phoneRoutes } from './routes/phones'
import { planRoutes } from './routes/plans'
import { profileRoutes } from './routes/profile'
import { searchRoutes } from './routes/search'
import { threadRoutes } from './routes/threads'
import { serviceRoutes } from './service-api'
import { frame, sseResponse } from './sse'

const ROUTES = [
  serviceRoutes,
  backupRoutes,
  profileRoutes,
  phoneRoutes,
  agentRoutes,
  threadRoutes,
  planRoutes,
  fileRoutes,
  approvalRoutes,
  searchRoutes,
  connectorRoutes,
  brainRoutes,
  matrixRoutes,
  computerPanelRoutes,
  computerRoutes,
  memoryRoutes,
]

/** these have a limit of their own */
const UPLOADS = new Set(['/api/files', '/api/transcribe', '/api/computer/files/upload'])
/** a little more than the largest there is: an assistant's picture */
const limit = bodyLimit({ maxSize: 10_000_000, onError: (c) => c.json({ error: 'That’s too much at once.' }, 413) })

export function apiRoutes(s: Services, setup: SetupService): Hono {
  const api = new Hono()
  api.use('*', (c, next) => (UPLOADS.has(c.req.path) ? next() : limit(c, next)))
  api.get('/health', (c) => c.json({ ok: true }))
  api.get('/setup', async (c) => c.json(await setup.state()))
  api.get('/events', (c) =>
    sseResponse(c.req.raw.signal, (sink) => {
      sink.write(frame({ type: 'ready' }, { event: 'ready' }))
      return bus.on((e) => sink.write(frame(e, { event: 'message' })))
    }),
  )
  for (const routes of ROUTES) routes(api, s)
  api.all('*', (c) => c.json({ error: 'No such API route.' }, 404))
  return api
}
