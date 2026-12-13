// igor's computer: one long-lived Docker container (Colima profile "igor") with an XFCE desktop,
// Google Chrome on CDP and agent-browser. This module keeps it running and healthy, exposes the
// agents' computer tools, takeovers and the live-view proxy.
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Agent, ComputerHealth, ComputerSetup, ComputerSetupStep, ComputerStatus, InstalledExtra, Takeover } from '@shared/types'
import type { BakeResult } from '@shared/api'
import { bus } from '../bus'
import { IS_APP, paths, settings, updateSettings } from '../config'
import { getDb, kvGet, kvSet } from '../db'
import { logger } from '../log'
import type { ComputerPanels, ComputerService, Services } from '../services'
import {
  binds,
  CDP_PORT,
  CHROME_PROFILE,
  colima,
  computerAbsent,
  configHash,
  containerSecrets,
  docker,
  dockerContext,
  exec,
  findBinary,
  IGOR_RUN,
  IMAGE_DIR,
  killSession,
  run,
  runArgs,
  RUNTIME_MOUNT,
  spawnExec,
  STREAM_ORIGIN,
  streamAuthorization,
  toolEnv,
  toolsMissing,
  volumes,
} from './docker'
import {
  backupSpaceProblem,
  CLEAR_CACHES_SCRIPT,
  emptyChores,
  freeBytesAt,
  imagesToPrune,
  listBackups,
  nextChore,
  parseFreed,
  parseMemorySample,
  runBackup,
  TIDY_SCRIPT,
  type Chore,
  type ChoreState,
} from './chores'
import { WORKSPACE as WORKSPACE_BACKUP } from '../backups/archive'
import { createFiles } from './files'
import {
  bakeInto,
  disksOf,
  INVENTORY_FILE,
  isTerminalSession,
  longLivedOf,
  packagesWritable,
  parseInventory,
  parseSessionList,
  parseStatus,
  sessionsOf,
  STATUS_FILE,
  summarize,
  type RawStatus,
  type SessionLookup,
} from './health'
import { computerGit, createHistory } from './history'
import { createTerminals } from './terminal'
import { LOCAL_REPO, PREVIOUS_TAG } from './image'
import { type BusyCheck, createImageManager, IMAGE_POLL_MS, rolloutDecision } from './image'
import { imageHash, imageRepo } from './image-hash'
import { isTaken, moveStreamPort } from '../ports'
import { createProxy, whoAnswers } from './proxy'
import { pullThroughApi, type PullProgress } from './pull'
import { ingestTabLists, READ_TAB_LISTS, remapByUrl, staleTabs, type TabMap } from './tabs'
import { createTakeovers, openTakeover, takeoverFlagArgv } from './takeover'
import { computerTools } from './tools'
import {
  colimaApplyArgs,
  colimaCreateArgs,
  desiredVmConfig,
  ensureMountDirs,
  foldersMissing,
  installRuntime,
  pruneRuntimes,
  readProfileConfig,
  RUNTIME_DIR,
  socketPathProblem,
  type VmConfig,
  vmDifferences,
  LOG_SAYS_WHY,
  vmFailure,
  vmMemoryGiB,
} from './vm'
import { ownerTimezone } from '../owner'
import { localParts } from '../scheduler/time'

const log = logger('computer')

const HEALTH_EVERY_MS = 60_000
/** the container was seen running this recently: a harness start skips the check (it fails loudly anyway) */
const UP_FRESH_MS = 90_000
/** no agent work in the computer (turn, live harness) for this long = idle (nightly Chrome restart allowed) */
const IDLE_MS = 30 * 60_000
/** a container update waits until no agent worked in the computer for this long (besides no turn or takeover) */
const UPDATE_QUIET_MS = 2 * 60_000
const TABS_KEY = 'computer.agentTabs'
/** agent tabs + the Chrome instance their target ids belong to */
interface TabState {
  browser: string | null
  tabs: TabMap
  /** per browser session, the time (ms) of the tab list last taken in (the file's mtime) */
  seen?: Record<string, number>
}
/** matches every process of igor's Chrome; with pkill -o, the oldest = the main browser process */
const CHROME_MATCH = `--user-data-dir=${CHROME_PROFILE}`

/** "is it 04:30–05:30 in the owner's timezone", plus the local date (one nightly restart per date) */
export function nightlyWindow(at: Date, timeZone: string): { inWindow: boolean; date: string } {
  const { time, date } = localParts(at, timeZone)
  return { inWindow: time >= '04:30' && time < '05:30', date }
}

/** A failure with a message fit for the owner / the agent. */
class ComputerError extends Error {}

/** what a program said is for the log: the owner can't do anything with it */
function unexplained(said: string): ComputerError {
  log.warn(said)
  return new ComputerError(LOG_SAYS_WHY)
}

const TOOLS_MISSING = IS_APP
  ? 'Part of igor is missing from this app. Download igor again and replace the one you have.'
  : 'Docker and Colima are not installed on this Mac. Run `brew install colima docker`.'

/**
 * Memory cap of the image test's scratch container: it runs next to the live computer in the same VM,
 * so a quarter of the VM, 2-4 GiB.
 */
export const testMemoryGiB = (vmGiB: number) => Math.max(2, Math.min(4, Math.floor(vmGiB / 4)))

/**
 * computer/test.sh <tag> on the computer's docker context (it uses scratch containers and volumes
 * only, capped in memory and CPUs, and sweeps leftovers of earlier runs). `quick` = offline checks.
 */
function runImageTest(tag: string, onData: (chunk: string) => void, opts: { quick: boolean }) {
  const script = path.join(IMAGE_DIR, 'test.sh')
  if (!fs.existsSync(script)) return Promise.resolve({ code: 1, stdout: '', stderr: 'computer/test.sh is missing', timedOut: false, aborted: false })
  fs.mkdirSync(paths.files, { recursive: true })
  return run('bash', [script, tag], {
    timeoutMs: 30 * 60_000,
    // time for its cleanup (removing the scratch container and volumes) when stopped
    killGraceMs: 60_000,
    head: 2_000,
    tail: 6_000,
    env: {
      DOCKER_CONTEXT: dockerContext(),
      // its scratch bind mount goes under igor's files folder: the VM shares that (not the whole home)
      IGOR_TEST_BIND_PARENT: paths.files,
      IGOR_TEST_RUNTIME: RUNTIME_DIR,
      IGOR_TEST_MEMORY: `${testMemoryGiB(vmMemoryGiB())}g`,
      IGOR_TEST_CPUS: '2',
      ...(opts.quick ? { IGOR_TEST_QUICK: '1' } : {}),
    },
    onData,
  })
}

export function createComputer(s: Services): ComputerService {
  const takeovers = createTakeovers(s, { onChange: () => void syncTakeoverFlag() })
  /** whether the computer has the takeover flag, as far as igor knows (null: unknown) */
  let flagState: boolean | null = null
  let flagChain: Promise<void> = Promise.resolve()

  /**
   * Make /run/igor/takeover in the computer match the open takeover (`browser` refuses while it is
   * there). `reassert` writes it again even if igor wrote it before: the tmpfs empties on a restart.
   */
  function syncTakeoverFlag(reassert = false): Promise<void> {
    flagChain = flagChain.then(async () => {
      const open = openTakeover()
      if (!reassert && flagState === !!open) return
      const r = await exec(takeoverFlagArgv(open), { user: 'root', cwd: '/', timeoutMs: 15_000 })
      flagState = r.code === 0 ? !!open : null
      if (r.code !== 0) log.warn(`could not ${open ? 'set' : 'clear'} the takeover flag in the computer: ${lastLine(r.stderr || r.stdout)}`)
    })
    return flagChain
  }
  let ensuring: Promise<void> | null = null
  let phase = ''
  /** the part of the start/update in progress that `phase` belongs to */
  let step: ComputerSetupStep = 'vm'
  /** why the last start or update failed: until the next one downloads something or has it running, or the owner asks again */
  let lastError: string | null = null
  let cdpOk = false
  let cdpFailures = 0
  let lastActivity = 0
  /** when igor started: right after a restart nothing is known about recent use, so chores wait */
  const bootAt = Date.now()
  let lastNightly = ''
  let healthTimer: NodeJS.Timeout | null = null
  let ticking = false
  let started = false
  /** set by stop() (shutdown): waits end early */
  let disposed = false
  /** aborted when the app quits and takes the VM down with it */
  const quitting = new AbortController()
  let statusCache: { at: number; value: ComputerStatus } | null = null
  let lastImageCheck = 0
  const busyChecks = new Set<BusyCheck>()
  /** when the container was last seen running */
  let upSeenAt = 0
  /**
   * `igor-run --kill-all`, once per igor process: started first thing in start(), before anything
   * can start a harness (every igor-run start awaits it through ensureUp). Never run again, whatever
   * its result: a later run would kill the harnesses started since.
   */
  let swept: Promise<void> | null = null
  /** the start/update in progress has the container running (Chrome may still be starting) */
  let upReached = false
  let containerUp: Promise<void> = Promise.resolve()
  let markUp: () => void = () => {}

  /** the container's own server for its screen, on the port the container has (a new one counts once it is made again) */
  const stream = () => ({ port: settings().computer.streamPort, authorization: streamAuthorization(), origin: STREAM_ORIGIN })
  /** the port that answered as this computer: nothing else is ever shown as its screen */
  let screenAt: number | null = null
  let screenProblem: string | null = null
  let screenMoves = 0
  const proxy = createProxy({
    stream: () => (screenAt === stream().port ? stream() : null),
    statusLine: () => phaseText() || lastError || screenProblem || 'Give it a moment.',
  })
  const container = () => settings().computer.container

  const changed = () => {
    statusCache = null
    bus.publish({ type: 'computer.changed' })
  }

  const IMAGE_PHASES = { idle: '', checking: '', pulling: 'downloading it', building: 'building it on this Mac', testing: 'testing it' } as const
  /** the start/update phase, with the image's progress while one is being made for it */
  const phaseText = () => {
    const img = images.state()
    const what = IMAGE_PHASES[img.phase]
    if (!phase || !what) return phase
    return `${phase}: ${what}${img.progress ? ` (${img.progress})` : ''}`
  }

  const SETUP_STEPS = { idle: 'download', checking: 'download', pulling: 'download', building: 'build', testing: 'test' } as const
  /** the start/update in progress, for the progress shown while igor is set up */
  const setup = (): ComputerSetup => {
    if (step !== 'download') return { step, fraction: null, progress: null, secondsLeft: null }
    const { phase, fraction, progress, secondsLeft } = images.state()
    return { step: SETUP_STEPS[phase], fraction, progress, secondsLeft }
  }

  /** the next part of a start or update */
  const enter = (next: ComputerSetupStep, what: string) => {
    step = next
    phase = what
    changed()
  }

  /** the download through Docker's API (it says how far it is), or with the CLI where that can't work */
  async function pullImage(ref: string, o: { timeoutMs: number; onProgress(p: PullProgress): void }) {
    const ctx = await docker(['context', 'inspect', dockerContext(), '--format', '{{.Endpoints.docker.Host}}'], { timeoutMs: 15_000 })
    const socket = ctx.stdout.trim().match(/^unix:\/\/(\/.+)$/)?.[1]
    if (ctx.code === 0 && socket) {
      const r = await pullThroughApi(socket, ref, o)
      // a private image: the API has no credentials, the CLI may (docker login)
      if (r.code === 0 || !/denied|unauthorized|ENOENT|ECONNREFUSED/i.test(r.stderr)) return r
    }
    return docker(['pull', ref], { timeoutMs: o.timeoutMs })
  }

  const images = createImageManager({
    docker,
    pull: pullImage,
    runTest: runImageTest,
    hash: () => imageHash(paths.repo),
    imageRepo: () => imageRepo(process.env, settings().computer.imageRepo),
    imageDir: IMAGE_DIR,
    // the app only uses published images: building one takes an hour and tools it doesn't bring
    canBuild: !IS_APP,
    stopping: () => disposed,
    getCurrent: () => settings().computer.image,
    setCurrent: (tag) => updateSettings({ computer: { image: tag } }),
    store: { get: kvGet, set: kvSet },
    onChange: () => {
      if (ensuring && images.state().phase !== 'checking' && images.state().phase !== 'idle') lastError = null
      changed()
    },
    log,
  })

  /** an assistant is working, or a harness is live in the computer (a busy check says so), or null */
  function workReason(restart = false): string | null {
    try {
      if (getDb().prepare(`SELECT 1 FROM run WHERE status = 'running' LIMIT 1`).get()) return 'an assistant is working'
    } catch {}
    for (const check of busyChecks) {
      try {
        const r = check(restart)
        if (r) return r
      } catch (e) {
        log.warn('a busy check failed', e)
      }
    }
    return null
  }

  /** the owner is using the computer themselves (a takeover, the terminal), or null */
  function ownerBusy(): string | null {
    if (openTakeover()) return 'a takeover is open'
    return terminals.inUse() ? 'the terminal is in use' : null
  }

  /** why the container shouldn't be recreated right now (a turn, a takeover, recent use), or null */
  function busyReason(): string | null {
    const owner = ownerBusy()
    if (owner) return owner
    const work = workReason()
    if (work) {
      lastActivity = Date.now()
      return work
    }
    if (Date.now() - lastActivity < UPDATE_QUIET_MS) return 'the computer was just used'
    return null
  }

  /** check (and get) the image in the background, at most every IMAGE_POLL_MS unless forced */
  function refreshImage(force = false) {
    if (!force && Date.now() - lastImageCheck < IMAGE_POLL_MS) return
    lastImageCheck = Date.now()
    void images.ensure(force)
  }

  // ── docker / colima ──────────────────────────────────────────────────────────
  async function dockerUp(): Promise<boolean> {
    const r = await docker(['version', '--format', '{{.Server.Version}}'], { timeoutMs: 15_000 })
    return r.code === 0
  }

  /** `colima start`; igor quitting interrupts it, or the VM would come up after igor is gone */
  let vmStarting: Promise<unknown> | null = null
  async function startVm(args: string[], timeoutMs: number) {
    const p = colima(args, { timeoutMs, signal: quitting.signal, killGraceMs: 10_000 })
    vmStarting = p
    const r = await p
    vmStarting = null
    return r
  }

  /** shut the VM down, whatever it is doing; everything on it stays for the next start */
  async function stopVm() {
    quitting.abort()
    const interrupted = !!vmStarting
    await vmStarting
    const profile = settings().computer.colimaProfile
    if (!readProfileConfig(profile)) return
    // a VM still booting doesn't listen to a polite stop
    let r = interrupted ? null : await colima(['stop', profile], { timeoutMs: 40_000 })
    if (r?.code !== 0) r = await colima(['stop', '--force', profile], { timeoutMs: 20_000 })
    if (r.code === 0) log.info('the computer is off')
    else log.warn(`the computer's VM did not stop: ${lastLine(r.stderr || r.stdout)}`)
  }

  /** plain words for the person, all the others for the log */
  function vmProblem(r: { stdout: string; stderr: string; timedOut: boolean }) {
    const said = `${r.stdout}\n${r.stderr}`.trim()
    if (!disposed) log.warn(`the computer's VM did not start${r.timedOut ? ' in time' : ''}:\n${said.slice(-3_000)}`)
    return new ComputerError(vmFailure(said))
  }

  async function ensureDocker() {
    step = 'vm'
    if (await dockerUp()) return
    const profile = settings().computer.colimaProfile
    if (toolsMissing()) throw new ComputerError(TOOLS_MISSING)
    const tooLong = socketPathProblem(profile)
    if (tooLong) throw new ComputerError(tooLong)
    const existing = readProfileConfig(profile)
    let r
    if (!existing) {
      // fresh install: create the VM, sized for this Mac, sharing only igor's folders
      const want = desiredVmConfig()
      enter('vm', `Creating the Linux VM (${want.cpus} CPUs, ${want.memoryGiB} GiB)`)
      ensureMountDirs(want.mounts)
      log.info(`creating colima profile ${profile}: ${want.cpus} CPUs, ${want.memoryGiB} GiB memory, ${want.diskGiB} GiB disk`)
      r = await startVm(colimaCreateArgs(profile, want), 15 * 60_000)
      // the VM's system as downloaded (300 MB); it is on the VM's disk now, and only another new VM would want it
      if (r.code === 0) fs.rmSync(path.join(paths.cache, 'colima'), { recursive: true, force: true })
    } else {
      enter('vm', 'Starting the Linux VM')
      ensureMountDirs(existing.mounts.filter((m) => m.location.startsWith(paths.home)))
      log.info(`docker context ${dockerContext()} is down; starting colima ${profile}`)
      r = await startVm(['start', profile], 5 * 60_000)
      if (r.code === 0 && !(await dockerUp())) {
        // igor was ended (an update, a crash) while colima was starting the VM: it runs, but colima never
        // finished with it, and says "already running" from then on
        log.warn('the VM runs without Docker; restarting it')
        await colima(['stop', '--force', profile], { timeoutMs: 60_000 })
        r = await startVm(['start', profile], 5 * 60_000)
      }
    }
    if (r.code !== 0) throw vmProblem(r)
    if (!(await dockerUp())) throw unexplained("the computer's VM started, but Docker in it doesn't answer")
  }

  /** stop the VM and start it with `want` */
  async function restartVm(profile: string, have: VmConfig, want: VmConfig) {
    enter('vm', 'Restarting the Linux VM with its new settings')
    ensureMountDirs(want.mounts)
    log.info(`applying colima ${profile} settings: ${vmDifferences(have, want).join('; ')}`)
    const stop = await colima(['stop', profile], { timeoutMs: 5 * 60_000 })
    if (stop.code !== 0) throw unexplained(`the computer's VM did not stop: ${lastLine(stop.stderr || stop.stdout)}`)
    cdpOk = false
    const start = await startVm(colimaApplyArgs(profile, want, have), 15 * 60_000)
    if (start.code !== 0) throw vmProblem(start)
  }

  /** igor's folder moved since the VM was made: share the new one. Only while no container runs in it. */
  async function shareFolders() {
    const profile = settings().computer.colimaProfile
    const have = readProfileConfig(profile)
    const missing = have ? foldersMissing(have) : []
    if (!have || !missing.length) return
    log.info(`the VM doesn't share ${missing.join(', ')} yet`)
    await restartVm(profile, have, { ...have, mounts: desiredVmConfig().mounts })
  }

  /** VM settings that differ from what igor wants (applied only by the owner: it restarts the VM) */
  function vmChanges(): string[] {
    const have = readProfileConfig(settings().computer.colimaProfile)
    return have ? vmDifferences(have, desiredVmConfig()) : []
  }

  async function imageId(ref: string): Promise<string | null> {
    if (!ref) return null
    const r = await docker(['image', 'inspect', '-f', '{{.Id}}', ref], { timeoutMs: 15_000 })
    return r.code === 0 ? r.stdout.trim() : null
  }

  /**
   * The id of the tested image to run. Without one yet (fresh install, or an install from before
   * images were tested) it waits for the first pull/build + test, unless a container exists to keep
   * running meanwhile (then null). A failed image is retried on its back-off (image.ts retryDelay),
   * or right away when the owner asks (`retry`).
   */
  async function currentImage(haveContainer: boolean, retry: boolean): Promise<string | null> {
    const id = await imageId(settings().computer.image)
    if (id) {
      refreshImage(retry)
      return id
    }
    if (haveContainer) {
      refreshImage(retry)
      return null
    }
    phase = 'Getting the computer ready (first time only)'
    step = 'download'
    changed()
    lastImageCheck = Date.now()
    const st = await images.ensure(retry)
    const got = await imageId(settings().computer.image)
    if (!got) throw new ComputerError(st.error ?? st.notice ?? LOG_SAYS_WHY)
    return got
  }

  interface ContainerInfo {
    status: string
    image: string
    config: string | null
  }
  async function inspectContainer(): Promise<ContainerInfo | null | 'docker-down'> {
    const r = await docker(['inspect', '-f', '{{json .State.Status}}\n{{json .Image}}\n{{json .Config.Labels}}', container()], { timeoutMs: 15_000 })
    if (r.code !== 0) {
      upSeenAt = 0
      return /no such (object|container)/i.test(r.stderr) ? null : 'docker-down'
    }
    const [status, image, labels] = r.stdout
      .trim()
      .split('\n')
      .map((x) => {
        try {
          return JSON.parse(x)
        } catch {
          return null
        }
      })
    if (status === 'running') upSeenAt = Date.now()
    else upSeenAt = 0
    return { status: String(status), image: String(image), config: labels?.['igor.config'] ?? null }
  }

  /** Is the screen this computer's own? `waitMs`: it may still be starting. */
  async function screenAnswers(waitMs: number): Promise<boolean> {
    for (const end = Date.now() + waitMs; ; await sleep(1_000)) {
      const who = await whoAnswers(stream())
      if (who === 'ours') {
        if (screenAt === null || screenProblem) changed()
        screenAt = stream().port
        screenProblem = null
        return true
      }
      if (who === 'other' || Date.now() > end || disposed) return false
    }
  }

  /**
   * Another program has the screen's port, or had it when the container got it: then Lima leaves the port alone and
   * never tries again. Take another one; the container is made again with it, like with any new setting, when
   * nobody works in it. Returns whether it did. Not again and again: then it isn't the port.
   */
  async function settleScreen(waitMs: number): Promise<boolean> {
    if (await screenAnswers(waitMs)) {
      screenMoves = 0
      return false
    }
    const info = await inspectContainer()
    if (!info || info === 'docker-down' || info.config !== configHash()) return false
    const port = stream().port
    if (screenMoves >= 2 || !(await moveStreamPort())) {
      screenProblem = 'Its screen doesn’t answer'
      return false
    }
    screenMoves++
    screenAt = null
    screenProblem = 'Its screen moves to another port once the computer isn’t in use: another program has the one it uses'
    log.warn(`port ${port} isn't the computer's screen; taking ${stream().port}`)
    changed()
    return true
  }

  async function createContainer() {
    await shareFolders()
    enter('start', 'Creating the computer')
    // bind sources must exist, or docker refuses the mount
    installRuntime()
    for (const b of binds()) fs.mkdirSync(b.source, { recursive: true })
    // the container before this one may have had it a moment ago
    for (let i = 0; i < 20 && (await isTaken(stream().port)); i++) {
      if (i === 19) await moveStreamPort()
      else await sleep(300)
    }
    const r = await docker(['run', ...runArgs(settings().computer.image)], { timeoutMs: 120_000, env: containerSecrets() })
    if (r.code !== 0) throw unexplained(`could not start the computer's container: ${lastLine(r.stderr)}`)
    pruneRuntimes()
    markUp()
  }

  /** the container runs another image or shape than the code asks for */
  const isOutdated = (info: ContainerInfo, image: string) => info.image !== image || info.config !== configHash()

  async function recreate(why: string) {
    log.info(`recreating the computer container (${why}); the volumes are kept`)
    enter('start', 'Updating the computer')
    await docker(['rm', '-f', container()], { timeoutMs: 60_000 })
    await createContainer()
  }

  /** Chrome answers on DevTools; 'gone': the container itself isn't running */
  async function cdpAlive(): Promise<boolean | 'gone'> {
    const r = await exec(['curl', '-fsS', '--max-time', '4', `http://127.0.0.1:${CDP_PORT}/json/version`], { timeoutMs: 10_000 })
    if (r.code !== 0 && computerAbsent(r.stderr)) return 'gone'
    return r.code === 0 && r.stdout.includes('webSocketDebuggerUrl')
  }

  /** waits for Chrome; gives up at once when the container stops meanwhile */
  async function waitForChrome(ms: number): Promise<boolean> {
    const until = Date.now() + ms
    while (Date.now() < until && !disposed) {
      const alive = await cdpAlive()
      if (alive === 'gone') {
        upSeenAt = 0
        throw new ComputerError('It stopped while it was starting.')
      }
      if (alive) return true
      await sleep(2_000)
    }
    return false
  }

  async function doEnsure(retryImage = false) {
    phase = 'Connecting to Docker'
    ensureMountDirs()
    installRuntime()
    await ensureDocker()
    phase = 'Checking the computer image'
    const info = await inspectContainer()
    if (info === 'docker-down') throw unexplained('Docker stopped answering while starting the computer')
    // before the image: its test needs the folders too
    if (info?.status !== 'running') await shareFolders()
    // null = no tested image yet: the container there is keeps running while the first one is made
    const image = await currentImage(!!info, retryImage)
    const outdated = !!info && image != null && isOutdated(info, image)
    const decision = rolloutDecision({ exists: !!info, running: info?.status === 'running', outdated, busy: busyReason() })
    if (decision === 'create') await createContainer()
    else if (decision === 'recreate') await recreate('new image or settings')
    else if (decision === 'start' || (decision === 'wait' && info?.status !== 'running')) {
      enter('start', 'Starting the computer')
      const r = await docker(['start', container()], { timeoutMs: 60_000 })
      if (r.code !== 0) throw unexplained(`could not start the computer's container: ${lastLine(r.stderr)}`)
    }
    // harnesses can start now; Chrome (the browser, not the brains) may take a while longer
    markUp()
    enter('start', 'Waiting for Chrome')
    cdpOk = await waitForChrome(120_000)
    if (!cdpOk) throw new ComputerError('Its browser doesn’t answer.')
    cdpFailures = 0
    if ((await settleScreen(20_000)) && !busyReason()) {
      await recreate('another port for its screen')
      cdpOk = await waitForChrome(120_000)
      await settleScreen(20_000)
    }
  }

  /** run `fn` as the one start/update in progress (status shows "starting") */
  function exclusive(fn: () => Promise<void>): Promise<void> {
    if (ensuring) return ensuring
    if (disposed) return Promise.reject(new ComputerError('igor is stopping.'))
    upReached = false
    containerUp = new Promise<void>((r) => {
      markUp = () => {
        const first = !upReached
        upReached = true
        upSeenAt = Date.now()
        lastError = null
        r()
        if (!first) return
        // the brains' sign-ins can be read (and done) now
        bus.publish({ type: 'brains.changed' })
        // on a Mac without git, history needs the computer's
        if (started) void startHistory()
        void bringWorkspace().catch((e) => log.warn("couldn't bring back the assistants' working folders; trying again at the next start", e))
      }
    })
    ensuring = (async () => {
      try {
        await fn()
        lastError = null
        log.info('computer is running')
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
        // what fails while igor stops failed because of that
        if (!disposed) log.warn(`computer not ready: ${lastError}`)
        throw e instanceof ComputerError ? e : new ComputerError(lastError)
      } finally {
        phase = ''
        ensuring = null
        changed()
      }
    })()
    return ensuring
  }

  /**
   * an outdated container (new tested image, new shape) is recreated once nothing is busy. `now`: the
   * owner asked ("Update now"): the quiet period after the last use is skipped, a turn or a takeover
   * still wait. Returns whether it was applied.
   */
  async function applyPendingUpdate(now = false): Promise<boolean> {
    if (ensuring || images.busy()) return false
    const image = await imageId(settings().computer.image)
    if (!image) return false
    const info = await inspectContainer()
    if (!info || info === 'docker-down' || info.status !== 'running' || !isOutdated(info, image)) return false
    const busy = now ? (openTakeover() ? 'a takeover is open' : workReason()) : busyReason()
    if (busy) return false
    let ok = true
    await exclusive(async () => {
      await recreate('update ready and the computer is idle')
      enter('start', 'Waiting for Chrome')
      cdpOk = await waitForChrome(120_000)
      if (!cdpOk) throw new ComputerError('Its browser doesn’t answer since the update.')
      await settleScreen(20_000)
    }).catch(() => {
      ok = false
    })
    return ok
  }

  /** the assistants' working folders of a backup that was restored; what is in the computer already stays as it is */
  async function bringWorkspace() {
    const file = path.join(paths.home, WORKSPACE_BACKUP)
    if (!fs.existsSync(file)) return
    const child = spawnExec(['tar', '-xzf', '-', '--skip-old-files', '-C', '/config'], { cwd: '/' })
    let said = ''
    child.stdout!.resume()
    child.stderr!.on('data', (d) => (said = `${said}${d}`.slice(-1_000)))
    const ended = new Promise((r) => child.on('error', r).on('close', r))
    const sent = await pipeline(fs.createReadStream(file), child.stdin!).then(
      () => true,
      () => false,
    )
    const code = await ended
    // 2: tar went through all of it, and some files didn't fit in; they wouldn't the next time either
    if (!sent || (code !== 0 && code !== 2)) throw new Error(lastLine(said))
    fs.rmSync(file)
    log.info(`the assistants' working folders are back${code ? `, but for some files: ${lastLine(said)}` : ''}`)
  }

  /** start the computer if needed; `retryImage` (the owner's Start) retries a failed image now */
  function ensureRunning(opts: { retryImage?: boolean } = {}): Promise<void> {
    if (opts.retryImage) {
      lastError = null
      changed()
    }
    return exclusive(() => doEnsure(!!opts.retryImage))
  }

  /**
   * The harness sessions left over from before this igor process started are stopped. A computer that
   * isn't running has none (its /run/igor starts empty), so a failure is only logged.
   */
  function sweepOrphans(): Promise<void> {
    swept ??= exec([IGOR_RUN, '--kill-all'], { timeoutMs: 60_000, cwd: '/' }).then(
      (r) => {
        if (r.code !== 0 && !computerAbsent(r.stderr)) log.warn(`igor-run --kill-all failed: ${lastLine(r.stderr || r.stdout)}`)
      },
      (e) => log.warn('igor-run --kill-all failed', e),
    )
    return swept
  }

  /**
   * For a brain about to start something in the computer through igor-run: the container is running
   * (started now if it isn't, with `onStarting` called first) and igor's startup sweep is done. Free
   * when it was just seen running; doesn't wait for Chrome. Throws a ComputerError saying why.
   */
  async function ensureUp(opts: { signal?: AbortSignal; onStarting?: () => void } = {}): Promise<void> {
    const starting = () => {
      try {
        opts.onStarting?.()
      } catch {}
    }
    const fresh = upSeenAt > 0 && Date.now() - upSeenAt < UP_FRESH_MS
    if (ensuring && !upReached) {
      // a start/update is in progress: it says when the container runs (an update recreates it). At
      // igor's own start that takes a few docker calls: "starting" shows only if it takes longer.
      const t = setTimeout(starting, 1_500)
      try {
        await waitUp(ensuring, opts.signal)
      } finally {
        clearTimeout(t)
      }
    } else if (!fresh) {
      const info = await inspectContainer()
      if (!info || info === 'docker-down' || info.status !== 'running') {
        starting()
        // a start that already had it running (now waiting for Chrome) can't bring it back: it ends first
        if (ensuring) {
          try {
            await abortable(
              ensuring.catch(() => {}),
              opts.signal,
            )
          } catch {
            throw new ComputerError('stopped.')
          }
        }
        await waitUp(ensureRunning(), opts.signal)
      }
    }
    lastActivity = Date.now()
    await sweepOrphans()
  }

  /** the container runs: as soon as `run` (the start/update) gets it running, or ends with it running */
  async function waitUp(run: Promise<void>, signal?: AbortSignal) {
    run.catch(() => {})
    try {
      await abortable(Promise.race([run, containerUp]), signal)
    } catch (e) {
      if (signal?.aborted) throw new ComputerError('stopped.')
      const again = await inspectContainer()
      if (!again || again === 'docker-down' || again.status !== 'running') throw e instanceof ComputerError ? e : new ComputerError(String((e as Error)?.message ?? e))
    }
  }

  // ── Chrome maintenance ───────────────────────────────────────────────────────
  async function chromePages(): Promise<{ id: string; url: string }[] | null> {
    const r = await exec(['curl', '-fsS', '--max-time', '4', `http://127.0.0.1:${CDP_PORT}/json/list`], { timeoutMs: 10_000, head: 200_000, tail: 0 })
    if (r.code !== 0) return null
    try {
      return (JSON.parse(r.stdout) as any[]).filter((t) => t.type === 'page').map((t) => ({ id: String(t.id), url: String(t.url) }))
    } catch {
      return null
    }
  }

  async function closeTab(id: string) {
    await exec(['curl', '-fsS', '--max-time', '4', '-X', 'PUT', `http://127.0.0.1:${CDP_PORT}/json/close/${encodeURIComponent(id)}`], { timeoutMs: 10_000 })
  }

  /** graceful Chrome restart: TERM the browser process (session is saved), s6 starts it again */
  async function restartChrome(why: string) {
    log.info(`restarting Chrome (${why})`)
    const c = container()
    await docker(['exec', c, 'pkill', '-TERM', '-o', '-u', 'abc', '-f', '--', CHROME_MATCH], { timeoutMs: 10_000 })
    for (let i = 0; i < 10; i++) {
      await sleep(1_000)
      const r = await docker(['exec', c, 'pgrep', '-u', 'abc', '-f', '--', CHROME_MATCH], { timeoutMs: 10_000 })
      if (r.code !== 0) break
      if (i === 9) await docker(['exec', c, 'pkill', '-KILL', '-u', 'abc', '-f', '--', CHROME_MATCH], { timeoutMs: 10_000 })
    }
    // agent-browser daemons hold dead CDP connections now; they restart on the next command
    await docker(['exec', c, 'pkill', '-u', 'abc', '-f', 'agent-browser-linux'], { timeoutMs: 10_000 })
    cdpOk = await waitForChrome(90_000).catch(() => false)
    changed()
  }

  /** id of the running Chrome instance (changes on every launch) */
  async function browserId(): Promise<string | null> {
    const r = await exec(['curl', '-fsS', '--max-time', '4', `http://127.0.0.1:${CDP_PORT}/json/version`], { timeoutMs: 10_000 })
    return r.stdout.match(/devtools\/browser\/([\w-]+)/)?.[1] ?? null
  }

  const loadTabs = (): TabState => kvGet<TabState>(TABS_KEY) ?? { browser: null, tabs: {} }

  /**
   * Take in the tab lists the `browser` wrapper left since the last tick (one exec): each session's
   * tabs are the agent's, and its active tab was used when the list was written.
   */
  async function readAgentTabs(state: TabState): Promise<TabState> {
    const r = await exec(['bash', '-c', READ_TAB_LISTS], { timeoutMs: 15_000, cwd: '/', head: 400_000, tail: 0 })
    if (r.code !== 0) return state
    const { tabs, seen } = ingestTabLists(state.tabs, state.seen ?? {}, r.stdout)
    return { ...state, tabs, seen }
  }

  /** close agent tabs idle too long; after a Chrome restart re-attach tracking to restored tabs */
  async function collectTabs() {
    const before = loadTabs()
    const state = await readAgentTabs(before)
    if (!Object.keys(state.tabs).length) {
      if (JSON.stringify(state.seen ?? {}) !== JSON.stringify(before.seen ?? {})) kvSet(TABS_KEY, state satisfies TabState)
      return
    }
    const [pages, browser] = [await chromePages(), await browserId()]
    if (!pages || !browser) return
    let tabs = state.tabs
    if (state.browser && state.browser !== browser) tabs = remapByUrl(tabs, pages)
    const { close, map } = staleTabs(
      tabs,
      pages.map((p) => p.id),
      Date.now(),
    )
    for (const id of close) await closeTab(id)
    if (close.length) log.info(`closed ${close.length} idle agent tab(s)`)
    kvSet(TABS_KEY, { browser, tabs: map, seen: state.seen } satisfies TabState)
  }

  async function healthTick() {
    if (ticking || ensuring || disposed) return
    ticking = true
    try {
      await takeovers.expireOld()
      const info = await inspectContainer()
      if (info === 'docker-down' || !info || info.status !== 'running') {
        cdpOk = false
        log.warn('computer is not running; starting it')
        await ensureRunning().catch(() => {})
        return
      }
      // the flag lives on a tmpfs: while a takeover is open, write it again (a restart drops it)
      const open = !!openTakeover()
      if (open || flagState !== false) await syncTakeoverFlag(open)
      const alive = (await cdpAlive()) === true
      if (alive !== cdpOk) changed()
      cdpOk = alive
      if (!alive) {
        cdpFailures++
        if (cdpFailures >= 2) {
          cdpFailures = 0
          await restartChrome('DevTools not answering')
        }
        return
      }
      cdpFailures = 0
      refreshImage()
      if (openTakeover()) return // the owner is on the computer: don't touch tabs or Chrome
      await applyPendingUpdate()
      if (ensuring) return
      if (screenAt !== stream().port) await settleScreen(10_000)
      await collectTabs()
      // agents work in the computer through their harnesses: that is its use (nightly restart, updates)
      if (workReason()) lastActivity = Date.now()
      await readSnapshot().catch(() => null)
      await choreTick()
      const night = nightlyWindow(new Date(), ownerTimezone())
      if (night.inWindow && lastNightly !== night.date && Date.now() - lastActivity > IDLE_MS) {
        lastNightly = night.date
        await restartChrome('nightly refresh')
      }
    } catch (e) {
      log.warn('computer health check failed', e)
    } finally {
      ticking = false
    }
  }

  // ── panels: terminal, files + history, health, chores ──────────────────────
  /** the container was seen running lately (Files and samples never start it) */
  const upFresh = () => upSeenAt > 0 && Date.now() - upSeenAt < UP_FRESH_MS
  async function isUp(): Promise<boolean> {
    if (upFresh()) return true
    const info = await inspectContainer()
    return !!info && info !== 'docker-down' && info.status === 'running'
  }

  const terminals = createTerminals({
    spawn: (argv, o) => spawnExec(argv, o),
    exec: (argv) => exec(argv, { timeoutMs: 10_000, cwd: '/' }),
    kill: (session) => killSession(session),
    ensureUp: () => ensureUp(),
  })

  /** who probably changed a file of agents/ or shared/: the assistant working there right now */
  function guessWho(rel: string): string | null {
    const working = getDb()
      .prepare(`SELECT DISTINCT a.name AS name, COALESCE(a.folder, a.slug) AS folder FROM run r JOIN thread t ON t.id = r.thread_id JOIN agent a ON a.id = t.agent_id WHERE r.status = 'running'`)
      .all() as { name: string; folder: string }[]
    const parts = rel.split('/')
    if (parts[0] === 'agents') return working.find((w) => w.folder === parts[1])?.name || null
    return working.length === 1 ? working[0].name || null : null
  }
  const history = createHistory({ home: paths.home, otherGit: computerGit, guessWho, log })
  const startHistory = () => history.start().catch((e) => log.warn('file history did not start', e))

  /** the owner changed files from the web app: history says "you"; AGENTS.md / USER.md refresh the prompt */
  function ownerChanged(treePaths: string[]) {
    const rels = treePaths.filter((p) => p.startsWith('agents/') || p.startsWith('shared/'))
    if (rels.length) history.note(rels, 'you')
    for (const p of rels) {
      const m = p.match(/^agents\/([^/]+)\/AGENTS\.md$/)
      if (m) {
        const row = getDb().prepare('SELECT id FROM agent WHERE COALESCE(folder, slug) = ?').get(m[1]) as { id: string } | undefined
        if (row) s.agents.promptEdited?.(row.id)
      } else if (p === 'shared/USER.md') s.agents.promptEdited?.(null)
    }
  }

  const files = createFiles({
    workspace: {
      exec: (argv, o) => exec(argv, { ...o, cwd: '/' }),
      spawn: (argv) => spawnExec(argv, { cwd: '/' }),
      kill: (session) => killSession(session),
      isUp,
    },
    onOwnerChange: ownerChanged,
    historyFor: (root) => (root === 'agents' || root === 'shared') && history.available(),
  })

  /** the last status.json read (every health tick) and igor-run's live sessions */
  let snapshot: { at: number; raw: RawStatus | null; live: Map<string, number> } | null = null
  async function readSnapshot(): Promise<{ raw: RawStatus | null; live: Map<string, number> }> {
    const r = await exec(['bash', '-c', `cat ${STATUS_FILE} 2>/dev/null; printf '\\036'; ${IGOR_RUN} --list`], { timeoutMs: 15_000, cwd: '/', head: 400_000, tail: 0 })
    if (r.code !== 0) throw new ComputerError(lastLine(r.stderr || r.stdout))
    const [json, list] = r.stdout.split('\x1e')
    snapshot = { at: Date.now(), raw: parseStatus(json ?? ''), live: parseSessionList(list ?? '') }
    return snapshot
  }

  let inventoryCache: { at: number; text: string } | null = null
  async function readInventory(force = false): Promise<string> {
    if (!force && inventoryCache && Date.now() - inventoryCache.at < 5 * 60_000) return inventoryCache.text
    const r = await exec(['cat', INVENTORY_FILE], { timeoutMs: 15_000, cwd: '/', head: 2_000_000, tail: 0 })
    inventoryCache = { at: Date.now(), text: r.code === 0 ? r.stdout : '' }
    return inventoryCache.text
  }
  /**
   * The computer writes the inventory once a day; when the file is older than INVENTORY_STALE_MS it
   * is made again (one bounded exec, one at a time, at most every INVENTORY_STALE_MS), so a tool
   * installed an hour ago shows up under extras. Never throws.
   */
  const INVENTORY_STALE_MS = 10 * 60_000
  let inventoryRegen: Promise<void> | null = null
  let inventoryRegenAt = 0
  function regenInventory(generatedAt: string | null, force = false): Promise<void> {
    if (inventoryRegen) return inventoryRegen
    const age = generatedAt ? Date.now() - Date.parse(generatedAt) : Infinity
    if (!force && (age < INVENTORY_STALE_MS || Date.now() - inventoryRegenAt < INVENTORY_STALE_MS)) return Promise.resolve()
    inventoryRegenAt = Date.now()
    inventoryRegen = exec([`${RUNTIME_MOUNT}/igor-inventory`], { timeoutMs: 60_000, cwd: '/' })
      .then((r) => {
        if (r.code === 0) inventoryCache = null
        else log.warn(`could not refresh the installed-extras list: ${lastLine(r.stderr || r.stdout)}`)
      })
      .catch(() => {})
      .finally(() => {
        inventoryRegen = null
      })
    return inventoryRegen
  }
  const PACKAGES_DIR = path.join(IMAGE_DIR, 'packages')
  /** the owner can add tools to the image: only in a checkout, whose images this Mac can build */
  const canBake = () => !IS_APP && packagesWritable(PACKAGES_DIR)
  const packageLists = () => {
    const read = (l: string) => {
      try {
        return fs.readFileSync(path.join(PACKAGES_DIR, `${l}.txt`), 'utf8')
      } catch {
        return ''
      }
    }
    return { apt: read('apt'), uv: read('uv'), npm: read('npm') }
  }

  const lookup: SessionLookup = {
    thread: (id) => {
      const t = s.threads.get(id)
      return t ? { id: t.id, agentId: t.agentId, title: t.title, kind: t.kind } : null
    },
    threadByCompactPrefix: (prefix) => {
      const row = getDb()
        .prepare(`SELECT id, agent_id AS agentId, title, kind FROM thread WHERE replace(replace(id, '-', ''), '_', '') LIKE ? ORDER BY updated_at DESC LIMIT 1`)
        .get(`${prefix.replace(/[%_]/g, '')}%`) as { id: string; agentId: string; title: string; kind: 'main' | 'task' } | undefined
      return row ?? null
    },
    agentById: (id) => {
      const a = s.agents.get(id)
      return a ? { id: a.id, name: a.name } : null
    },
    agentBySlug: (slug) => (getDb().prepare('SELECT id, name FROM agent WHERE slug = ? OR folder = ? LIMIT 1').get(slug, slug) as { id: string; name: string } | undefined) ?? null,
  }

  const CHORES_KEY = 'computer.chores'
  const chores = (): ChoreState => ({ ...emptyChores(), ...kvGet<ChoreState>(CHORES_KEY) })
  const setChores = (patch: Partial<ChoreState>) => kvSet(CHORES_KEY, { ...chores(), ...patch })
  let choreRunning: Chore | null = null
  const BACKUP_DIR = paths.backups

  /** prunes old computer images (all but the one in use and :previous); never while one is being made */
  async function pruneImages() {
    if (images.busy()) return
    const r = await docker(['images', LOCAL_REPO, '--format', '{{.Repository}}:{{.Tag}}'], { timeoutMs: 30_000 })
    if (r.code !== 0) return
    for (const ref of imagesToPrune(r.stdout, [settings().computer.image, PREVIOUS_TAG], LOCAL_REPO)) {
      await docker(['rmi', ref], { timeoutMs: 120_000 })
    }
    await docker(['image', 'prune', '-f'], { timeoutMs: 5 * 60_000 })
  }

  async function runChore(chore: Chore) {
    const at = new Date().toISOString()
    if (chore === 'recycle-chrome') {
      setChores({ lastChromeRecycleAt: at })
      await restartChrome(`it used ${Math.round((snapshot?.raw?.chromeRssBytes ?? 0) / 1024 ** 3)} GB while idle`)
      return
    }
    if (chore === 'tidy') {
      setChores({ tidyTriedAt: at })
      const r = await exec(['bash', '-c', TIDY_SCRIPT], { user: 'root', cwd: '/', timeoutMs: 15 * 60_000 })
      if (r.code !== 0) throw new ComputerError(`the weekly tidy failed: ${lastLine(r.stderr || r.stdout)}`)
      await pruneImages()
      log.info(`weekly tidy done (${Math.round(parseFreed(r.stdout) / 1e6)} MB freed in the computer)`)
      setChores({ lastTidyAt: new Date().toISOString(), lastError: null })
      return
    }
    setChores({ backupTriedAt: at })
    const image = settings().computer.image
    if (!image) throw new ComputerError('the backup needs the computer image')
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 })
    const space = backupSpaceProblem(freeBytesAt(BACKUP_DIR), listBackups(BACKUP_DIR)[0]?.sizeBytes ?? null)
    if (space) throw new ComputerError(space)
    const b = await runBackup({ docker: process.env.IGOR_DOCKER_BIN || findBinary('docker'), env: toolEnv(), context: dockerContext(), volume: volumes(container()).config, image, dir: BACKUP_DIR })
    log.info(`weekly backup of the computer: ${b.file} (${Math.round(b.sizeBytes / 1e6)} MB)`)
    setChores({ lastBackupAt: new Date().toISOString(), lastError: null })
  }

  /** one chore when it's due and the computer is idle (the backup runs on its own, not in the tick) */
  async function choreTick() {
    if (choreRunning || ensuring || disposed) return
    const busy = workReason() ?? ownerBusy() ?? (images.busy() ? 'a new image is being made' : null)
    const chore = nextChore({
      now: Date.now(),
      state: chores(),
      busy,
      takeover: !!openTakeover(),
      idleMs: Date.now() - Math.max(lastActivity, bootAt),
      chromeRssBytes: snapshot?.raw?.chromeRssBytes ?? null,
    })
    if (!chore) return
    choreRunning = chore
    const done = runChore(chore)
      .catch((e) => {
        const msg = e instanceof Error ? e.message : String(e)
        log.warn(`computer chore ${chore} failed: ${msg}`)
        setChores({ lastError: msg })
      })
      .finally(() => {
        choreRunning = null
      })
    if (chore !== 'backup') await done
  }

  const panels: ComputerPanels = {
    async health(): Promise<ComputerHealth> {
      const st = await service.status()
      let raw: RawStatus | null = null
      let live = new Map<string, number>()
      if (st.state === 'running' || (st.state === 'starting' && upFresh())) {
        try {
          ;({ raw, live } = await readSnapshot())
        } catch {
          if (snapshot) ({ raw, live } = snapshot)
        }
      }
      const disks = raw ? disksOf(raw) : []
      const { summary, level } = summarize({ state: st.state, detail: st.detail, raw, disks, image: st.image })
      let inventory = { generatedAt: null as string | null, items: [] as InstalledExtra[] }
      if (raw) {
        inventory = parseInventory(await readInventory().catch(() => ''), packageLists())
        // a stale list is made again in the background: the next look has it
        void regenInventory(inventory.generatedAt).then(() => {
          if (!inventoryCache) changed()
        })
      }
      const c = chores()
      return {
        summary,
        level,
        state: st.state,
        generatedAt: raw?.generatedAt ?? null,
        memory: raw?.memory.currentBytes != null ? { currentBytes: raw.memory.currentBytes, peakBytes: raw.memory.peakBytes, maxBytes: raw.memory.maxBytes } : null,
        chromeRssBytes: raw?.chromeRssBytes ?? null,
        uptimeSeconds: raw?.uptimeSeconds ?? null,
        disks,
        sessions: sessionsOf(raw, live, lookup),
        longLived: longLivedOf(raw),
        image: st.image ?? null,
        canUpdateNow: !!st.image?.updateReady && !ensuring && !images.busy() && !openTakeover() && !workReason(),
        extras: { generatedAt: inventory.generatedAt, items: inventory.items, bakeable: canBake() },
        chores: { lastTidyAt: c.lastTidyAt, lastBackupAt: c.lastBackupAt, backups: listBackups(BACKUP_DIR), lastError: c.lastError },
      }
    },

    async updateNow() {
      const st = await service.status()
      if (!st.image?.updateReady) throw new ComputerError('There is no update waiting.')
      const busy = ensuring ? 'the computer is starting or updating' : images.busy() ? 'a new image is being made' : openTakeover() ? 'a takeover is open' : workReason()
      if (busy) throw new ComputerError(`Not now: ${busy}. It updates by itself once the computer is idle.`)
      // why it failed is in the status
      if (!(await applyPendingUpdate(true)) && !lastError) throw new ComputerError('The update couldn’t be applied right now.')
      return service.status()
    },

    async stopSession(session) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(session) || isTerminalSession(session)) throw new ComputerError('Not an assistant session.')
      const r = await killSession(session)
      if (r.code !== 0) throw new ComputerError(`Couldn’t stop it: ${lastLine(r.stderr || r.stdout)}`)
      changed()
    },

    async stopProcess(pid) {
      const { raw } = await readSnapshot()
      if (!raw?.longLived.some((p) => p.pid === pid)) throw new ComputerError('That process was not found.')
      const script = `kill -TERM ${pid} 2>/dev/null || exit 0; for i in $(seq 1 50); do kill -0 ${pid} 2>/dev/null || exit 0; sleep 0.1; done; kill -KILL ${pid} 2>/dev/null; exit 0`
      const r = await exec(['bash', '-c', script], { user: 'root', cwd: '/', timeoutMs: 20_000 })
      if (r.code !== 0) throw new ComputerError(`Couldn’t stop it: ${lastLine(r.stderr || r.stdout)}`)
    },

    async clearCaches() {
      if (!(await isUp())) throw new ComputerError('The computer isn’t running.')
      const busy = choreRunning ? 'a maintenance chore is running' : images.busy() ? 'a new image is being made' : workReason()
      if (busy) throw new ComputerError(`Not now: ${busy}. Try again once it is done.`)
      const r = await exec(['bash', '-c', CLEAR_CACHES_SCRIPT], { user: 'root', cwd: '/', timeoutMs: 10 * 60_000 })
      if (r.code !== 0) throw new ComputerError(`Couldn’t clear the caches: ${lastLine(r.stderr || r.stdout)}`)
      return { freedBytes: parseFreed(r.stdout) }
    },

    async bake(kind, name): Promise<BakeResult> {
      if (!canBake()) throw Object.assign(new ComputerError('igor’s checkout can’t be changed from here.'), { status: 403 })
      let items = parseInventory(await readInventory(true), packageLists()).items
      if (!items.some((i) => i.kind === kind && i.name === name)) {
        await regenInventory(null, true)
        items = parseInventory(await readInventory(true), packageLists()).items
      }
      const item = items.find((i) => i.kind === kind && i.name === name)
      if (!item) throw Object.assign(new ComputerError('That install was not found in the computer.'), { status: 404 })
      let res
      try {
        res = bakeInto(PACKAGES_DIR, item)
      } catch (e) {
        throw Object.assign(new ComputerError((e as Error).message), { status: 400 })
      }
      inventoryCache = null
      if (res.added) {
        log.info(`baked ${kind} ${name} into ${res.file}`)
        refreshImage(true)
        changed()
      }
      return {
        file: res.file,
        line: res.line,
        note: res.added
          ? `Added to ${res.file} in igor’s checkout. A new computer image with it is being built on this Mac now, tested, and used once the computer is idle; until then nothing changes. From now on this Mac builds its own computer images instead of using the prebuilt ones, also after igor updates (undo the line to go back).`
          : `It’s already in ${res.file}: the next computer image has it.`,
      }
    },

    files,
    history,
    terminalUpgrade: (req, socket, head) => terminals.handleUpgrade(req, socket, head),
  }

  // ── service ──────────────────────────────────────────────────────────────────
  const service: ComputerService = {
    async status(): Promise<ComputerStatus> {
      // viewUrl depends on where the request comes from: routes.ts fills it in (http/view.ts)
      const base = { detail: null, failed: false, viewUrl: null, noView: null, takeover: openTakeover() }
      const extra = async (info: Awaited<ReturnType<typeof inspectContainer>> | null) => {
        const img = images.state()
        let updateReady = false
        if (info && info !== 'docker-down' && img.current) {
          const id = await imageId(img.current)
          updateReady = !!id && isOutdated(info, id)
        }
        const changes = vmChanges()
        return {
          image: {
            current: img.current || null,
            desired: img.desired,
            previous: img.previous,
            updateReady,
            waitingFor: updateReady ? busyReason() : null,
            phase: img.phase,
            progress: img.progress,
            error: img.error,
            notice: img.notice,
            heldBack: img.heldBack,
          },
          vm: { restartNeeded: changes.length > 0, changes },
        }
      }
      // one that tries again by itself after a failure (the health tick, every minute) may end like the last one: that stays until it gets further
      if (ensuring && !lastError) return { state: 'starting', setup: setup(), ...base, ...(await extra(null)) }
      if (statusCache && Date.now() - statusCache.at < 5_000) return { ...statusCache.value, takeover: base.takeover }
      let value: ComputerStatus
      const info = await inspectContainer()
      if (info && info !== 'docker-down' && info.status === 'running' && cdpOk) value = { ...base, state: 'running', detail: screenProblem }
      else if (info === 'docker-down' && toolsMissing()) value = { ...base, state: 'unavailable', failed: true, detail: TOOLS_MISSING }
      else value = { ...base, state: info && info !== 'docker-down' && info.status === 'running' && !lastError ? 'starting' : 'stopped', failed: !!lastError, detail: lastError }
      if (info !== 'docker-down') Object.assign(value, await extra(info))
      statusCache = { at: Date.now(), value }
      return value
    },

    addBusyCheck(check: BusyCheck) {
      busyChecks.add(check)
      return () => void busyChecks.delete(check)
    },

    async rollback(): Promise<ComputerStatus> {
      try {
        await images.rollback()
      } catch (e) {
        throw new ComputerError(e instanceof Error ? e.message : String(e))
      }
      changed()
      // the container switches now when idle; otherwise at the next idle moment (health tick)
      await applyPendingUpdate()
      return service.status()
    },

    async applyVmConfig(): Promise<ComputerStatus> {
      const profile = settings().computer.colimaProfile
      const have = readProfileConfig(profile)
      const want = desiredVmConfig()
      if (have && !vmDifferences(have, want).length) return service.status()
      const busy = busyReason()
      if (busy) throw new ComputerError(`Not now: ${busy}. Try again when the computer is idle.`)
      if (ensuring) throw new ComputerError('The computer is starting or updating; try again when that is done.')
      // restarting the VM would kill a pull, build or test running in it (and mark that image failed)
      if (images.busy()) throw new ComputerError('A new computer image is being downloaded, built or tested; try again when that is done.')
      const applying = exclusive(async () => {
        if (have) await restartVm(profile, have, want)
        await doEnsure()
      })
      applying.catch(() => {})
      await Promise.race([applying.catch(() => {}), sleep(15_000)])
      return service.status()
    },

    ensureRunning,
    ensureUp,
    settingUp: () => !!ensuring && !upReached,
    busy: () => workReason(true) ?? ownerBusy() ?? (ensuring ? 'the computer is starting or updating' : images.busy() ? 'a new image is being made' : null),

    markSuspect() {
      // a harness found the computer gone: the next ensureUp checks (and starts it) instead of trusting it
      upSeenAt = 0
      statusCache = null
    },

    tools(agent: Agent) {
      return computerTools(s, agent, { requestTakeover: (o) => takeovers.request(o) })
    },

    takeover(token: string): Takeover | null {
      return takeovers.open(token)
    },

    finishTakeover(token: string, outcome: 'done' | 'cant', note?: string) {
      return takeovers.finish(token, outcome, note)
    },

    panels,

    async memorySample() {
      if (!upFresh()) return null
      const r = await exec(['cat', '/sys/fs/cgroup/memory.peak', '/sys/fs/cgroup/memory.current'], { timeoutMs: 5_000, cwd: '/' })
      return r.code === 0 ? parseMemorySample(r.stdout) : null
    },

    proxyRoutes: () => proxy.routes(),
    handleUpgrade: (req, socket, head) => proxy.handleUpgrade(req, socket, head),

    async start() {
      if (started) return
      started = true
      disposed = false
      healthTimer = setInterval(() => void healthTick(), HEALTH_EVERY_MS)
      healthTimer.unref()
      // first, before any brain can start something there: what a crashed igor left running goes
      void sweepOrphans()
      void startHistory()
      ensureRunning().catch(() => {}) // non-blocking; status() and the tools report problems
    },

    async stop(opts = {}) {
      started = false
      disposed = true
      if (healthTimer) clearInterval(healthTimer)
      healthTimer = null
      proxy.stop()
      terminals.stop()
      history.stop()
      // without `vm` the computer keeps running, so the next igor finds it as it was
      if (opts.vm) await stopVm()
    },
  }
  return service
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** `p`, or a rejection as soon as `signal` aborts */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  let onAbort: () => void = () => {}
  return Promise.race([p, new Promise<never>((_, rej) => signal.addEventListener('abort', (onAbort = () => rej(new Error('aborted'))), { once: true }))]).finally(() =>
    signal.removeEventListener('abort', onAbort),
  )
}

function lastLine(s: string): string {
  // docker ends its errors with a hint that says nothing about them
  const lines = s
    .trim()
    .split('\n')
    .filter((l) => l.trim() && !/^(Run|See) 'docker .*--help'/.test(l))
  return (lines[lines.length - 1] ?? 'unknown error').slice(0, 300)
}
