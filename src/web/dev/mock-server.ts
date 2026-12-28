// Mock igor API for developing and screenshotting the web app without the real server.
// Follows src/shared/api.ts. Run: bun src/web/dev/mock-server.ts  (PORT=7499 by default)
// then: IGOR_API=http://127.0.0.1:7499 bun dev:web
//
// POST /__mock/scenario/onboarding|normal resets the state. "onboarding" (MOCK_SCENARIO=onboarding) starts
// fresh: no assistants, no owner profile, no Matrix accounts, nobody signed in, connectors off, and the
// computer being set up (about 40 s; POST /__mock/computer/failed or /on ends it), so it starts at /new.
//
// Things that happen by themselves (POST, each is described where it is):
//   /__mock/approval/:threadId[?money=1] · /__mock/takeover/:agentId · /__mock/unread/:agentId · /__mock/run/:threadId ·
//   /__mock/due/:id ·
//   /__mock/remember[?path=…&text=…] · /__mock/offline?s=20 · /__mock/elsewhere/on · /__mock/computer/:state
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { PHONE_HEADER } from '../../shared/api'
import { agentRoutes, resetAgents } from './mock/agents'
import { approvalRoutes, resetApprovals } from './mock/approvals'
import { brainRoutes, resetBrains } from './mock/brains'
import { computerRoutes, resetComputer } from './mock/computer'
import { connectorRoutes, resetConnectors } from './mock/connectors'
import { fileRoutes, resetFiles } from './mock/files'
import { matrixRoutes, resetMatrix } from './mock/matrix'
import { memoryRoutes, resetMemory } from './mock/memory'
import { planRoutes, resetPlans } from './mock/plans'
import { isPhone, resetSettings, settingsRoutes } from './mock/settings'
import { appEvent, appListeners, eventStream, goAway, isAway, PORT, SPEED } from './mock/state'
import { resetTasks, taskRoutes } from './mock/tasks'
import { resetThreads, threadRoutes } from './mock/threads'
import { voiceRoutes } from './mock/voice'
import { registerBackupsMock, resetBackupsMock } from './mock-backups'
import { attachMockTerminal } from './mock-computer'

const RESETS = [resetThreads, resetTasks, resetAgents, resetSettings, resetMemory, resetApprovals, resetFiles, resetPlans, resetConnectors, resetMatrix, resetBrains, resetComputer, resetBackupsMock]
const ROUTES = [agentRoutes, settingsRoutes, threadRoutes, taskRoutes, planRoutes, approvalRoutes, fileRoutes, connectorRoutes, brainRoutes, matrixRoutes, computerRoutes, memoryRoutes, voiceRoutes]

function reset(scenario: string) {
  for (const r of RESETS) r(scenario === 'onboarding')
}
reset(process.env.MOCK_SCENARIO ?? 'normal')

const app = new Hono()

/** igor is gone for a while: POST /__mock/offline?s=20 drops the streams and answers 502 that long (s=0: back at once) */
app.post('/__mock/offline', (c) => {
  goAway(Number(c.req.query('s') ?? 20))
  return c.json({ ok: true })
})
app.use('*', async (c, next) => (isAway() && !c.req.path.startsWith('/__mock/') ? c.text('Bad gateway', 502) : next()))
app.post('/__mock/scenario/:name', (c) => {
  reset(c.req.param('name'))
  for (const type of ['brains.changed', 'agents.changed', 'computer.changed', 'connectors.changed', 'profile.changed']) appEvent({ type })
  return c.json({ ok: true })
})
// a phone that was taken off the list hears it the next time it asks for anything
app.use('/api/*', async (c, next) => {
  const phone = c.req.header(PHONE_HEADER)
  return phone && !isPhone(phone) ? c.json({ error: 'This phone was removed from igor.', code: 'removed' }, 401) : next()
})
app.get('/api/health', (c) => c.json({ ok: true }))
for (const routes of ROUTES) routes(app)
registerBackupsMock(app, { speed: SPEED, changed: () => appEvent({ type: 'backups.changed' }), restored: () => reset('normal') })
app.get('/api/events', (c) =>
  eventStream(c, (send) => {
    const l = (ev: unknown) => send({ event: 'message', data: JSON.stringify(ev) })
    send({ event: 'ready', data: '{}' })
    appListeners.add(l)
    return () => appListeners.delete(l)
  }),
)

const server = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () => {
  console.log(`mock igor API on http://127.0.0.1:${PORT}`)
})
attachMockTerminal(server as unknown as import('node:http').Server)
