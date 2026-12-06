// ChatGPT brain: TanStack AI `chat()` with the Codex harness adapter. Codex runs inside igor's
// computer (one `codex exec` per turn through the "docker" sandbox provider in codex-sandbox.ts,
// resumed by Codex thread id), signed in there with the owner's ChatGPT plan (CODEX_HOME=/config/.codex
// on the computer's volume; igor never reads or copies its auth.json). Codex works with its own shell
// and apply_patch in the machine; igor's tools reach it as TanStack server tools over a per-turn
// bridge on the Mac's loopback and run through the registry.
import { agentFolder } from '../agents/folder'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { chat, toolDefinition, type JSONSchema, type ModelMessage } from '@tanstack/ai'
import { codexText } from '@tanstack/ai-codex'
import { defineSandbox, withSandbox } from '@tanstack/ai-sandbox'
import type { ChatGptLogin } from '@shared/api'
import type { Agent, BrainStatus, Effort, Message } from '@shared/types'
import { bus } from '../bus'
import { paths, settings } from '../config'
import { exec, IGOR_RUN, workspaceDir } from '../computer/docker'
import { browserSession } from '../computer/tools'
import { logger } from '../log'
import type { Services } from '../services'
import type { ToolContext, ToolDef } from '../tools/types'
import { CheckGate, runCheck, type CheckOutcome } from './codex-check'
import { DeviceLogin } from './codex-login'
import { CODEX_BIN, CODEX_HOME, computerProcesses, dockerSandbox, redact, sessionName, withLoopbackBridge, type ComputerProcessDeps } from './codex-sandbox'
import { chatgptErrorMessage, classifyText, computerDownMessage, type BrainErrorClass } from './errors'
import type { AguiEvent, Brain, BrainInput, BrainSession, OpenSessionOptions } from './types'
import { ownerTimezone } from '../owner'

const log = logger('chatgpt')

const TURN_TIMEOUT_MS = 60 * 60_000
/** Codex waits this long for one igor tool call (approvals can take 30 min). */
const TOOL_TIMEOUT_SEC = 45 * 60
const HISTORY_LIMIT = 30
/** A real sign-in check runs when nothing proved the login works for this long. */
const CHECK_INTERVAL_MS = 6 * 60 * 60_000
/** After a check that couldn't tell (network, timeout), wait this long before the next one. */
const CHECK_RETRY_MS = 30 * 60_000
const CHECK_TIMEOUT_MS = 90_000
/** status() never waits longer than this for the computer's answer. */
const STATUS_WAIT_MS = 1_000
/** how long a signed-in probe stays fresh; while signed out every status asks again (a new login shows at once) */
const PROBE_FRESH_MS = 60_000
/** igor-run sessions of the background check and the device sign-in */
const CHECK_SESSION = 'codex-check'
const LOGIN_SESSION = 'codex-login'

const FALLBACK_MODELS = [
  { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
  { id: 'gpt-6-sol', name: 'GPT-6-Sol' },
  { id: 'gpt-6-luna', name: 'GPT-6-Luna' },
]

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const toml = (s: string) => JSON.stringify(s)

/** Codex's own tools: shell (+ unified exec) on, so it works in the computer like Claude does. */
const FEATURES_ON = ['shell_tool', 'unified_exec']
/** Off: Codex's agents, apps/plugins, its own browser and computer use (the computer has `browser`), memories (igor owns memory). */
const FEATURES_OFF = ['multi_agent', 'multi_agent_v2', 'apps', 'plugins', 'image_generation', 'computer_use', 'browser_use', 'goals', 'hooks', 'memories', 'tool_suggest', 'skill_search']

const features = () => ({
  ...Object.fromEntries(FEATURES_ON.map((f) => [`features.${f}`, 'true'])),
  ...Object.fromEntries(FEATURES_OFF.map((f) => [`features.${f}`, 'false'])),
})

export function codexConfig(o: { effort: Effort; instructionsFile: string }): Record<string, string> {
  return {
    ...features(),
    include_apply_patch_tool: 'true',
    // igor's prompt is the instructions; no AGENTS.md pickup from the workspace
    project_doc_max_bytes: '0',
    model_reasoning_effort: toml(o.effort),
    model_instructions_file: toml(o.instructionsFile),
    check_for_update_on_startup: 'false',
    'mcp_servers.tanstack.tool_timeout_sec': String(TOOL_TIMEOUT_SEC),
    'mcp_servers.tanstack.startup_timeout_sec': '30',
  }
}

/** Environment of Codex in the computer (on top of the image's ENV). No API keys: the plan login only. */
export function codexEnv(agent: Pick<Agent, 'slug' | 'mainThreadId'>, threadId: string): Record<string, string> {
  return {
    CODEX_HOME,
    TZ: ownerTimezone(),
    // the agent's own tabs in the computer's Chrome (the `browser` wrapper)
    AGENT_BROWSER_SESSION: browserSession(agent, threadId),
    NO_COLOR: '1',
  }
}

/** docker failed to reach the computer (container stopped, VM down), as opposed to Codex failing. */
export function computerDown(text: string): boolean {
  return /No such container|is not running|is restarting|Cannot connect to the Docker daemon|error during connect|context "[^"]*" (?:does not exist|not found)|docker: command not found|ENOENT.*docker/i.test(text)
}

/** What the computer says about Codex's sign-in (one exec). */
export interface Probe {
  /** auth.json mtime (ms), null when there is none */
  mtime: number | null
  loggedIn: boolean
  /** why it's not known to be signed in, when that's not simply "signed out" */
  detail: string | null
  /** the plan's models from Codex's cache, when it has them */
  models: { id: string; name: string }[] | null
  /** the computer couldn't be reached: why */
  down: string | null
}

const PROBE_SCRIPT = `
h=${CODEX_HOME}; f=$h/auth.json
mkdir -p "$h" 2>/dev/null
printf 'mtime\\t%s\\n' "$(stat -c %.3Y "$f" 2>/dev/null || echo none)"
printf 'models\\t%s\\n' "$(jq -c '[.models[]? | select(.slug and .visibility == "list") | {id: .slug, name: (.display_name // .slug)}]' "$h/models_cache.json" 2>/dev/null)"
if [ -f "$f" ]; then printf 'login\\t%s\\n' "$(timeout 15 ${CODEX_BIN} login status 2>&1 | tr '\\n' ' ')"; fi
`

/** Parse the probe's output (see PROBE_SCRIPT). */
export function parseProbe(r: { code: number | null; stdout: string; stderr: string }): Probe {
  const fields = new Map<string, string>()
  for (const line of r.stdout.split('\n')) {
    const i = line.indexOf('\t')
    if (i > 0) fields.set(line.slice(0, i), line.slice(i + 1).trim())
  }
  if (!fields.has('mtime')) {
    const why = (r.stderr || r.stdout).trim().split('\n').pop() || `exit code ${r.code}`
    if (r.code === null || computerDown(r.stderr)) return { mtime: null, loggedIn: false, detail: null, models: null, down: why.slice(0, 300) }
    return { mtime: null, loggedIn: false, detail: `Couldn't ask Codex for its sign-in: ${why.slice(0, 300)}`, models: null, down: null }
  }
  const m = Number(fields.get('mtime'))
  const mtime = Number.isFinite(m) ? Math.round(m * 1000) : null
  let models: Probe['models'] = null
  try {
    const list = JSON.parse(fields.get('models') || 'null')
    if (Array.isArray(list) && list.length) models = list.filter((x) => x && typeof x.id === 'string').map((x) => ({ id: x.id, name: String(x.name || x.id) }))
  } catch {}
  const login = fields.get('login')
  if (mtime === null || login === undefined) return { mtime, loggedIn: false, detail: null, models, down: null }
  if (/logged in/i.test(login) && !/not logged in/i.test(login)) return { mtime, loggedIn: true, detail: null, models, down: null }
  if (/not logged in/i.test(login)) return { mtime, loggedIn: false, detail: null, models, down: null }
  return { mtime, loggedIn: false, detail: `Couldn't ask Codex for its sign-in: ${login.slice(0, 300)}`, models, down: null }
}

/** One exec in the computer: auth.json's mtime, the model cache, `codex login status`. Never throws. */
export async function probeComputer(): Promise<Probe> {
  const r = await exec(['bash', '-c', PROBE_SCRIPT], { timeoutMs: 25_000, cwd: '/config', head: 20_000, tail: 2_000 })
  return parseProbe(r)
}

interface Health {
  /** the last probe and when it was taken */
  login: (Probe & { at: number }) | null
  /** the last probe that reached the computer (what is known while it is down) */
  lastUp: Probe | null
  /** the plan's models, as last seen */
  models: { id: string; name: string }[] | null
  rateLimitedUntil: number
  signedOutSeen: boolean
  /**
   * auth.json's mtime when a run (or a sign-in check) failed with an auth error (-1: there was no
   * file). `codex login status` only checks that the file exists, so the brain stays "signed out"
   * until the file changes (a new login). `deadPending`: the next probe records it.
   */
  deadAuthMtime: number | null
  deadPending: boolean
  /** when the real sign-in check may run; marked ok by every finished turn */
  gate: CheckGate
  /** ChatGPT turns running right now (no sign-in check meanwhile: two token refreshes could race) */
  turns: number
}

/** The sign-in really failed: stay signed out until auth.json changes (the next probe notes its mtime). */
function markSignedOut(health: Health): void {
  health.signedOutSeen = true
  health.deadPending = true
  health.login = null
  bus.publish({ type: 'brains.changed' })
}

/** One tiny `codex exec` in the computer that goes through Codex's token refresh; no tools, no saved session. */
export function spawnCheck(deps: ComputerProcessDeps = computerProcesses): ChildProcess {
  const model = settings().codex.defaultModel
  const instructions = '/tmp/igor-codex-check.md'
  const config = {
    ...features(),
    'features.shell_tool': 'false',
    'features.unified_exec': 'false',
    project_doc_max_bytes: '0',
    model_reasoning_effort: toml('low'),
    model_instructions_file: toml(instructions),
    check_for_update_on_startup: 'false',
  }
  const args = [
    'exec',
    '--json',
    '--ephemeral',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '--sandbox',
    'read-only',
    '-m',
    model,
    ...Object.entries(config).flatMap(([k, v]) => ['-c', `${k}=${v}`]),
    'ok?',
  ]
  const script = `printf 'Reply with the single word: ok\\n' > ${instructions} && cd /tmp && exec ${CODEX_BIN} ${args.map(q).join(' ')} < /dev/null`
  return deps.spawn([IGOR_RUN, CHECK_SESSION, 'bash', '-c', script], { env: { CODEX_HOME, NO_COLOR: '1' }, secretEnv: {} })
}

function spawnDeviceLogin(deps: ComputerProcessDeps): ChildProcess {
  const child = deps.spawn([IGOR_RUN, LOGIN_SESSION, 'bash', '-c', `mkdir -p ${CODEX_HOME} && exec ${CODEX_BIN} login --device-auth`], {
    env: { CODEX_HOME, NO_COLOR: '1' },
    secretEnv: {},
  })
  child.stdin?.on('error', () => {})
  child.stdin?.end()
  return child
}

export interface ChatgptBrainOptions {
  /** the real sign-in check; replaced in tests */
  check?: (signal: AbortSignal) => Promise<CheckOutcome>
  /** starts `codex login --device-auth` in the computer; replaced in tests */
  spawnLogin?: () => ChildProcess
  /** asks the computer about the sign-in; replaced in tests */
  probe?: () => Promise<Probe>
  /** how processes start and stop in the computer, the workspace folder and the codex binary; tests run them locally */
  computer?: { deps?: ComputerProcessDeps; workspace?: (slug: string) => string; codex?: string }
}

export function createChatgptBrain(s: Services, o: ChatgptBrainOptions = {}): Brain {
  const health: Health = {
    login: null,
    lastUp: null,
    models: null,
    rateLimitedUntil: 0,
    signedOutSeen: false,
    deadAuthMtime: null,
    deadPending: false,
    gate: new CheckGate({ intervalMs: CHECK_INTERVAL_MS, retryMs: CHECK_RETRY_MS }),
    turns: 0,
  }
  const deps = o.computer?.deps ?? computerProcesses
  const checkAbort = new AbortController()
  const check =
    o.check ??
    (async (signal: AbortSignal): Promise<CheckOutcome> => {
      // like every igor-run start: the computer is up and igor's startup sweep is done
      try {
        await s.computer?.ensureUp({ signal })
      } catch {
        return 'inconclusive'
      }
      return runCheck(() => spawnCheck(deps), { timeoutMs: CHECK_TIMEOUT_MS, signal, onKill: () => void deps.kill(CHECK_SESSION).catch(() => {}) })
    })
  const probe = o.probe ?? probeComputer
  let probeInflight: Promise<void> | null = null
  let stopped = false

  let busyCheckAdded = false
  const deviceLogin = new DeviceLogin({
    spawn: async () => {
      // a sign-in in progress holds off container updates (it would die with the container)
      if (!busyCheckAdded && s.computer) {
        busyCheckAdded = true
        s.computer.addBusyCheck(() => (deviceLogin.busy() ? 'ChatGPT is being signed in' : null))
      }
      if (o.spawnLogin) return o.spawnLogin()
      // the computer runs (started now if it isn't), and igor's startup sweep won't kill this
      await s.computer?.ensureUp()
      return spawnDeviceLogin(deps)
    },
    // the docker client dying doesn't stop `codex login` in the computer
    onKill: o.spawnLogin ? undefined : () => void deps.kill(LOGIN_SESSION).catch(() => {}),
    onSuccess: () => {
      log.info('ChatGPT sign-in finished')
      health.deadAuthMtime = null
      health.deadPending = false
      health.signedOutSeen = false
      health.login = null
      health.rateLimitedUntil = 0
      health.gate.markOk()
    },
    onEnd: (outcome, detail) => {
      // (the output holds the one-time code: only log it when Codex failed on its own)
      if (outcome !== 'success') log.info(`ChatGPT sign-in ended: ${outcome}${outcome === 'failed' && detail ? ` (${detail})` : ''}`)
      // A new login was written (or Codex removed the old one when the sign-in started): ask again.
      health.login = null
      bus.publish({ type: 'brains.changed' })
    },
  })

  /** one probe, shared by concurrent callers; publishes when the answer changes */
  const refreshProbe = (): Promise<void> => {
    probeInflight ??= probe()
      .catch((e): Probe => ({ mtime: null, loggedIn: false, detail: `Couldn't ask Codex for its sign-in: ${(e as Error)?.message ?? e}`, models: null, down: null }))
      .then((r) => {
        const before = health.login
        health.login = { at: Date.now(), ...r }
        if (!r.down) health.lastUp = r
        if (r.models) health.models = r.models
        if (health.deadPending && !r.down) {
          health.deadPending = false
          health.deadAuthMtime = r.mtime ?? -1
        }
        if (r.loggedIn && health.deadAuthMtime === null) health.signedOutSeen = false
        // no answer before (first probe, or one after a sign-in or a failure): status() may have said
        // "checking" meanwhile, so the real answer is always published
        if (!before || before.loggedIn !== r.loggedIn || !!before.down !== !!r.down) bus.publish({ type: 'brains.changed' })
      })
      .finally(() => {
        probeInflight = null
      })
    return probeInflight
  }

  const startCheck = () => {
    if (stopped || health.turns > 0 || deviceLogin.busy()) return
    health.gate.maybeRun(
      () => check(checkAbort.signal),
      (r) => {
        if (stopped) return
        if (r === 'signed_out') {
          log.warn('ChatGPT sign-in check failed: the login is dead')
          markSignedOut(health)
        } else if (r === 'rate_limited') {
          health.rateLimitedUntil = Date.now() + 15 * 60_000
          bus.publish({ type: 'brains.changed' })
        } else if (r === 'inconclusive') {
          log.info('ChatGPT sign-in check was inconclusive; trying again later')
        }
      },
    )
  }

  return {
    id: 'chatgpt',
    async status(): Promise<BrainStatus> {
      const cfg = settings()
      const base = () => ({ id: 'chatgpt' as const, name: 'ChatGPT', models: health.models ?? FALLBACK_MODELS, defaultModel: cfg.codex.defaultModel })
      const signedOut = (detail: string): BrainStatus => ({ ...base(), state: 'signed_out', detail })
      if (deviceLogin.busy()) return signedOut('Signing in to ChatGPT…')
      const doubtful = health.signedOutSeen || health.deadPending || health.deadAuthMtime !== null || !health.login?.loggedIn
      const fresh = PROBE_FRESH_MS
      if (!health.login || doubtful || Date.now() - health.login.at > fresh) {
        const p = refreshProbe()
        let t: NodeJS.Timeout | undefined
        await Promise.race([p, new Promise<void>((r) => (t = setTimeout(r, STATUS_WAIT_MS)))])
        clearTimeout(t)
      }
      let pr = health.login
      if (!pr || pr.down) {
        // The computer is slow or down (it comes back by itself): what was last known holds meanwhile,
        // and a turn or a sign-in starts it. Slow with nothing known: say so for now (refreshProbe
        // publishes the real answer).
        const known = health.lastUp
        if (!known?.loggedIn) {
          if (!pr) return { ...base(), state: 'unavailable', detail: 'Checking ChatGPT on the computer…' }
          return signedOut("igor's computer isn't up yet. Signing in starts it.")
        }
        pr = { ...known, at: pr?.at ?? 0 }
      }
      if (health.deadAuthMtime !== null) {
        if ((pr.mtime ?? -1) === health.deadAuthMtime) return signedOut("ChatGPT's sign-in stopped working. Sign in again to keep using it.")
        // auth.json changed: someone signed in again (e.g. from the computer's terminal).
        health.deadAuthMtime = null
        health.signedOutSeen = false
        health.gate.markOk()
      }
      if (health.deadPending) return signedOut("ChatGPT's sign-in stopped working. Sign in again to keep using it.")
      if (!pr.loggedIn) return signedOut(pr.detail ?? 'ChatGPT is signed out.')
      if (health.rateLimitedUntil > Date.now()) return { ...base(), state: 'rate_limited', detail: chatgptErrorMessage('rate_limit', {}) }
      if (!health.login?.down) startCheck()
      return { ...base(), state: 'ready', detail: null }
    },
    async open(opts) {
      return new ChatgptSession(s, opts, health, o.computer ?? {})
    },
    login: {
      start: async (): Promise<ChatGptLogin> => {
        if (stopped) throw new Error('igor is stopping; try again when it is back.')
        const pending = deviceLogin.current()
        if (pending) return pending
        if (!deviceLogin.busy() && (!health.login || health.login.down)) {
          // the computer wasn't answering: start it and ask again first, since a device sign-in
          // drops the login Codex has
          await s.computer?.ensureUp()
          await refreshProbe()
          const pr = health.login as Probe | null
          if (pr?.down) throw new Error("igor's computer isn't answering yet. Try again in a moment, or check the Computer page.")
          if (pr?.loggedIn && health.deadAuthMtime === null && !health.deadPending && !health.signedOutSeen) throw new Error('ChatGPT is already signed in.')
        }
        return deviceLogin.start()
      },
      current: () => deviceLogin.current(),
    },
    async stop() {
      stopped = true
      checkAbort.abort()
      await deviceLogin.stop()
    },
  }
}

export class ChatgptSession implements BrainSession {
  private sessionId: string | null
  private ctx: ToolContext | null = null
  private abort: AbortController | null = null
  private running = false
  private interrupted = false
  private steers: BrainInput[] = []
  private closed = false
  /** the agent's workspace in the computer (a stable cwd keeps resume working) */
  private readonly cwd: string
  /** igor's prompt, in the agent's folder (mounted at the same path in the computer) */
  private readonly instructionsFile: string
  private instructionsWritten: string | null = null
  private readonly agent: Pick<Agent, 'slug' | 'mainThreadId'>
  /** igor-run session of this thread's `codex exec` */
  private readonly session: string
  private readonly model: string
  private readonly tanstackTools: ReturnType<typeof toTanstackTools>

  constructor(
    private s: Services,
    private opts: OpenSessionOptions,
    private health: Health,
    private computer: NonNullable<ChatgptBrainOptions['computer']> = {},
  ) {
    this.sessionId = opts.resumeSessionId
    this.model = opts.model || settings().codex.defaultModel
    this.agent = agentOf(s, opts.agentId)
    this.cwd = (computer.workspace ?? workspaceDir)(agentFolder(this.agent))
    this.instructionsFile = path.join(agentDir(s, opts.agentId, this.agent.slug), '.codex', `${opts.threadId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'thread'}.md`)
    this.session = sessionName('codex', this.agent.slug, opts.threadId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12))
    this.tanstackTools = toTanstackTools(opts.tools, (tool, args) => {
      const ctx = this.ctx
      if (!ctx) throw new Error('No run is active; the tool was not run.')
      return s.tools.execute(tool, args, ctx)
    })
  }

  async *send(input: BrainInput, run: { runId: string; ctx: ToolContext }): AsyncIterable<AguiEvent> {
    const { runId } = run
    const threadId = this.opts.threadId
    const started: AguiEvent = { type: 'RUN_STARTED', runId, threadId, model: this.model, timestamp: Date.now() }
    if (this.closed || this.running) {
      yield started
      yield runError(this.model, this.closed ? 'This ChatGPT session was closed.' : 'ChatGPT is still busy with the previous turn.', this.closed ? 'closed' : 'busy')
      return
    }
    // Marked running before the first yield, so a steer() right after RUN_STARTED is accepted.
    this.running = true
    this.interrupted = false
    this.steers = []
    this.ctx = run.ctx
    let next: BrainInput | null = input
    let terminal: AguiEvent | null = null
    let crash: unknown = null
    let turn = 0
    let newSession: string | null = null
    this.health.turns++
    try {
      yield started
      while (next && !this.interrupted && !this.closed) {
        turn++
        terminal = null
        for await (const ev of this.oneTurn(next, `${runId}${turn > 1 ? `-${turn}` : ''}`)) {
          if (ev.type === 'RUN_STARTED') continue
          if (ev.type === 'RUN_FINISHED' || ev.type === 'RUN_ERROR') {
            terminal = ev
            continue
          }
          if (ev.type === 'CUSTOM' && ev.name === 'codex.session-id') {
            newSession = (ev.value as { sessionId?: string } | undefined)?.sessionId ?? null
            continue
          }
          // Sandbox bookkeeping of the harness: not part of the conversation.
          if (ev.type === 'ACTIVITY_SNAPSHOT' || ev.type === 'ACTIVITY_DELTA') continue
          if (ev.type === 'CUSTOM' && typeof ev.name === 'string' && ev.name.startsWith('sandbox.')) continue
          yield ev
        }
        // Keep the Codex thread only once a turn really ran in it (a failed first turn leaves an empty one).
        if (newSession && newSession !== this.sessionId && (terminal?.type === 'RUN_FINISHED' || this.interrupted)) {
          this.sessionId = newSession
          try {
            this.opts.onSessionId(newSession)
          } catch (e) {
            log.warn('onSessionId failed', e)
          }
        }
        newSession = null
        if (terminal?.type === 'RUN_ERROR') break
        if (terminal?.type === 'RUN_FINISHED') this.health.gate.markOk()
        // The owner wrote again while Codex worked: continue in the same run with what they added.
        next = this.steers.length ? mergeInputs(this.steers.splice(0)) : null
      }
    } catch (e) {
      crash = e
    } finally {
      // Also reached when the caller stops reading early: kill codex and free the session.
      this.abort?.abort(new Error('run ended'))
      this.health.turns--
      this.running = false
      this.abort = null
      this.ctx = null
    }

    if (this.interrupted) {
      yield { type: 'RUN_FINISHED', runId, threadId, model: this.model, timestamp: Date.now(), finishReason: 'stop', interrupted: true }
      return
    }
    if (crash) return yield this.errorEvent(String((crash as Error)?.message ?? crash))
    if (!terminal) return yield this.errorEvent('Codex ended the turn without a result.')
    if (terminal.type === 'RUN_ERROR' && terminal.code === 'computer') {
      this.s.computer?.markSuspect()
      return yield terminal
    }
    if (terminal.type === 'RUN_ERROR') return yield this.errorEvent(String(terminal.message ?? (terminal.error as { message?: string })?.message ?? ''))
    yield { ...terminal, runId, threadId }
  }

  private async *oneTurn(input: BrainInput, runId: string): AsyncIterable<AguiEvent> {
    // written on the Mac into the agent's folder, which the computer mounts at the same path: no exec
    if (this.instructionsWritten !== this.opts.systemPrompt) {
      fs.mkdirSync(path.dirname(this.instructionsFile), { recursive: true })
      fs.writeFileSync(this.instructionsFile, this.opts.systemPrompt)
      this.instructionsWritten = this.opts.systemPrompt
    }

    const ac = new AbortController()
    this.abort = ac
    // the container runs (free when it was just seen running) and leftovers of a crash are gone
    try {
      await this.s.computer?.ensureUp({ signal: ac.signal })
    } catch (e) {
      if (ac.signal.aborted) return
      // the computer service's own sentence (fit for the owner)
      yield runError(this.model, computerDownMessage('ChatGPT', String((e as Error)?.message ?? e)), 'computer')
      return
    }
    const timer = setTimeout(() => ac.abort(new Error('turn timeout')), TURN_TIMEOUT_MS)
    const sandbox = defineSandbox({
      id: `igor-codex-${this.opts.agentId}`,
      provider: dockerSandbox({ session: this.session, cwd: this.cwd, deps: this.computer.deps }),
      lifecycle: { reuse: 'none', destroyOnComplete: true },
      fileEvents: false,
    })
    const adapter = codexText(this.model as never, {
      // the login lives in the computer's CODEX_HOME: never 'host' (that would copy the Mac's auth.json in)
      authMode: 'api-key',
      codexExecutable: q(this.computer.codex ?? CODEX_BIN),
      cwd: this.cwd,
      // the computer is the boundary: Codex's shell and patches act freely inside it
      sandboxMode: 'danger-full-access',
      approvalPolicy: 'never',
      skipGitRepoCheck: true,
      webSearchMode: 'live',
      env: codexEnv(this.agent, this.opts.threadId),
      config: codexConfig({ effort: this.opts.effort, instructionsFile: this.instructionsFile }),
    })
    const messages = this.messagesFor(input)
    try {
      const stream = chat({
        adapter,
        messages,
        threadId: this.opts.threadId,
        runId,
        tools: this.tanstackTools,
        modelOptions: this.sessionId ? { sessionId: this.sessionId } : {},
        abortController: ac,
        middleware: [withSandbox(sandbox), withLoopbackBridge],
      }) as AsyncIterable<AguiEvent>
      for await (const ev of stream) yield ev
    } finally {
      clearTimeout(timer)
      if (!ac.signal.aborted) ac.abort()
    }
  }

  /** With a Codex thread to resume, only the new message; otherwise recent thread history too. */
  private messagesFor(input: BrainInput): ModelMessage[] {
    const textBody = withImagePaths(input)
    if (this.sessionId) return [{ role: 'user', content: textBody }]
    let history: Message[] = []
    try {
      history = this.s.threads.messages(this.opts.threadId, { limit: HISTORY_LIMIT }).messages
    } catch {}
    // The current turn's message(s) are already stored: drop trailing user messages.
    while (history.length && history[history.length - 1].role === 'user') history.pop()
    const prior: ModelMessage[] = history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n') }))
      .filter((m) => (m.content as string).trim() !== '')
    return [...prior, { role: 'user', content: textBody }]
  }

  private errorEvent(raw: string): AguiEvent {
    const detail = redact(raw)
    if (computerDown(detail)) {
      // Docker's text goes to the log only; the next turn checks the computer again (and starts it)
      log.warn(`chatgpt turn failed: the computer is not answering: ${detail.slice(0, 300)}`)
      this.s.computer?.markSuspect()
      return runError(this.model, computerDownMessage('ChatGPT'), 'computer')
    }
    const cls: BrainErrorClass = classifyText(detail)
    if (cls === 'auth') markSignedOut(this.health)
    if (cls === 'rate_limit') {
      this.health.rateLimitedUntil = Date.now() + 15 * 60_000
      bus.publish({ type: 'brains.changed' })
    }
    log.warn(`chatgpt turn failed (${cls}): ${detail.slice(0, 500)}`)
    const message = chatgptErrorMessage(cls, { detail: detail.split('\n')[0] })
    return runError(this.model, message, cls)
  }

  async steer(input: BrainInput): Promise<void> {
    if (this.closed || !this.running) throw new Error('No turn in progress to steer; start a new run instead.')
    this.steers.push(input)
  }

  async interrupt(): Promise<void> {
    if (!this.running) return
    this.interrupted = true
    this.steers = []
    this.abort?.abort(new Error('interrupted'))
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.steers = []
    this.abort?.abort(new Error('closed'))
    try {
      fs.rmSync(this.instructionsFile, { force: true })
    } catch {}
  }
}

/** igor ToolDefs as TanStack server tools; errors are thrown so Codex sees them as failed calls. */
export function toTanstackTools(tools: ToolDef[], execute: (tool: ToolDef, args: unknown) => Promise<import('../tools/types').ToolResult>) {
  return tools.map((t) =>
    toolDefinition({ name: t.name, description: t.description, inputSchema: t.inputSchema as JSONSchema }).server(async (args: unknown) => {
      const r = await execute(t, args)
      const out = r.content.map((c) => (c.type === 'text' ? c.text : `[${c.mimeType} image returned; not shown]`)).join('\n')
      if (r.isError) throw new Error(out || 'The tool failed.')
      return out
    }),
  )
}

function withImagePaths(input: BrainInput): string {
  const imgs = input.images ?? []
  if (!imgs.length) return input.text
  return `${input.text}\n\n${imgs.map((i) => `[attached image: ${i.path} — look at it with view_image]`).join('\n')}`
}

function mergeInputs(list: BrainInput[]): BrainInput {
  return { text: list.map((i) => i.text).join('\n\n'), images: list.flatMap((i) => i.images ?? []) }
}

function agentOf(s: Services, agentId: string): Pick<Agent, 'slug' | 'mainThreadId'> {
  try {
    const agent = s.agents.get(agentId)
    if (agent) return agent
  } catch {}
  return { slug: agentId, mainThreadId: '' }
}

/** the agent's folder on the Mac (mounted at the same path in the computer) */
function agentDir(s: Services, agentId: string, slug: string): string {
  try {
    const agent = s.agents.get(agentId)
    if (agent) return s.agents.dir(agent)
  } catch {}
  return path.join(paths.agents, slug)
}

function runError(model: string, message: string, code: string): AguiEvent {
  return { type: 'RUN_ERROR', model, timestamp: Date.now(), message, code, error: { message, code } }
}
