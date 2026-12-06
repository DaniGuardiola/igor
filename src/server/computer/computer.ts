// igor's computer: one long-lived Docker container (Colima profile "igor") with an XFCE desktop,
// Google Chrome on CDP and agent-browser. This module keeps it running and healthy, exposes the
// agents' computer tools, takeovers and the live-view proxy.
import fs from 'node:fs'
import path from 'node:path'
import type { Agent, ComputerStatus, Takeover } from '@shared/types'
import { bus } from '../bus'
import { IS_DEV, paths, settings, updateSettings } from '../config'
import { getDb, kvGet, kvSet } from '../db'
import { logger } from '../log'
import type { ComputerService, Services } from '../services'
import { binds, CDP_PORT, CHROME_PROFILE, colima, configHash, docker, dockerContext, exec, findBinary, IGOR_RUN, IMAGE_DIR, run, runArgs, VIEW_PORT } from './docker'
import { type BusyCheck, createImageManager, IMAGE_POLL_MS, rolloutDecision } from './image'
import { imageHash, imageRepo } from './image-hash'
import { createProxy, VIEW_PREFIX } from './proxy'
import { ingestTabLists, READ_TAB_LISTS, remapByUrl, staleTabs, type TabMap } from './tabs'
import { createTakeovers, openTakeover, takeoverFlagArgv } from './takeover'
import { computerTools } from './tools'
import { colimaApplyArgs, colimaCreateArgs, desiredVmConfig, ensureMountDirs, readProfileConfig, vmDifferences, vmMemoryGiB } from './vm'
import { ownerTimezone } from '../owner'

const log = logger('computer')

/**
 * Where the web app embeds the live view: its own origin (settings().computer.viewOrigin, e.g.
 * https://igor-computer.example.org/computer/), so the container's pages never run as igor's origin.
 * In development, or with no view host set, igor's host serves it locally.
 */
export const liveViewUrl = () => {
  const origin = settings().computer.viewOrigin.replace(/\/+$/, '')
  return IS_DEV || !origin ? VIEW_PREFIX : `${origin}${VIEW_PREFIX}`
}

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
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  return { inWindow: minutes >= 4 * 60 + 30 && minutes < 5 * 60 + 30, date: `${parts.year}-${parts.month}-${parts.day}` }
}

/** A failure with a message fit for the owner / the agent. */
class ComputerError extends Error {}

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
  let lastError: string | null = null
  let cdpOk = false
  let cdpFailures = 0
  let lastActivity = 0
  let lastNightly = ''
  let healthTimer: NodeJS.Timeout | null = null
  let ticking = false
  let started = false
  /** set by stop() (shutdown): waits end early */
  let disposed = false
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

  const proxy = createProxy({ port: VIEW_PORT, statusLine: () => phaseText() || lastError || 'Give it a moment.' })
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

  const images = createImageManager({
    docker,
    runTest: runImageTest,
    hash: () => imageHash(paths.repo),
    imageRepo: () => imageRepo(process.env, settings().computer.imageRepo),
    imageDir: IMAGE_DIR,
    getCurrent: () => settings().computer.image,
    setCurrent: (tag) => updateSettings({ computer: { image: tag } }),
    store: { get: kvGet, set: kvSet },
    onChange: changed,
    log,
  })

  /** an assistant is working, or a harness is live in the computer (a busy check says so), or null */
  function workReason(): string | null {
    try {
      if (getDb().prepare(`SELECT 1 FROM run WHERE status = 'running' LIMIT 1`).get()) return 'an assistant is working'
    } catch {}
    for (const check of busyChecks) {
      try {
        const r = check()
        if (r) return r
      } catch (e) {
        log.warn('a busy check failed', e)
      }
    }
    return null
  }

  /** why the container shouldn't be recreated right now (a turn, a takeover, recent use), or null */
  function busyReason(): string | null {
    if (openTakeover()) return 'a takeover is open'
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

  async function ensureDocker() {
    if (await dockerUp()) return
    const profile = settings().computer.colimaProfile
    if (findBinary('colima') === 'colima' && findBinary('docker') === 'docker') throw new ComputerError('Docker and Colima are not installed on this Mac.')
    const existing = readProfileConfig(profile)
    let r
    if (!existing) {
      // fresh install: create the VM, sized for this Mac, sharing only igor's folders
      const want = desiredVmConfig()
      phase = `Creating the Linux VM (Colima "${profile}", ${want.cpus} CPUs, ${want.memoryGiB} GiB)`
      changed()
      ensureMountDirs(want.mounts)
      log.info(`creating colima profile ${profile}: ${want.cpus} CPUs, ${want.memoryGiB} GiB memory, ${want.diskGiB} GiB disk`)
      r = await colima(colimaCreateArgs(profile, want), { timeoutMs: 15 * 60_000 })
    } else {
      phase = `Starting the Linux VM (Colima "${profile}")`
      changed()
      ensureMountDirs(existing.mounts.filter((m) => m.location.startsWith(paths.home)))
      log.info(`docker context ${dockerContext()} is down; starting colima ${profile}`)
      r = await colima(['start', profile], { timeoutMs: 5 * 60_000 })
    }
    if (r.code !== 0) throw new ComputerError(`Colima "${profile}" did not start: ${lastLine(r.stderr || r.stdout)}`)
    if (!(await dockerUp())) throw new ComputerError(`Colima "${profile}" started but Docker doesn't answer.`)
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
    phase = 'Getting the computer ready (first time only, takes a few minutes)'
    changed()
    lastImageCheck = Date.now()
    const st = await images.ensure(retry)
    const got = await imageId(settings().computer.image)
    if (!got) throw new ComputerError(`The computer image isn't ready: ${st.error ?? st.notice ?? 'unknown error'}`)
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
    const [status, image, labels] = r.stdout.trim().split('\n').map((x) => {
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

  async function createContainer() {
    phase = 'Creating the computer'
    changed()
    // bind sources must exist, or docker refuses the mount
    for (const b of binds()) fs.mkdirSync(b.source, { recursive: true })
    const r = await docker(['run', ...runArgs(settings().computer.image)], { timeoutMs: 120_000 })
    if (r.code !== 0) throw new ComputerError(`Couldn't start the computer container: ${lastLine(r.stderr)}`)
    markUp()
  }

  /** the container runs another image or shape than the code asks for */
  const isOutdated = (info: ContainerInfo, image: string) => info.image !== image || info.config !== configHash()

  async function recreate(why: string) {
    log.info(`recreating the computer container (${why}); the volumes are kept`)
    phase = 'Updating the computer'
    changed()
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
        throw new ComputerError('The computer stopped while it was starting.')
      }
      if (alive) return true
      await sleep(2_000)
    }
    return false
  }

  async function doEnsure(retryImage = false) {
    phase = 'Connecting to Docker'
    await ensureDocker()
    phase = 'Checking the computer image'
    const info = await inspectContainer()
    if (info === 'docker-down') throw new ComputerError("Docker stopped answering while starting the computer.")
    // null = no tested image yet: the container there is keeps running while the first one is made
    const image = await currentImage(!!info, retryImage)
    const outdated = !!info && image != null && isOutdated(info, image)
    const decision = rolloutDecision({ exists: !!info, running: info?.status === 'running', outdated, busy: busyReason() })
    if (decision === 'create') await createContainer()
    else if (decision === 'recreate') await recreate('new image or settings')
    else if (decision === 'start' || (decision === 'wait' && info?.status !== 'running')) {
      phase = 'Starting the computer'
      changed()
      const r = await docker(['start', container()], { timeoutMs: 60_000 })
      if (r.code !== 0) throw new ComputerError(`Couldn't start the computer container: ${lastLine(r.stderr)}`)
    }
    // harnesses can start now; Chrome (the browser, not the brains) may take a while longer
    markUp()
    phase = 'Waiting for Chrome'
    changed()
    cdpOk = await waitForChrome(120_000)
    if (!cdpOk) throw new ComputerError('The computer is up but Chrome is not answering yet.')
    cdpFailures = 0
  }

  /** run `fn` as the one start/update in progress (status shows "starting") */
  function exclusive(fn: () => Promise<void>): Promise<void> {
    if (ensuring) return ensuring
    upReached = false
    containerUp = new Promise<void>((r) => {
      markUp = () => {
        upReached = true
        upSeenAt = Date.now()
        r()
      }
    })
    ensuring = (async () => {
      try {
        await fn()
        lastError = null
        log.info('computer is running')
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
        log.warn(`computer not ready: ${lastError}`)
        throw e instanceof ComputerError ? e : new ComputerError(lastError)
      } finally {
        phase = ''
        ensuring = null
        changed()
      }
    })()
    return ensuring
  }

  /** an outdated container (new tested image, new shape) is recreated once nothing is busy */
  async function applyPendingUpdate() {
    if (ensuring || images.busy()) return
    const image = await imageId(settings().computer.image)
    if (!image) return
    const info = await inspectContainer()
    if (!info || info === 'docker-down' || info.status !== 'running' || !isOutdated(info, image)) return
    const busy = busyReason()
    if (busy) return
    await exclusive(async () => {
      await recreate('update ready and the computer is idle')
      phase = 'Waiting for Chrome'
      changed()
      cdpOk = await waitForChrome(120_000)
      if (!cdpOk) throw new ComputerError('The computer was updated but Chrome is not answering yet.')
    }).catch(() => {})
  }

  /** start the computer if needed; `retryImage` (the owner's Start) retries a failed image now */
  function ensureRunning(opts: { retryImage?: boolean } = {}): Promise<void> {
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
            await abortable(ensuring.catch(() => {}), opts.signal)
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
    const { close, map } = staleTabs(tabs, pages.map((p) => p.id), Date.now())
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
      await collectTabs()
      // agents work in the computer through their harnesses: that is its use (nightly restart, updates)
      if (workReason()) lastActivity = Date.now()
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

  // ── service ──────────────────────────────────────────────────────────────────
  const service: ComputerService = {
    async status(): Promise<ComputerStatus> {
      const base = { viewUrl: liveViewUrl(), takeover: openTakeover() }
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
      if (ensuring) return { state: 'starting', detail: phaseText() || 'Starting', ...base, ...(await extra(null)) }
      if (statusCache && Date.now() - statusCache.at < 5_000) return { ...statusCache.value, takeover: base.takeover }
      let value: ComputerStatus
      const info = await inspectContainer()
      if (info === 'docker-down') {
        const missing = findBinary('docker') === 'docker' && findBinary('colima') === 'colima'
        value = missing
          ? { state: 'unavailable', detail: 'Docker and Colima are not installed on this Mac.', ...base }
          : { state: 'stopped', detail: lastError ?? `Docker (Colima "${settings().computer.colimaProfile}") isn't running.`, ...base }
      } else if (!info) value = { state: 'stopped', detail: lastError ?? "The computer hasn't been created yet.", ...base }
      else if (info.status !== 'running') value = { state: 'stopped', detail: lastError ?? `The computer is ${info.status}.`, ...base }
      else if (!cdpOk) value = { state: 'starting', detail: lastError ?? 'Chrome is starting', ...base }
      else value = { state: 'running', detail: null, ...base }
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
        if (have) {
          phase = `Restarting the Linux VM (Colima "${profile}") with its new settings`
          changed()
          ensureMountDirs(want.mounts)
          log.info(`applying colima ${profile} settings: ${vmDifferences(have, want).join('; ')}`)
          const stop = await colima(['stop', profile], { timeoutMs: 5 * 60_000 })
          if (stop.code !== 0) throw new ComputerError(`Colima "${profile}" did not stop: ${lastLine(stop.stderr || stop.stdout)}`)
          cdpOk = false
          const start = await colima(colimaApplyArgs(profile, want, have), { timeoutMs: 15 * 60_000 })
          if (start.code !== 0) throw new ComputerError(`Colima "${profile}" did not start again: ${lastLine(start.stderr || start.stdout)}`)
        }
        await doEnsure()
      })
      applying.catch(() => {})
      await Promise.race([applying.catch(() => {}), sleep(15_000)])
      return service.status()
    },

    ensureRunning,
    ensureUp,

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
      ensureRunning().catch(() => {}) // non-blocking; status() and the tools report problems
    },

    async stop() {
      // the container is persistent: leave it running, just stop watching it
      started = false
      disposed = true
      if (healthTimer) clearInterval(healthTimer)
      healthTimer = null
      proxy.stop()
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

/** docker says the container isn't there or isn't running (so nothing runs in it) */
const computerAbsent = (stderr: string) => /no such container|is not running|is restarting|cannot connect to the docker daemon/i.test(stderr)

function lastLine(s: string): string {
  const lines = s.trim().split('\n').filter(Boolean)
  return (lines[lines.length - 1] ?? 'unknown error').slice(0, 300)
}
