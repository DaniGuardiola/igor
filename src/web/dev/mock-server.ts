// Mock igor API for developing and screenshotting the web app without the real server.
// Follows src/shared/api.ts. Run: bun src/web/dev/mock-server.ts  (PORT=7499 by default)
// then: IGOR_API=http://127.0.0.1:7499 bun dev:web
//
// POST /__mock/scenario/onboarding|normal resets the state. "onboarding" (MOCK_SCENARIO=onboarding) starts
// fresh: no assistants, no owner profile, no Matrix accounts, nobody signed in, connectors off, and the
// computer being set up (about 40 s; POST /__mock/computer/failed or /on ends it), so it starts at /new.
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { agentRoutes, resetAgents } from './mock/agents'
import { approvalRoutes, resetApprovals } from './mock/approvals'
import { brainRoutes, resetBrains } from './mock/brains'
import { computerRoutes, resetComputer } from './mock/computer'
import { connectorRoutes, resetConnectors } from './mock/connectors'
import { fileRoutes, resetFiles } from './mock/files'
import { matrixRoutes, resetMatrix } from './mock/matrix'
import { memoryRoutes, resetMemory } from './mock/memory'
import { planRoutes, resetPlans } from './mock/plans'
import { resetSettings, settingsRoutes } from './mock/settings'
import { appEvent, appListeners, PORT, SPEED } from './mock/state'
import { resetThreads, threadRoutes } from './mock/threads'
import { registerBackupsMock, resetBackupsMock } from './mock-backups'
import { attachMockTerminal } from './mock-computer'

const RESETS = [resetThreads, resetAgents, resetSettings, resetMemory, resetApprovals, resetFiles, resetPlans, resetConnectors, resetMatrix, resetBrains, resetComputer, resetBackupsMock]
const ROUTES = [agentRoutes, settingsRoutes, threadRoutes, planRoutes, approvalRoutes, fileRoutes, connectorRoutes, brainRoutes, matrixRoutes, computerRoutes, memoryRoutes]

function reset(scenario: string) {
  for (const r of RESETS) r(scenario === 'onboarding')
}
reset(process.env.MOCK_SCENARIO ?? 'normal')

const app = new Hono()

app.post('/__mock/scenario/:name', (c) => {
  reset(c.req.param('name'))
  for (const type of ['brains.changed', 'agents.changed', 'computer.changed', 'connectors.changed', 'profile.changed']) appEvent({ type })
  return c.json({ ok: true })
})
for (const routes of ROUTES) routes(app)
registerBackupsMock(app, { speed: SPEED, changed: () => appEvent({ type: 'backups.changed' }), restored: () => reset('normal') })
app.get('/api/events', (c) =>
  streamSSE(c, async (stream) => {
    const queue: unknown[] = []
    let wake: (() => void) | null = null
    const l = (ev: unknown) => {
      queue.push(ev)
      wake?.()
    }
    appListeners.add(l)
    stream.onAbort(() => {
      appListeners.delete(l)
      wake?.()
    })
    while (!stream.aborted) {
      while (queue.length) await stream.writeSSE({ event: 'message', data: JSON.stringify(queue.shift()) })
      await new Promise<void>((r) => {
        wake = r
        setTimeout(r, 20_000)
      })
      wake = null
      if (!queue.length && !stream.aborted) await stream.writeSSE({ event: 'ping', data: '{}' })
    }
    appListeners.delete(l)
  }),
)

const server = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () => {
  console.log(`mock igor API on http://127.0.0.1:${PORT}`)
})
attachMockTerminal(server as unknown as import('node:http').Server)
