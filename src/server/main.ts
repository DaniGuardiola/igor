import { ensureHome, IS_DEV, paths, settings } from './config'
import { openDb } from './db'
import { logger } from './log'
import type { Services } from './services'
import { createAgents } from './agents/agents'
import { createThreads } from './threads/threads'
import { createConversation } from './threads/conversation'
import { createBrains } from './brains/brains'
import { createTools } from './tools/registry'
import { createApprovals } from './tools/approvals'
import { igorTools } from './tools/igor-tools'
import { schedulerToolsFor } from './tools/providers'
import { createConnectors } from './connectors/connectors'
import { createComputer } from './computer/computer'
import { createScheduler } from './scheduler/scheduler'
import { createMatrix } from './channels/matrix/matrix'
import { createTranscription } from './transcription'
import { startHttp } from './http/server'
import { startLocalView } from './http/view'
import { localUrl, openBrowser } from './open'
import { bus } from './bus'

const log = logger('main')

/**
 * Wiring rule: every factory gets the shared `s` object. It is filled in completely before any
 * `start()` runs, so modules may reference other services lazily (inside methods), never at
 * construction time.
 */
async function main() {
  ensureHome()
  openDb()
  const s = {} as Services
  s.threads = createThreads(s)
  s.agents = createAgents(s)
  s.brains = createBrains(s)
  s.approvals = createApprovals(s)
  s.tools = createTools(s)
  s.conversation = createConversation(s)
  s.connectors = createConnectors(s)
  s.computer = createComputer(s)
  s.scheduler = createScheduler(s)
  s.matrix = createMatrix(s)
  s.transcription = createTranscription(s)

  // tool providers (order = order shown to the model)
  s.tools.addProvider('igor', (agent) => igorTools(s, agent))
  s.tools.addProvider('scheduler', schedulerToolsFor(s))
  s.tools.addProvider('computer', (agent) => s.computer.tools(agent))
  s.tools.addProvider('connectors', (agent) => s.connectors.tools(agent.connectors))

  const server = await startHttp(s, settings().port)
  const view = await startLocalView(s, settings().computer.viewPort)
  await s.connectors.start()
  s.scheduler.start()
  s.computer.start().catch((e) => log.warn('computer did not start', e))
  s.matrix.start().catch((e) => log.error('matrix failed to start', e))
  // a draft whose brain wasn't ready says hello as soon as it is (and any left waiting from before a restart)
  bus.on((e) => {
    if (e.type === 'brains.changed') void s.agents.greetDrafts().catch((err) => log.warn('could not greet drafts', err))
  })
  void s.agents.greetDrafts().catch((err) => log.warn('could not greet drafts', err))
  log.info(`igor is up: run "pnpm open" to open it (${localUrl()})`)
  // the first time, in a terminal: straight to the setup
  if (process.stdout.isTTY && !IS_DEV && process.platform === 'darwin' && !process.env.SSH_CONNECTION && !s.agents.list().some((a) => !a.setup) && (await openBrowser()))
    log.info('opened igor in your browser')

  let stopping = false
  const stop = async (sig: string) => {
    if (stopping) return
    stopping = true
    log.info(`stopping (${sig})`)
    const force = setTimeout(() => process.exit(1), 15_000)
    force.unref()
    // scheduler first: a schedule or watch fired while the conversation shuts down would be marked
    // done and then dropped; stopped now, due ones fire after the restart and batches stay saved
    try {
      s.scheduler.stop()
    } catch (e) {
      log.warn('scheduler did not stop cleanly', e)
    }
    await Promise.allSettled([s.matrix.stop(), s.conversation.shutdown(), s.connectors.stop(), s.computer.stop(), s.brains.stop()])
    for (const srv of [server, view]) {
      srv?.closeAllConnections()
      srv?.close()
    }
    process.exit(0)
  }
  process.on('SIGINT', () => void stop('SIGINT'))
  process.on('SIGTERM', () => void stop('SIGTERM'))
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', e))
  process.on('uncaughtException', (e) => log.error('uncaught exception', e))
}

main().catch((e) => {
  if (e?.code === 'EADDRINUSE') {
    log.error(`port ${settings().port} is in use. Is igor already running? "pnpm open" opens it. If something else has the port, set another "port" in ${paths.settings}`)
  } else log.error('fatal', e)
  process.exit(1)
})
