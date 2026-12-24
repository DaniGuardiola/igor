// Updates of Claude Code and Codex in the computer, apart from igor's own and the image's. igor looks for new versions
// every hour (harness-registry.ts), offers the newest one that works with it (harness-plan.ts) and, unless the owner
// wants to say when, installs it by itself in a quiet moment, at most once a day or a week. A version is installed into a
// folder of its own on the /config volume and switched to at once (computer/runtime/igor-harness): what runs keeps its
// binary, what starts next gets the new one. The one before stays, to go back to.
import type { AgentSoftware, AgentUpdates } from '@shared/types'
import sdkPackage from '../../../node_modules/@anthropic-ai/claude-agent-sdk/package.json' with { type: 'json' }
import { bus } from '../bus'
import { settings, updateSettings } from '../config'
import { computerAbsent, exec, RUNTIME_MOUNT, type RunResult } from '../computer/docker'
import { kvGet, kvSet } from '../db'
import { logger } from '../log'
import type { Services } from '../services'
import { autoTarget, compareVersions, isPlain, keepSeen, MAX_FAILURES, offer, previousVersion, running, type Cli, type Installed, type Known, type Sdk, type Seen } from './harness-plan'
import { createRegistry, type Registry } from './harness-registry'

const log = logger('harness')

/** igor-harness in the computer */
export const HARNESS = `${RUNTIME_MOUNT}/igor-harness`
export const CLIS: Cli[] = ['claude', 'codex']
export const SOFTWARE_NAMES: Record<Cli, AgentSoftware['name']> = { claude: 'Claude Code', codex: 'Codex' }

const CHECK_EVERY_MS = 60 * 60_000
const CHECK_JITTER_MS = 10 * 60_000
const TICK_MS = 10 * 60_000
/** the first look, a few minutes after igor started (2–5) */
const FIRST_MS = [2 * 60_000, 5 * 60_000] as const
/** what the computer says is in it is asked again after this, when somebody looks */
const INSTALLED_FRESH_MS = 60_000
const INSTALL_TIMEOUT_MS = 20 * 60_000

const KV = { installed: 'harness.installed', seen: 'harness.seen', failed: 'harness.failed', auto: 'harness.auto' }

export const SDK: Sdk = { version: sdkPackage.version, claudeCodeVersion: sdkPackage.claudeCodeVersion }

/** what the owner is told when an update can't be done, or didn't work */
export class HarnessError extends Error {}

const WORDS = {
  download: 'The download didn’t work.',
  start: 'The new version didn’t start.',
  down: 'The computer isn’t running.',
  slow: 'The update took too long.',
  other: 'The update didn’t work.',
}
const STEPS: Record<string, string> = { Downloading: 'Downloading', Checking: 'Checking' }

export interface HarnessDeps {
  /** igor-harness in the computer, with these arguments */
  run(args: string[], o: { timeoutMs: number; onData?: (chunk: string, stream: 'stdout' | 'stderr') => void }): Promise<RunResult>
  registry: Registry
  now(): number
  sdk: Sdk
}

export interface Harness {
  /** what the brain's status says about its program (cheap: what's known; it may ask the computer in the background) */
  software(cli: Cli): AgentSoftware
  /** another version is in use from now on */
  onSwitch(cli: Cli, fn: () => void): void
  /** looks for updates now (and asks the computer what's in it) */
  check(): Promise<void>
  /** installs the update that's offered and uses it; resolves once it started (brains.changed says how it goes) */
  update(cli: Cli): Promise<void>
  /** goes back to the version before */
  rollback(cli: Cli): Promise<void>
  schedule(): AgentUpdates
  setSchedule(to: AgentUpdates): void
  /** the background looks and installs */
  start(): void
  stop(): void
  /** one round of the background: look when it's time, install when it's due (tests) */
  tick(): Promise<void>
  /** the update in progress is over (tests) */
  settled(): Promise<void>
}

interface State {
  installed: Installed | null
  /** when the computer was last asked */
  askedAt: number
  phase: AgentSoftware['phase']
  progress: string | null
  error: string | null
}

const defaultDeps = (): HarnessDeps => ({
  run: (args, o) => exec([HARNESS, ...args], { cwd: '/', timeoutMs: o.timeoutMs, onData: o.onData }),
  registry: createRegistry(),
  now: Date.now,
  sdk: SDK,
})

/** the last line of what failed, without the script's name */
const reasonOf = (r: RunResult) => (r.stderr.trim().split('\n').pop() ?? '').replace(/^igor-harness: /, '').slice(0, 300) || (r.timedOut ? 'it took too long' : `exit ${r.code}`)

function parseStatus(stdout: string): Partial<Record<Cli, Installed>> | null {
  try {
    const j = JSON.parse(stdout) as Record<string, Partial<Installed>>
    const out: Partial<Record<Cli, Installed>> = {}
    const version = (v: unknown) => (typeof v === 'string' && isPlain(v) ? v : null)
    for (const cli of CLIS) {
      const i = j?.[cli]
      if (!i || typeof i !== 'object') continue
      out[cli] = {
        current: version(i.current),
        previous: i.previous === 'image' ? 'image' : version(i.previous),
        image: version(i.image),
        installed: Array.isArray(i.installed) ? i.installed.filter((v): v is string => !!version(v)) : [],
      }
    }
    return out
  } catch {
    return null
  }
}

export function createHarness(s: Services, deps: Partial<HarnessDeps> = {}): Harness {
  const d = { ...defaultDeps(), ...deps }
  const kept = kvGet<Partial<Record<Cli, Installed>>>(KV.installed) ?? {}
  const state = Object.fromEntries(CLIS.map((c) => [c, { installed: kept[c] ?? null, askedAt: 0, phase: 'idle', progress: null, error: null } satisfies State])) as Record<Cli, State>
  /** Claude Code's manifests, by version (only what was found: one not there yet is asked again) */
  const tested: Record<string, string[] | null> = {}
  const listeners: Record<Cli, (() => void)[]> = { claude: [], codex: [] }
  let checkedAt: number | null = null
  let nextCheck = 0
  let job: Promise<void> | null = null
  let looking: Promise<void> | null = null
  let asking: Promise<boolean> | null = null
  let timers: NodeJS.Timeout[] = []
  let published = ''

  const seen = () => kvGet<Partial<Record<Cli, Record<string, Seen>>>>(KV.seen) ?? {}
  const failed = () => kvGet<Partial<Record<Cli, Record<string, number>>>>(KV.failed) ?? {}
  const lastAuto = () => kvGet<Partial<Record<Cli, number>>>(KV.auto) ?? {}

  const known = (cli: Cli): Known => ({ cli, installed: state[cli].installed!, seen: seen()[cli] ?? {}, tested, sdk: d.sdk })

  function software(cli: Cli): AgentSoftware {
    const st = state[cli]
    const i = st.installed
    return {
      name: SOFTWARE_NAMES[cli],
      version: i ? running(i) : null,
      update: i ? offer(known(cli)) : null,
      phase: st.phase,
      progress: st.progress,
      error: st.error,
      previous: i ? previousVersion(i) : null,
      checkedAt: checkedAt ? new Date(checkedAt).toISOString() : null,
    }
  }

  /** tells the apps when what they show changed */
  function changed() {
    const now = JSON.stringify(CLIS.map(software))
    if (now === published) return
    published = now
    bus.publish({ type: 'brains.changed' })
  }

  function set(cli: Cli, patch: Partial<State>) {
    Object.assign(state[cli], patch)
    changed()
  }

  /** asks the computer what's in it; false: it isn't up (it's never started for this) */
  function askComputer(): Promise<boolean> {
    asking ??= (async () => {
      for (const cli of CLIS) state[cli].askedAt = d.now()
      const r = await d.run(['status'], { timeoutMs: 20_000 })
      const got = r.code === 0 ? parseStatus(r.stdout) : null
      if (!got) {
        if (!computerAbsent(r.stderr)) log.debug(`igor-harness status: ${reasonOf(r)}`)
        return false
      }
      for (const cli of CLIS) if (got[cli]) state[cli].installed = got[cli]
      kvSet(KV.installed, Object.fromEntries(CLIS.map((c) => [c, state[c].installed])))
      changed()
      return true
    })().finally(() => (asking = null))
    return asking
  }

  function remember(cli: Cli, v: { version: string; deprecated: boolean }) {
    if (!isPlain(v.version)) return
    const all = seen()
    const mine = (all[cli] ??= {})
    mine[v.version] = { firstSeen: mine[v.version]?.firstSeen ?? d.now(), deprecated: v.deprecated }
    kvSet(KV.seen, all)
  }

  /** npm's latest of each, Claude Code's manifests, and what's in the computer. What was known stays when something can't be asked. */
  function look(): Promise<void> {
    looking ??= (async () => {
      for (const cli of CLIS) {
        try {
          remember(cli, await d.registry.version(cli, 'latest'))
        } catch (e) {
          log.debug(`couldn't look for a new ${SOFTWARE_NAMES[cli]}: ${(e as Error)?.message ?? e}`)
        }
      }
      await askComputer()
      const all = seen()
      for (const v of Object.keys(all.claude ?? {})) {
        if (tested[v] || (d.sdk && compareVersions(v, d.sdk.claudeCodeVersion) <= 0)) continue
        try {
          const list = await d.registry.tested(v)
          if (list) tested[v] = list
        } catch (e) {
          log.debug(`couldn't read the Claude Code ${v} manifest: ${(e as Error)?.message ?? e}`)
        }
      }
      for (const cli of CLIS) {
        const i = state[cli].installed
        if (i && all[cli]) all[cli] = keepSeen(all[cli], i, d.now())
      }
      kvSet(KV.seen, all)
      checkedAt = d.now()
      changed()
    })().finally(() => (looking = null))
    return looking
  }

  function failure(cli: Cli, version: string) {
    const all = failed()
    const mine = (all[cli] ??= {})
    mine[version] = (mine[version] ?? 0) + 1
    kvSet(KV.failed, all)
  }

  function triedAuto(cli: Cli) {
    kvSet(KV.auto, { ...lastAuto(), [cli]: d.now() })
  }

  function switched(cli: Cli) {
    for (const fn of listeners[cli]) {
      try {
        fn()
      } catch (e) {
        log.warn(`after switching ${SOFTWARE_NAMES[cli]}`, e)
      }
    }
  }

  /**
   * Installs `version` (or switches to the image's) and uses it. `auto`: igor does it by itself, so only when nobody is busy,
   * also right before it switches, and something in the way (busy, the computer down, npm can't be asked) isn't a failure:
   * it's tried again later.
   */
  async function install(cli: Cli, version: string, auto: boolean): Promise<void> {
    const name = `${SOFTWARE_NAMES[cli]} ${version}`
    const isImage = version === state[cli].installed?.image
    const drop = () => set(cli, { phase: 'idle', progress: null })
    const fail = (words: string, why: string, counts = true) => {
      if (counts) failure(cli, version)
      if (auto) triedAuto(cli)
      log.info(`${name} didn't install: ${why}`)
      set(cli, { phase: 'failed', progress: null, error: words })
    }
    set(cli, { phase: 'installing', progress: null, error: null })
    if (!isImage) {
      if (auto) {
        // withdrawn meanwhile?
        try {
          const now = await d.registry.version(cli, version)
          remember(cli, now)
          if (now.deprecated) return drop()
        } catch {
          return drop()
        }
        if (s.computer.busy()) return drop()
      }
      const r = await d.run(['install', cli, version], {
        timeoutMs: INSTALL_TIMEOUT_MS,
        onData: (chunk, stream) => {
          if (stream !== 'stdout') return
          const step = chunk.trim().split('\n').pop()?.trim() ?? ''
          if (STEPS[step]) set(cli, { progress: STEPS[step] })
        },
      })
      if (r.code !== 0) {
        if (computerAbsent(r.stderr)) return auto ? drop() : fail(WORDS.down, 'the computer isn’t running', false)
        log.debug(`igor-harness install ${cli} ${version}:\n${r.stderr.slice(-2_000)}`)
        return fail(r.timedOut ? WORDS.slow : r.code === 3 ? WORDS.download : r.code === 4 ? WORDS.start : WORDS.other, reasonOf(r))
      }
    }
    // it stays installed, and is switched to next time
    if (auto && s.computer.busy()) return drop()
    set(cli, { progress: 'Switching' })
    const u = await d.run(['use', cli, isImage ? 'image' : version], { timeoutMs: 30_000 })
    if (u.code !== 0) return fail(computerAbsent(u.stderr) ? WORDS.down : WORDS.other, reasonOf(u), !computerAbsent(u.stderr))
    if (auto) triedAuto(cli)
    log.info(`${name} is in use${auto ? ' (updated by itself)' : ''}`)
    await askComputer()
    switched(cli)
    set(cli, { phase: 'idle', progress: null, error: null })
    void d.run(['prune', cli], { timeoutMs: 120_000 }).then((p) => {
      const removed = p.stdout.trim()
      if (removed) log.info(`${SOFTWARE_NAMES[cli]}: ${removed.split('\n').join(', ')}`)
    })
  }

  function begin(cli: Cli, version: string, auto: boolean): Promise<void> {
    const p = install(cli, version, auto).catch((e) => {
      log.warn(`updating ${SOFTWARE_NAMES[cli]} failed`, e)
      set(cli, { phase: 'failed', progress: null, error: WORDS.other })
    })
    job = p.finally(() => (job = null))
    return job
  }

  async function autoUpdate() {
    const schedule = settings().updates.agents
    if (schedule === 'manual') return
    for (const cli of CLIS) {
      if (job) return
      if (!state[cli].installed) continue
      const target = autoTarget({ ...known(cli), schedule, now: d.now(), lastAuto: lastAuto()[cli] ?? null, failures: failed()[cli] ?? {}, busy: s.computer.busy() })
      if (target) await begin(cli, target, true)
    }
  }

  async function tick() {
    try {
      if (d.now() >= nextCheck) {
        nextCheck = d.now() + CHECK_EVERY_MS + (Math.random() * 2 - 1) * CHECK_JITTER_MS
        await look()
      }
      await autoUpdate()
    } catch (e) {
      log.warn('looking for updates of Claude Code and Codex failed', e)
    }
  }

  return {
    software(cli) {
      const st = state[cli]
      if (!job && d.now() - st.askedAt > INSTALLED_FRESH_MS && (!st.installed || st.phase === 'idle')) void askComputer()
      return software(cli)
    },
    onSwitch(cli, fn) {
      listeners[cli].push(fn)
    },
    async check() {
      const quiet = CLIS.filter((c) => state[c].phase !== 'installing')
      for (const cli of quiet) set(cli, { phase: 'checking', error: null })
      try {
        await look()
      } finally {
        for (const cli of quiet) if (state[cli].phase === 'checking') set(cli, { phase: 'idle' })
      }
    },
    async update(cli) {
      if (job) throw new HarnessError('An update is running.')
      await s.computer.ensureUp()
      if (!(await askComputer())) throw new HarnessError(WORDS.down)
      const target = offer(known(cli))
      if (!target) throw new HarnessError('There’s no update.')
      if (job) throw new HarnessError('An update is running.')
      void begin(cli, target, false)
    },
    async rollback(cli) {
      if (job) throw new HarnessError('An update is running.')
      await s.computer.ensureUp()
      if (!(await askComputer())) throw new HarnessError(WORDS.down)
      const i = state[cli].installed!
      const to = i.previous
      if (!to) throw new HarnessError('There’s no previous version.')
      const from = running(i)
      const r = await d.run(['use', cli, to], { timeoutMs: 30_000 })
      if (r.code !== 0) {
        log.info(`couldn't go back to the previous ${SOFTWARE_NAMES[cli]}: ${reasonOf(r)}`)
        throw new HarnessError(computerAbsent(r.stderr) ? WORDS.down : 'Going back didn’t work.')
      }
      // what the owner went back from isn't installed by itself again
      if (from && from !== i.image) {
        const all = failed()
        ;(all[cli] ??= {})[from] = MAX_FAILURES
        kvSet(KV.failed, all)
      }
      log.info(`${SOFTWARE_NAMES[cli]} went back to ${to === 'image' ? `the image's ${i.image}` : to}`)
      await askComputer()
      switched(cli)
      set(cli, { phase: 'idle', progress: null, error: null })
    },
    schedule: () => settings().updates.agents,
    setSchedule(to) {
      updateSettings({ updates: { agents: to } })
      log.info(`Claude Code and Codex update ${to === 'manual' ? 'when asked' : to}`)
    },
    start() {
      if (timers.length) return
      const first = FIRST_MS[0] + Math.random() * (FIRST_MS[1] - FIRST_MS[0])
      const t = setTimeout(() => {
        void tick()
        const every = setInterval(() => void tick(), TICK_MS)
        every.unref()
        timers.push(every)
      }, first)
      t.unref()
      timers = [t]
    },
    stop() {
      for (const t of timers) clearTimeout(t)
      timers = []
    },
    tick,
    settled: async () => {
      while (job) await job
    },
  }
}
