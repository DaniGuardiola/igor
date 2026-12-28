import type { Server } from 'node:http'
import { repairLinks } from '../service/command'
import { appBundle, COMMAND, VERSION } from '../service/install'
import { forget, unload } from '../service/launchd'
import { announce, unannounce } from '../service/local'
import { lockHome } from '../service/lock'
import { keepDefinition } from '../service/service'
import { turnOffComputer } from './computer/off'
import { ensureHome, IS_APP, IS_DEV, IS_SERVICE, paths, rereadSettings, settings, settingsProblem } from './config'
import { NewerDataError, openDb } from './db'
import { browser } from './open-browser'
import { localAddress, signInLink } from './http/sign-in-link'
import { logger, trimLog } from './log'
import { isTaken, separatePorts, settlePorts } from './ports'
import { handOver, lookForUpdates, watchFiles } from './replaced'
import type { Services } from './services'
import { createBackups } from './backups/backups'
import { finishRestore } from './backups/restore'
import { createAgents } from './agents/agents'
import { createThreads } from './threads/threads'
import { createConversation } from './threads/conversation'
import { createBrains } from './brains/brains'
import { createTools } from './tools/registry'
import { createApprovals } from './tools/approvals'
import { igorTools } from './tools/igor-tools'
import { createConnectors } from './connectors/connectors'
import { createComputer } from './computer/computer'
import { createScheduler } from './scheduler/scheduler'
import { createMatrix } from './channels/matrix/matrix'
import { createTranscription } from './transcription'
import { createVoice } from './voice/voice'
import { startHttp } from './http/server'
import { startLocalView } from './http/view'
import { startSignInReminders } from './brains/sign-in-reminder'
import { bus } from './bus'
import { startPush } from './push'

const log = logger('main')

/**
 * Wiring rule: every factory gets the shared `s` object. It is filled in completely before any
 * `start()` runs, so modules may reference other services lazily (inside methods), never at
 * construction time.
 */
async function main() {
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
  s.voice = createVoice(s)
  s.backups = createBackups(s)

  // tool providers (order = order shown to the model)
  s.tools.addProvider('igor', (agent) => igorTools(s, agent))
  s.tools.addProvider('scheduler', (agent) => s.scheduler.tools(agent))
  s.tools.addProvider('computer', (agent) => s.computer.tools(agent))
  s.tools.addProvider('connectors', (agent) => s.connectors.tools(agent.connectors))

  let http: Server[] = []
  s.stop = createStop(s, () => http)
  process.on('SIGINT', () => s.stop({ computer: false }))
  process.on('SIGTERM', () => s.stop({ computer: false }))

  const server = await startHttp(s, settings().port)
  const view = await startLocalView(s, settings().computer.viewPort)
  http = view ? [server, view] : [server]
  announce(settings().port)
  await s.connectors.start()
  s.scheduler.start()
  s.computer.start().catch((e) => log.warn('computer did not start', e))
  s.brains.harness?.start()
  s.matrix.start().catch((e) => log.error('matrix failed to start', e))
  // one whose brain wasn't ready says hello as soon as it is (and any left waiting from before a restart)
  const hellos = () => void s.agents.sayHellos().catch((err) => log.warn('could not say hello', err))
  bus.on((e) => {
    if (e.type === 'brains.changed') hellos()
  })
  hellos()
  // a sign-in that ends by itself is said in a chat before it does
  startSignInReminders(s)
  startPush(s)
  s.backups.start()
  s.voice.start()
  const version = [VERSION.version, VERSION.build && `(${VERSION.build}, ${VERSION.commit})`].filter(Boolean).join(' ')
  log.info(`igor ${version} is up on ${localAddress()}${IS_SERVICE ? '' : `. "${COMMAND} open" opens it`}`)
  if (IS_SERVICE) background(s)
  // the first time, in a terminal: straight to the setup
  else if (process.stdout.isTTY && !IS_DEV && process.platform === 'darwin' && !process.env.SSH_CONNECTION && !s.agents.list().length && (await browser.open(signInLink())))
    log.info('opened igor in your browser')

  setInterval(() => trimLog(), 60 * 60_000).unref()
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', e))
  process.on('uncaughtException', (e) => log.error('uncaught exception', e))
}

/** Put everything down properly, then end. Once: a second call changes nothing. */
function createStop(s: Services, http: () => Server[]) {
  let stopping = false
  return async (o: { computer: boolean; restart?: boolean }) => {
    if (stopping) return
    stopping = true
    log.info(o.computer ? 'stopping, and turning the computer off' : 'stopping')
    setTimeout(() => process.exit(1), o.computer ? 90_000 : 15_000).unref()
    // scheduler first: a schedule or watch fired while the conversation shuts down would be marked
    // done and then dropped; stopped now, due ones fire after the restart and batches stay saved
    try {
      s.scheduler.stop()
    } catch (e) {
      log.warn('scheduler did not stop cleanly', e)
    }
    await Promise.allSettled([s.voice.stop(), s.matrix.stop(), s.conversation.shutdown(), s.connectors.stop(), s.computer.stop({ vm: o.computer }), s.brains.stop()])
    for (const srv of http()) {
      srv.closeAllConnections()
      srv.close()
    }
    unannounce()
    process.exit(o.restart ? EXIT_RESTART : 0)
  }
}

/** The system runs igor: what it needs to find at the next login is in place, and igor follows its own files. */
function background(s: Services) {
  try {
    keepDefinition()
    repairLinks()
  } catch (e) {
    log.warn("couldn't write down how igor starts at login", e)
  }
  if (!IS_APP) return
  const bundle = appBundle()
  if (bundle) lookForUpdates(bundle)
  let handedOver = false
  const isBusy = () => s.conversation.anyRunning() || s.voice.busy() || s.computer.busy() !== null
  watchFiles({
    updated() {
      if (isBusy()) return
      log.info('igor was updated: starting again')
      s.stop({ computer: false, restart: true })
    },
    moved(to) {
      if (isBusy() || handedOver) return
      handedOver = true
      handOver(to)
    },
    gone() {
      log.info('igor was deleted: stopping, and turning the computer off')
      forget()
      // first, so that nothing starts it again. Without the app there is no colima, and without igor's folder nothing
      // that says which VM is igor's: turnOffComputer manages without either
      void s.computer
        .stop({ vm: true })
        .catch((e) => log.warn('the computer did not stop', e))
        .then(turnOffComputer)
        .then((off) => off || log.error("the computer isn't turning off"))
        .finally(unload)
    },
  })
}

/** any end but 0 makes the system start igor again */
const EXIT_RESTART = 75
const EXIT_TAKEN = 3
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * One server per home, and on a port of its own. In the background igor waits for both and says why; in a
 * terminal somebody is there to read it.
 */
async function claim() {
  const hold = async (ready: () => boolean | Promise<boolean>, problem: () => string) => {
    // the igor before this one may still be stopping
    for (let i = 0; i < 20; i++, await sleep(500)) if (await ready()) return
    log.error(problem())
    if (!IS_SERVICE) process.exit(EXIT_TAKEN)
    if (lockHome()) announce(settings().port, problem())
    while (!(await ready())) await sleep(2_000)
  }
  await hold(lockHome, () => `igor is already running on this ${process.platform === 'darwin' ? 'Mac' : 'computer'}. "${COMMAND} open" opens it.`)
  if (finishRestore()) log.info(`restored a backup; what was here before is in ${paths.beforeRestore}`)
  await hold(
    () => !settingsProblem(),
    () => settingsProblem() ?? '',
  )
  const free = async () => {
    rereadSettings()
    if (IS_SERVICE) return settlePorts()
    await separatePorts()
    return !(await isTaken(settings().port))
  }
  await hold(free, () => `Another program uses port ${settings().port}, which is igor’s. Quit that program, or choose another "port" in ${paths.settings}.`)
}

ensureHome()
trimLog()
await claim()
main().catch((e) => {
  if (!(e instanceof NewerDataError)) {
    log.error('igor could not start', e)
    process.exit(1)
  }
  log.error(e.message)
  if (!IS_SERVICE) process.exit(EXIT_TAKEN)
  // starting again doesn't help, only another igor does: stay, to say so
  announce(settings().port, e.message)
  setInterval(() => {}, 60_000)
  if (IS_APP) watchFiles({ updated: () => process.exit(EXIT_RESTART), moved: handOver, gone: () => (forget(), unload()) })
})
