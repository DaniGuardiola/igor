// Claude brain: Claude Code runs inside igor's computer (a `docker exec -i` through igor-run), driven
// by the Claude Agent SDK on the Mac in streaming-input mode. One long-lived process per BrainSession
// (keeps the prompt cache warm, allows steering and interrupt). It works with its native tools (Bash,
// Read, Edit, …) on the computer itself; igor's own tools travel in-process over the same stdio pipe.
// It uses the owner's plan, signed in there (claude-login.ts; Claude Code keeps that to itself), or their
// API key, passed by name only (claude-account.ts).
import { agentFolder } from '../agents/folder'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { query, type ModelInfo, type Options, type Query, type SDKMessage, type SDKUserMessage, type SpawnOptions, type SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'
import { translateSdkStream, type AgentSdkMessage } from '@tanstack/ai-claude-code'
import { defaultFrom, modelName } from '@shared/models'
import type { BrainStatus } from '@shared/types'
import { bus } from '../bus'
import { paths, settings } from '../config'
import { exec, IGOR_RUN, killSession, RUNTIME_MOUNT, spawnExec, workspaceDir } from '../computer/docker'
import { browserSession } from '../computer/tools'
import { logger } from '../log'
import type { Services } from '../services'
import type { AguiEvent, Brain, BrainInput, BrainSession, BrainSignIn, OpenSessionOptions } from './types'
import { AsyncQueue } from './queue'
import { claudeErrorMessage, classifyClaudeCode, classifyText, WAITING_DETAIL, type BrainErrorClass } from './errors'
import { recentMessages } from './history'
import { igorSdkServer, lookedUp, toolUse } from './claude-mcp'
import { askClaude, forgetKey, knownAccount, leavePlan, leaving, planEnded, readKey, rememberPlan, saveKey, signOutThere, tryKey, usePlan, type Asked } from './claude-account'
import { AuthLogin, type LoginProcess } from './claude-login'
import type { Harness } from './harness'
import { appendStderr, CLAUDE_CONFIG_DIR, CLAUDE_IN_COMPUTER, claudeExec, claudeSessionName, redactTokens, stderrText } from './claude-spawn'
import { ownerName, ownerTimezone } from '../owner'

const log = logger('claude')

/** Our MCP server key; Claude sees igor's tools as `mcp__igor__<name>`. */
export const MCP_SERVER = 'igor'
const MCP_PREFIX = `mcp__${MCP_SERVER}__`
/** Claude Code's own tools, used on the computer itself (no permission prompts: the computer is the boundary) */
export const NATIVE_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite']
/** … and those that change nothing: all that a call has (OpenSessionOptions.onlyLooks) */
export const LOOKING_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch']
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Time to wait for `session_state idle` after a result before ending the turn anyway. */
const IDLE_GRACE_MS = 5_000
const CONTROL_TIMEOUT_MS = 10_000
const KILL_GRACE_MS = 3_000
/** a model probe that found nothing is tried again on a status check after this */
const PROBE_RETRY_MS = 5 * 60_000
/** No message at all from Claude for this long during a turn means it is stuck. */
const SILENCE_LIMIT_MS = 50 * 60_000
const WATCHDOG_TICK_MS = 60_000

/** Silence after one watchdog tick. A gap well past a tick means the computer slept, and sleep isn't silence. */
export const addSilence = (silentMs: number, sinceLastTickMs: number) => silentMs + Math.min(sinceLastTickMs, 2 * WATCHDOG_TICK_MS)
const SIGNED_OUT = 'Sign in to Claude to use it.'
const earlier = (said: ReturnType<typeof recentMessages>) =>
  said.length ? `[igor: the conversation so far, only its end]\n${said.map((m) => `${m.role === 'assistant' ? 'You' : 'Them'}: ${m.text}`).join('\n\n')}\n[igor: end of it; what follows is new]\n` : ''
export const steerLead = () => `[${ownerName('The user')} sent this new message while you were working. It is from them, not from a tool.]`
/** lead for a steered message that isn't the owner's (a helper's result, another agent, a takeover note) */
export const steerLeadOther = () => `[A new message arrived while you were working. Its header line says who it is from: it is not from ${ownerName()}, and not from a tool.]`

/** The text of a steered message: a lead line that says who it is from, then the message. */
export function steerText(input: BrainInput): string {
  return `${input.fromUser ? steerLead() : steerLeadOther()}\n${input.text}`
}

const FALLBACK_MODELS = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6' },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
]

/**
 * igor's knobs for Claude Code (the SDK adds its own). Nothing of the Mac's environment: the paths,
 * user and API key are set when the process starts there (claude-spawn.ts).
 * The flags keep any Claude Code setup in the computer (settings, CLAUDE.md, auto memory) out and
 * forbid silent model switches.
 */
export function claudeEnv(): Record<string, string> {
  return {
    TZ: ownerTimezone(),
    CLAUDE_AGENT_SDK_CLIENT_APP: 'igor/2.0',
    // igor sends its own instructions and keeps its own memory, helpers and connectors.
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    // igor updates it (harness.ts); `claude update` mustn't either
    DISABLE_AUTOUPDATER: '1',
    DISABLE_UPDATES: '1',
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '150000',
    // Fail fast to igor's health handling instead of retrying an outage for minutes.
    CLAUDE_CODE_MAX_RETRIES: '3',
    // Never answer with another model than the chosen one.
    CLAUDE_CODE_NO_MODEL_FALLBACK: '1',
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
    // `session_state_changed: idle` marks the real end of a turn (steers included).
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    // A turn whose last step has no words is asked for some, also when it said all there was before that. After these it isn't:
    // in a call the answer would be heard twice.
    CLAUDE_CODE_TERMINAL_MCP_TOOLS: `${MCP_PREFIX}hand_over,${MCP_PREFIX}hang_up`,
    // Tool calls can wait for an approval (30 min) — don't let Claude give up on them first.
    MCP_TOOL_TIMEOUT: String(45 * 60_000),
    // Claude Code also aborts a call silent for 300 s; the server sends progress, this is the backstop.
    CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(45 * 60_000),
    MCP_TIMEOUT: '30000',
  }
}

/** workspaces known to exist (the /config volume keeps them across restarts and upgrades) */
const workspaces = new Set<string>()
async function ensureWorkspace(dir: string): Promise<void> {
  if (workspaces.has(dir)) return
  const r = await exec(['mkdir', '-p', '--', dir], { timeoutMs: 20_000, cwd: '/' })
  if (r.code !== 0) throw new Error(`couldn't create ${dir} in the computer: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  workspaces.add(dir)
}

/**
 * What every Claude Code process igor starts gets: the Claude Code igor chose, inside the computer, igor's environment and
 * nothing of the computer's own setup. A session adds its own.
 */
function claudeOptions(cwd: string, spawn: (o: SpawnOptions) => SpawnedProcess): Options {
  return {
    // a name only: spawn starts the Claude Code igor chose inside the computer (never on the Mac)
    pathToClaudeCodeExecutable: CLAUDE_IN_COMPUTER,
    env: claudeEnv(),
    cwd,
    // SDK isolation: no user/project settings, CLAUDE.md or auto memory from the computer's config dir
    settingSources: [],
    settings: { autoMemoryEnabled: false, autoDreamEnabled: false },
    strictMcpConfig: true,
    // No permission prompts: the computer is the agent's own; igor gates risky tools inside them (approvals).
    permissionMode: 'dontAsk',
    spawnClaudeCodeProcess: spawn,
  }
}

/**
 * Claude Code in the computer for the SDK's spawn request: `docker exec -i … igor-run <session> claude <flags>`, with an
 * API key by name only. Killing the docker client doesn't stop the process inside: igor-run --kill does, on abort and once
 * the client is gone (whatever the process group still holds: Bash children, the SDK's watchdog).
 */
function spawnClaude(o: SpawnOptions, at: { session: string; cwd: string; key: string | null; browserSession: string }): ChildProcess {
  const plan = claudeExec(o, { ...at, tz: ownerTimezone() })
  const child = spawnExec(plan.argv, { cwd: plan.cwd, env: plan.env, secretEnv: plan.secretEnv })
  child.on('error', (e) => log.warn('claude process error', e))
  const onAbort = () => {
    void killSession(at.session).catch(() => {})
    killGroup(child, 'SIGTERM')
  }
  o.signal.addEventListener('abort', onAbort, { once: true })
  child.once('exit', () => {
    o.signal.removeEventListener('abort', onAbort)
    void killSession(at.session).catch(() => {})
  })
  return child
}

/** a Claude process is gone for sure: its docker client (killed after a grace), its session in the computer and whatever its group still holds */
async function endProcess(child: ChildProcess | null, proc: string | null) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    const t = setTimeout(() => killGroup(child, 'SIGKILL'), KILL_GRACE_MS)
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, KILL_GRACE_MS + 2_000))])
    clearTimeout(t)
  }
  if (proc) await withDeadline(killSession(proc), CONTROL_TIMEOUT_MS).catch((e) => log.warn(`igor-run --kill ${proc} failed: ${(e as Error)?.message ?? e}`))
  if (child?.pid) killGroup(child, 'SIGKILL')
}

type Model = { id: string; name: string }

/** Claude Code's models as the picker lists them */
function toModels(list: ModelInfo[]): Model[] {
  const models = (Array.isArray(list) ? list : [])
    .filter((m) => m.value && m.value !== 'default')
    .map((m) => {
      const id = m.resolvedModel && m.resolvedModel.startsWith('claude-') ? m.resolvedModel : m.value
      return { id, name: modelName(id, m.displayName || m.value) }
    })
  return dedupeModels(models)
}

/**
 * The models the Claude Code in use knows, without a turn: a process started as a session's is (minus igor's tools), whose
 * input never has a message. Claude Code says them in its answer to the SDK's `initialize`, which is all it is sent:
 * nothing goes to the model. The process is gone when this returns.
 */
async function probeModels(signal: AbortSignal): Promise<Model[]> {
  const session = claudeSessionName('models')
  let child: ChildProcess | null = null
  const input = new AsyncQueue<SDKUserMessage>()
  const abortController = new AbortController()
  const abort = () => abortController.abort()
  signal.addEventListener('abort', abort, { once: true })
  let q: Query | null = null
  try {
    q = query({
      prompt: input,
      options: { ...claudeOptions('/config', (o) => (child = spawnClaude(o, { session, cwd: '/config', key: readKey(), browserSession: '' })) as unknown as SpawnedProcess), abortController },
    })
    return toModels(await withDeadline(q.supportedModels(), CONTROL_TIMEOUT_MS))
  } finally {
    signal.removeEventListener('abort', abort)
    input.end()
    try {
      q?.close()
    } catch {}
    await endProcess(child, session)
  }
}

// ── shared brain-level state ────────────────────────────────────────────────
interface Health {
  rateLimitedUntil: number
  /** why Claude doesn't take the sign-in (or key) that looks good; until a new one, or a turn that works */
  refused: string | null
  /** turns in a row that failed for a sign-in that looks good */
  authFailures: number
  auth: { at: number; state: Asked['state'] } | null
  models: Model[] | null
}

/** what a session needs of the sign-in */
interface SignInCtl {
  live: Set<ClaudeSession>
  /** counts up with every change of it: a process that started before has the old one */
  generation(): number
  /** the same for the version of Claude Code in use (harness.ts) */
  binary(): number
  /** before a process starts: an account the owner left is really gone */
  settle(): Promise<void>
  /** a turn failed for the sign-in of that generation: what that really is */
  failed(of: number): Promise<BrainErrorClass>
  /** a turn worked */
  works(): void
}

export function createClaudeBrain(s: Services, { api = 'https://api.anthropic.com', harness }: { api?: string; harness?: Harness } = {}): Brain & { probed(): Promise<void> } {
  // earlier builds kept a token here
  fs.rmSync(path.join(paths.secrets, 'claude-oauth-token'), { force: true })
  const health: Health = { rateLimitedUntil: 0, refused: null, authFailures: 0, auth: null, models: null }
  listed = health
  /** sessions with a live process in the computer (they hold off container updates) */
  const live = new Set<ClaudeSession>()
  let generation = 0
  let binary = 0
  let busyCheckAdded = false
  /** a live process or a sign-in in the computer holds off container updates (registered on first use) */
  const watchBusy = () => {
    if (busyCheckAdded) return
    busyCheckAdded = true
    s.computer.addBusyCheck((restart) => (live.size && !restart ? 'Claude is working in it' : login.busy() ? 'Claude is being signed in' : null))
  }
  const publish = () => bus.publish({ type: 'brains.changed' })

  /** another account, or none: idle processes stop now (they hold the old one), busy ones before their next turn */
  function changed(): Promise<unknown> {
    generation++
    Object.assign(health, { rateLimitedUntil: 0, refused: null, authFailures: 0, auth: null, models: null } satisfies Health)
    const stopped = Promise.all([...live].map((session) => session.retireIfIdle()))
    publish()
    return stopped
  }

  // another Claude Code: idle processes stop now, busy ones before their next turn, and the models are asked again
  harness?.onSwitch('claude', () => {
    binary++
    health.models = null
    void Promise.all([...live].map((session) => session.retireIfIdle()))
    publish()
  })

  let probing: Promise<void> | null = null
  /** no probe before this (one found nothing) */
  let probeAfter = 0
  const stopProbe = new AbortController()
  /**
   * The models of the Claude Code in use, while nobody knows them yet (since igor started, another Claude Code or account):
   * one probe at a time, for a brain that's signed in with the computer running (status() says so).
   */
  function probe() {
    if (probing || health.models || Date.now() < probeAfter || stopProbe.signal.aborted) return
    const of = { generation, binary }
    probing = (async () => {
      let models: Model[] = []
      try {
        // (just seen running: this only waits for igor's sweep of leftover processes at its start)
        await s.computer.ensureUp({ signal: stopProbe.signal })
        await ctl.settle()
        models = await probeModels(stopProbe.signal)
      } catch (e) {
        log.debug('could not ask Claude Code for its models', e)
      }
      // asked of an account or Claude Code that's gone meanwhile: the next status check asks again
      if (of.generation !== generation || of.binary !== binary) return
      if (!models.length) {
        probeAfter = Date.now() + PROBE_RETRY_MS
        return
      }
      health.models = models
      publish()
    })().finally(() => (probing = null))
  }

  let signingOut: Promise<boolean> | null = null
  /** signs Claude Code out once the owner left its account; false when that has to wait */
  async function settle(): Promise<boolean> {
    if (!leaving()) return true
    // they use a key now: a turn still at work on the plan may finish
    if (readKey() && [...live].some((session) => session.generation !== generation)) return true
    signingOut ??= signOutThere().finally(() => (signingOut = null))
    return signingOut
  }

  async function ask(force = false): Promise<Asked['state']> {
    if (!force && health.auth && Date.now() - health.auth.at < 60_000) return health.auth.state
    if (s.computer?.settingUp?.()) return 'waiting'
    const asked = generation
    const left = await settle()
    const key = readKey()
    const r = await askClaude(key)
    // something changed meanwhile: that was about the one before
    if (asked !== generation) return ask()
    if (!key && !left && r.state === 'in') return 'out'
    if (!key && (r.state === 'in' || r.state === 'out')) rememberPlan(r.plan)
    // the others are asked again next time
    health.auth = r.state === 'in' || r.state === 'out' ? { at: Date.now(), state: r.state } : null
    return r.state
  }

  const login = new AuthLogin({
    spawn: async (signal): Promise<LoginProcess> => {
      watchBusy()
      await s.computer.ensureUp({ signal })
      // what was left is gone before the new one comes
      await settle()
      signal.throwIfAborted()
      const session = claudeSessionName('signin')
      const child = spawnExec([IGOR_RUN, session, `${RUNTIME_MOUNT}/igor-claude-login`], { cwd: '/config', env: { HOME: '/config', CLAUDE_CONFIG_DIR, LANG: 'en_US.UTF-8', ...claudeEnv() } })
      return { child, kill: () => killSession(session), deliver }
    },
    confirm: async () => (await askClaude(null)).plan,
    onSignedIn: (plan) => {
      usePlan(plan)
      log.info('Claude is signed in')
      void changed()
    },
    onChange: publish,
    onFailed: () => {
      // cancelled a moment too late, it may have worked all the same
      const before = knownAccount()?.label
      void ask(true).then(
        () => knownAccount()?.label !== before && changed(),
        (e) => log.warn('could not check Claude after its sign-in', e),
      )
    },
  })

  const signIn: BrainSignIn = {
    start: () => login.start(),
    current: () => login.current(),
    submit: (text) => login.submit(text),
    cancel: () => login.cancel(),
    async signOut() {
      await login.cancel()
      forgetKey()
      leavePlan()
      await changed()
      if (await settle()) log.info('Claude signed out')
      else log.info('Claude signed out; Claude Code hears it when the computer is up')
    },
    async useKey(text) {
      const key = text.trim()
      const r = await tryKey(key, api)
      if (r === 'wrong') throw new Error('That key doesn’t work.')
      if (r === 'offline') throw new Error('igor can’t reach Claude to try the key. Check the internet connection.')
      if (r === 'busy') throw new Error('Claude can’t check the key right now. Try again in a moment.')
      await login.cancel()
      saveKey(key)
      leavePlan()
      log.info('Claude uses an API key')
      void changed()
    },
  }

  const ctl: SignInCtl = {
    live,
    generation: () => generation,
    binary: () => binary,
    async settle() {
      if (!(await settle()) && !readKey()) throw new Error('Claude couldn’t be signed out of the account you left.')
    },
    async failed(of) {
      // it was still at work on an account they have left since
      if (of !== generation) return knownAccount() ? 'overloaded' : 'auth'
      health.auth = null
      const key = readKey()
      const now = key ? { ok: 'in', wrong: 'out', busy: null, offline: null }[await tryKey(key, api)] : await ask(true)
      // a moment in which Claude couldn't renew the sign-in looks the same, and it's still good then
      if (now !== 'out' && (now !== 'in' || ++health.authFailures < 2)) return 'overloaded'
      if (key) health.refused = 'Your API key stopped working.'
      else if (now === 'in') health.refused = 'Your Claude sign-in stopped working.'
      publish()
      return 'auth'
    },
    works() {
      health.authFailures = 0
      if (!health.refused) return
      health.refused = null
      publish()
    },
  }

  return {
    id: 'claude',
    signIn,
    async status(): Promise<BrainStatus> {
      const state = health.refused ? 'out' : await ask()
      const account = state === 'out' ? null : knownAccount()
      const base = {
        id: 'claude' as const,
        name: 'Claude',
        account,
        models: health.models ?? FALLBACK_MODELS,
        defaultModel: claudeDefaultModel(),
        ...(harness && { software: harness.software('claude') }),
      }
      if (state === 'out') return { ...base, state: 'signed_out', detail: health.refused ?? (planEnded() ? 'Your Claude sign-in ended.' : SIGNED_OUT) }
      if (state === 'missing') return { ...base, state: 'unavailable', detail: 'The computer needs an update.' }
      if (state === 'waiting') return { ...base, state: 'waiting', detail: WAITING_DETAIL }
      // no answer says nothing about an account that was there before
      if (!account) return { ...base, state: 'unavailable', detail: 'Claude isn’t answering on the computer.' }
      // signed in, the computer running: the models of the Claude Code in use, if nobody knows them yet
      if (!health.models) probe()
      if (health.rateLimitedUntil > Date.now()) {
        return { ...base, state: 'rate_limited', detail: claudeErrorMessage('rate_limit', { timezone: ownerTimezone(), resetsAt: health.rateLimitedUntil }) }
      }
      return { ...base, state: 'ready', detail: null }
    },
    async open(opts) {
      watchBusy()
      return new ClaudeSession(s, opts, health, ctl)
    },
    async stop() {
      stopProbe.abort()
      await Promise.all([login.stop(), probing])
    },
    probed: () => probing ?? Promise.resolve(),
  }
}

/**
 * What the owner's browser brought back goes to Claude Code in the computer, which listens there on that port. The code
 * is in no command line.
 */
async function deliver(port: number, code: string, state: string) {
  const url = `http://127.0.0.1:${port}/callback?${new URLSearchParams({ code, state })}`
  const r = await exec(['curl', '-sS', '--noproxy', '*', '--max-time', '45', '-o', '/dev/null', '-w', '%{http_code} %{redirect_url}', '-K', '-'], {
    timeoutMs: 50_000,
    cwd: '/',
    input: `url = "${url}"\n`,
  })
  const [status, location = ''] = r.stdout.trim().split(' ')
  if (r.code !== 0) throw new Error(r.stderr || `exit ${r.code}`)
  return { status: Number(status), location }
}

// ── one session ─────────────────────────────────────────────────────────────
interface Turn {
  queue: AsyncQueue<SDKMessage>
  sawResult: boolean
  /** a steer was pushed and Claude hasn't shown signs of reading it yet */
  steerPending: boolean
  interrupted: boolean
  idleTimer: NodeJS.Timeout | null
  /** the query (process) this turn runs on */
  q: Query | null
  /** awake time since Claude's last message (time asleep doesn't count) */
  silentMs: number
  watchdog: NodeJS.Timeout | null
}

interface TurnErrors {
  assistant: { code: string; text: string } | null
  rateLimitResetsAt: number | null
  result: { subtype: string; isError: boolean; text: string } | null
}

const STARTING = 'Starting the computer…'

const aborted = (signal: AbortSignal) => new Promise<void>((ok) => (signal.aborted ? ok() : signal.addEventListener('abort', () => ok(), { once: true })))

export class ClaudeSession implements BrainSession {
  private input: AsyncQueue<SDKUserMessage> | null = null
  private q: Query | null = null
  private child: ChildProcess | null = null
  /** igor-run session name of the live process */
  private proc: string | null = null
  private turn: Turn | null = null
  private sessionId: string | null
  private closed = false
  /** the end of Claude's stderr, raw: read it through `stderrTail` (redacted) */
  private stderrRaw = ''
  /** the API key the live process got, if any */
  private key: string | null = null
  /** which sign-in the live process has */
  generation = -1
  /** which version of Claude Code it runs */
  binary = -1
  /** the context of the run in progress (igor's tools run with it) */
  private runCtx: import('../tools/types').ToolContext | null = null
  /** messages steered in while the turn was still getting the computer ready */
  private preparing: BrainInput[] | null = null
  /** its process is being started before there is a turn (warm) */
  private warming: Promise<void> | null = null
  /** … and the computer with it */
  private isStarting = false
  private initInfo: { tools: string[]; mcpServers: { name: string; status: string }[]; cwd: string; model: string } | null = null
  private readonly cwd: string
  private readonly model: string
  private readonly slug: string
  private readonly agentDir: string
  private readonly browserSession: string

  constructor(
    private s: Services,
    private opts: OpenSessionOptions,
    private health: Health,
    private signIn: SignInCtl,
  ) {
    this.sessionId = opts.resumeSessionId
    this.model = opts.model || settings().claude.defaultModel
    const agent = safe(() => s.agents.get(opts.agentId))
    this.slug = agent?.slug ?? opts.agentId
    this.agentDir = agent ? (safe(() => s.agents.dir(agent)) ?? path.join(paths.agents, agent.slug)) : path.join(paths.agents, opts.agentId)
    this.cwd = workspaceDir(agent ? agentFolder(agent) : this.slug)
    this.browserSession = browserSession({ slug: this.slug, mainThreadId: agent?.mainThreadId ?? opts.threadId }, opts.threadId)
  }

  /** the end of Claude's stderr with keys removed (kept raw, redacted on every read) */
  private get stderrTail(): string {
    return stderrText(this.stderrRaw, this.key)
  }

  /** what the live process learns is about the account in use, not one they have left since */
  private get current(): boolean {
    return this.generation === this.signIn.generation()
  }

  /** pid of the docker client carrying the live claude process (tests) */
  get pid(): number | null {
    return this.child?.pid ?? null
  }

  /** what Claude reported at its last start: its tools, tool servers and folder (tests, "what it sees") */
  get init() {
    return this.initInfo
  }

  /** igor-run session name of the live process in the computer (tests, health) */
  get processName(): string | null {
    return this.proc
  }

  /** before a process starts: the computer is up and the agent's workspace exists */
  private async prepare(ctx?: Pick<import('../tools/types').ToolContext, 'signal' | 'activity'>) {
    try {
      await this.s.computer.ensureUp({ signal: ctx?.signal, onStarting: () => ctx?.activity(STARTING) })
      await this.signIn.settle()
    } catch (e) {
      // the computer service says why in words fit for the owner
      const msg = String((e as Error)?.message ?? e)
      throw Object.assign(new Error(msg), { reason: msg })
    }
    try {
      await ensureWorkspace(this.cwd)
    } catch (e) {
      throw Object.assign(new Error((e as Error).message), { computer: true })
    }
  }

  private start() {
    if (this.q) return
    this.stderrRaw = ''
    const input = new AsyncQueue<SDKUserMessage>()
    // with it on, Claude's own web tools have to be looked up, too
    const later = lookedUp(this.opts.tools, toolUse(this.opts.agentId))
    const search = later.size > 0
    const own = this.opts.onlyLooks ? LOOKING_TOOLS : NATIVE_TOOLS
    const native = search ? [...own, 'ToolSearch'] : own
    const options: Options = {
      ...claudeOptions(this.cwd, (o) => this.spawnProcess(o)),
      env: { ...claudeEnv(), ENABLE_TOOL_SEARCH: String(search) },
      additionalDirectories: [this.agentDir, paths.shared, paths.files, '/config', '/tmp'],
      systemPrompt: this.opts.systemPrompt,
      tools: native,
      allowedTools: [...native, `mcp__${MCP_SERVER}`],
      mcpServers: {
        [MCP_SERVER]: igorSdkServer(
          MCP_SERVER,
          this.opts.tools,
          (t, a, c) => this.s.tools.execute(t, a, c),
          () => this.runCtx,
          later,
        ),
      },
      includePartialMessages: true,
      thinking: { type: 'adaptive', display: 'summarized' },
      model: this.model,
      effort: this.opts.effort,
      ...(this.sessionId ? { resume: this.sessionId } : {}),
    }
    const q = query({ prompt: input, options })
    this.input = input
    this.q = q
    void this.readLoop(q)
  }

  /** Start the process, without a turn: it takes 1.5 to 2.5 s that the first answer needn't wait for. */
  warm(): Promise<void> {
    if (this.closed || this.turn || this.preparing || this.q) return Promise.resolve()
    const activity = () => {
      this.isStarting = true
      this.runCtx?.activity(STARTING)
    }
    this.isStarting = false
    this.warming ??= this.prepare({ signal: new AbortController().signal, activity })
      .then(() => {
        if (!this.closed) this.start()
      })
      .finally(() => (this.warming = null))
    return this.warming
  }

  /** this session's Claude Code in the computer (spawnClaude) */
  private spawnProcess(o: SpawnOptions): SpawnedProcess {
    this.generation = this.signIn.generation()
    this.binary = this.signIn.binary()
    const key = (this.key = readKey())
    const session = claudeSessionName(this.opts.threadId)
    const child = spawnClaude(o, { session, cwd: this.cwd, key, browserSession: this.browserSession })
    this.child = child
    this.proc = session
    this.signIn.live.add(this)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => {
      this.stderrRaw = appendStderr(this.stderrRaw, d)
    })
    child.once('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
        this.signIn.live.delete(this)
      }
      // the workspace may have been removed (the process couldn't start in it): check it next time
      if (/chdir|no such file or directory/i.test(this.stderrTail)) workspaces.delete(this.cwd)
      if (code && !this.closed) log.warn(`claude exited with code ${code}${signal ? ` (${signal})` : ''}: ${this.stderrTail.slice(-500).trim()}`)
    })
    return child as unknown as SpawnedProcess
  }

  private async readLoop(q: Query) {
    let failure: unknown = null
    try {
      for await (const m of q) this.dispatch(m)
    } catch (e) {
      failure = e
    }
    if (this.q === q) {
      this.q = null
      this.input = null
    }
    const turn = this.turn
    if (turn && turn.q === q) {
      this.disarm(turn)
      if (failure || !turn.sawResult) turn.queue.fail(failure ?? new Error(this.stderrTail.trim() || 'Claude exited unexpectedly.'))
      else turn.queue.end()
      this.turn = null
    } else if (failure && !this.closed) {
      log.warn(`claude session ended: ${(failure as Error)?.message ?? failure}`)
    }
  }

  private dispatch(m: SDKMessage) {
    const sid = (m as { session_id?: string }).session_id
    if (sid && sid !== this.sessionId) {
      this.sessionId = sid
      try {
        this.opts.onSessionId(sid)
      } catch (e) {
        log.warn('onSessionId failed', e)
      }
    }
    if (m.type === 'system' && m.subtype === 'init') {
      this.initInfo = { tools: m.tools ?? [], mcpServers: m.mcp_servers ?? [], cwd: m.cwd, model: m.model }
      try {
        this.opts.onInit?.({ tools: m.tools ?? [], model: m.model })
      } catch {}
      const igor = m.mcp_servers?.find((x) => x.name === MCP_SERVER)
      if (igor && igor.status !== 'connected') log.warn(`igor's tool server is "${igor.status}" for Claude in thread ${this.opts.threadId}`)
      const expected = this.key ? 'ANTHROPIC_API_KEY' : 'none'
      if (m.apiKeySource && m.apiKeySource !== expected) log.error(`Claude uses another account than the owner chose (key: ${m.apiKeySource}, not ${expected})`)
    }
    if (m.type === 'rate_limit_event' && m.rate_limit_info.status === 'rejected' && this.current) {
      const at = m.rate_limit_info.resetsAt
      this.health.rateLimitedUntil = at ? (at < 1e12 ? at * 1000 : at) : Date.now() + 15 * 60_000
      bus.publish({ type: 'brains.changed' })
    }

    const turn = this.turn
    if (!turn) {
      if (m.type !== 'system' && m.type !== 'rate_limit_event') log.debug(`claude message outside a turn: ${m.type}`)
      return
    }
    if (m.type === 'system' && m.subtype === 'session_state_changed') {
      if (m.state !== 'idle' || !turn.sawResult) return
      if (turn.steerPending) {
        // A steer may have arrived just as Claude went idle: give it a moment to start a new turn.
        this.armIdle(turn, 3_000)
        return
      }
      this.endTurn(turn)
      return
    }
    if (m.type === 'result') {
      turn.sawResult = true
      turn.queue.push(m)
      this.armIdle(turn, IDLE_GRACE_MS)
      return
    }
    turn.silentMs = 0
    // Anything but bookkeeping means Claude is (still) working on this turn.
    if (m.type !== 'rate_limit_event' && m.type !== 'system') {
      turn.steerPending = false
      this.clearIdle(turn)
    }
    turn.queue.push(m)
  }

  private armIdle(turn: Turn, ms: number) {
    this.clearIdle(turn)
    turn.idleTimer = setTimeout(() => this.endTurn(turn), ms)
  }

  private clearIdle(turn: Turn) {
    if (turn.idleTimer) clearTimeout(turn.idleTimer)
    turn.idleTimer = null
  }

  /** A turn with no sign of life for SILENCE_LIMIT_MS (longer than any tool/approval wait) is dead. */
  private armWatchdog(turn: Turn) {
    let last = Date.now()
    turn.watchdog = setInterval(() => {
      const now = Date.now()
      turn.silentMs = addSilence(turn.silentMs, now - last)
      last = now
      if (turn.silentMs < SILENCE_LIMIT_MS) return
      log.error(`Claude went silent for ${Math.round(SILENCE_LIMIT_MS / 60_000)} min in thread ${this.opts.threadId}; restarting it`)
      this.disarm(turn)
      turn.queue.fail(new Error('Claude stopped responding.'))
      if (this.turn === turn) this.turn = null
      void this.stopProcess()
    }, WATCHDOG_TICK_MS)
    turn.watchdog.unref?.()
  }

  private disarm(turn: Turn) {
    this.clearIdle(turn)
    if (turn.watchdog) clearInterval(turn.watchdog)
    turn.watchdog = null
  }

  private endTurn(turn: Turn) {
    this.disarm(turn)
    turn.queue.end()
    if (this.turn === turn) this.turn = null
  }

  async *send(input: BrainInput, run: { runId: string; ctx: import('../tools/types').ToolContext }): AsyncIterable<AguiEvent> {
    this.runCtx = run.ctx
    try {
      yield* this.runTurn(input, run)
    } finally {
      if (this.runCtx === run.ctx) this.runCtx = null
    }
  }

  private async *runTurn(input: BrainInput, run: { runId: string; ctx: import('../tools/types').ToolContext }): AsyncIterable<AguiEvent> {
    const { runId } = run
    const threadId = this.opts.threadId
    const started: AguiEvent = { type: 'RUN_STARTED', runId, threadId, model: this.model, timestamp: Date.now() }
    let announced = false
    let turnInput = input
    const resumed = this.sessionId
    for (let attempt = 0; ; attempt++) {
      // Set the turn up before the first yield, so a steer() right after RUN_STARTED finds it.
      let setupError: AguiEvent | null = null
      let turn: Turn | null = null
      const errors: TurnErrors = { assistant: null, rateLimitResetsAt: null, result: null }
      if (this.closed) setupError = runError(this.model, 'This Claude session was closed.', 'closed')
      else if (this.turn) setupError = runError(this.model, 'Claude is still busy with the previous turn.', 'busy')
      else {
        this.preparing = []
        // when it didn't work this turn finds out why
        if (this.warming) {
          if (this.isStarting) run.ctx.activity(STARTING)
          await Promise.race([this.warming.catch(() => {}), aborted(run.ctx.signal)])
        }
        // signed out or in again since this process started: it has the old account. Or it runs the Claude Code before.
        if (this.q && (!this.current || this.binary !== this.signIn.binary())) await this.stopProcess()
        if (!this.q && !run.ctx.signal.aborted) {
          // a new process: the computer must be up (started now if it isn't) and the workspace there
          try {
            await this.prepare(run.ctx)
          } catch (e) {
            const msg = String((e as Error)?.message ?? e)
            if (!run.ctx.signal.aborted) setupError = this.errorEvent('computer', msg, undefined, (e as { reason?: string }).reason)
          }
        }
        // stopped on the way here: there was no turn yet for interrupt() to stop
        if (run.ctx.signal.aborted) setupError = { type: 'RUN_FINISHED', runId, threadId, model: this.model, timestamp: Date.now(), finishReason: 'stop', interrupted: true, unread: true }
        const steered = this.preparing ?? []
        this.preparing = null
        if (!setupError && this.closed) setupError = runError(this.model, 'This Claude session was closed.', 'closed')
        if (!setupError) {
          try {
            this.start()
            turn = { queue: new AsyncQueue(), sawResult: false, steerPending: false, interrupted: false, idleTimer: null, q: this.q, silentMs: 0, watchdog: null }
            this.turn = turn
            this.armWatchdog(turn)
            this.input!.push(this.userMessage(turnInput))
            for (const st of steered) this.input!.push(this.userMessage({ text: steerText(st), images: st.images }, 'next'))
          } catch (e) {
            if (turn) this.disarm(turn)
            if (this.turn === turn) this.turn = null
            setupError = this.errorEvent(classifyText(String(e)), String((e as Error)?.message ?? e))
          }
        }
      }
      if (setupError || !turn) {
        if (!announced) yield started
        yield setupError ?? runError(this.model, 'Claude could not start.', 'unknown')
        return
      }

      // Synthetic API-error messages ("Not logged in · Please run /login") are noted, not shown as a reply.
      const feed = async function* (q: AsyncQueue<SDKMessage>): AsyncIterable<AgentSdkMessage> {
        for await (const m of q) {
          if (m.type === 'assistant' && m.error) {
            errors.assistant = { code: m.error, text: textOf(m.message?.content) }
            continue
          }
          if (m.type === 'rate_limit_event' && m.rate_limit_info.status === 'rejected') errors.rateLimitResetsAt = m.rate_limit_info.resetsAt ?? null
          if (m.type === 'result') {
            errors.result = { subtype: m.subtype, isError: m.is_error, text: m.subtype === 'success' ? m.result : (m.errors ?? []).join('; ') }
          }
          yield m as unknown as AgentSdkMessage
        }
      }

      let terminal: AguiEvent | null = null
      let crash: unknown = null
      let done = false
      let shown = 0
      let n = 0
      try {
        if (!announced) {
          announced = true
          yield started
        }
        for await (const raw of translateSdkStream(feed(turn.queue), { model: this.model, runId, threadId, genId: () => `${runId}-${attempt}-${++n}` })) {
          const ev = renameTools(raw as unknown as AguiEvent)
          if (ev.type === 'RUN_STARTED') continue
          if (ev.type === 'RUN_FINISHED' || ev.type === 'RUN_ERROR') {
            // Held back: a steer can make Claude run another turn inside this run.
            terminal = ev
            continue
          }
          if (ev.type === 'CUSTOM' && ev.name === 'claude-code.session-id') continue
          shown++
          yield ev
        }
        done = true
      } catch (e) {
        crash = e
        done = true
      } finally {
        if (!done && this.turn === turn && !turn.queue.isEnded) {
          // The caller stopped reading mid-turn: stop Claude too. The turn stays registered (so a new
          // send() reports busy) until Claude goes idle and dispatch() ends it.
          turn.interrupted = true
          void this.interrupt()
        } else {
          this.disarm(turn)
          if (this.turn === turn) this.turn = null
        }
      }

      // Claude no longer has the stored conversation (transcript deleted / config dir changed), or it got too
      // long to go on with: start a new one once, with the end of it.
      const lost = crash || errors.result?.isError ? `${(crash as Error)?.message ?? ''} ${errors.result?.text ?? ''} ${this.stderrTail}` : ''
      const isFull = errors.assistant ? classifyClaudeCode(errors.assistant.code, errors.assistant.text) === 'context' : !!errors.result?.isError && classifyText(errors.result.text) === 'context'
      if (attempt === 0 && resumed && shown === 0 && !turn.interrupted && (isFull || /No conversation found with session ID/i.test(lost))) {
        log.warn(`Claude can’t go on with conversation ${resumed}; starting a new one with the recent messages`)
        await this.stopProcess()
        this.sessionId = null
        turnInput = { ...input, text: `${earlier(recentMessages(this.s.threads, threadId))}${input.text}` }
        continue
      }
      yield await this.finish(runId, turn, errors, terminal, crash)
      return
    }
  }

  private async finish(runId: string, turn: Turn, errors: TurnErrors, terminal: AguiEvent | null, crash: unknown): Promise<AguiEvent> {
    if (turn.interrupted) return { type: 'RUN_FINISHED', runId, threadId: this.opts.threadId, model: this.model, timestamp: Date.now(), finishReason: 'stop', interrupted: true }
    const failed = async (cls: BrainErrorClass, detail: string, resetsAt?: number) => {
      const real = cls === 'auth' ? await this.signIn.failed(this.generation) : cls
      return this.errorEvent(real, detail, resetsAt)
    }
    if (errors.assistant) return failed(classifyClaudeCode(errors.assistant.code, errors.assistant.text), errors.assistant.text, errors.rateLimitResetsAt ?? undefined)
    if (errors.rateLimitResetsAt !== null && errors.result?.isError) return failed('rate_limit', '', errors.rateLimitResetsAt)
    if (crash) {
      const text = `${(crash as Error)?.message ?? crash}\n${this.stderrTail}`
      return failed(classifyText(text), (crash as Error)?.message ?? String(crash))
    }
    if (!terminal) return failed(classifyText(this.stderrTail), this.stderrTail.trim() || 'Claude ended the turn without a result.')
    if (errors.result?.isError) return failed(classifyText(errors.result.text), errors.result.text || errors.result.subtype)
    if (this.current) {
      this.signIn.works()
      // only now: signed out, Claude Code lists other models than your plan has
      if (!this.health.models) void this.loadModels()
    }
    return terminal
  }

  /** `reason`: why the computer can't run, from the computer service (fit for the owner) */
  private errorEvent(cls: BrainErrorClass, detail: string, resetsAt?: number, reason?: string): AguiEvent {
    // the computer failed under it: the next turn checks it again (and starts it) instead of trusting it is up
    if (cls === 'computer') this.s.computer.markSuspect()
    if (cls === 'rate_limit') {
      const at = resetsAt ? (resetsAt < 1e12 ? resetsAt * 1000 : resetsAt) : (this.current && this.health.rateLimitedUntil) || undefined
      if (at && this.current && at > this.health.rateLimitedUntil) this.health.rateLimitedUntil = at
      resetsAt = at
      bus.publish({ type: 'brains.changed' })
    }
    const message = claudeErrorMessage(cls, {
      timezone: ownerTimezone(),
      resetsAt,
      detail: detail.trim().split('\n')[0],
      reason,
      key: !!this.key,
    })
    log.warn(`claude turn failed (${cls}): ${redactTokens(detail, this.key).trim().slice(0, 300)}`)
    return runError(this.model, message, cls)
  }

  private userMessage(input: BrainInput, priority?: 'next'): SDKUserMessage {
    const blocks: ({ type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } })[] = []
    const notes: string[] = []
    for (const img of input.images ?? []) {
      try {
        const st = fs.statSync(img.path)
        if (!IMAGE_TYPES.has(img.mime)) notes.push(`[file at ${img.path} (${img.mime}) can't be shown as an image]`)
        else if (st.size > MAX_IMAGE_BYTES) notes.push(`[image at ${img.path} is too large to show (${Math.round(st.size / 1e6)} MB)]`)
        else blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: fs.readFileSync(img.path).toString('base64') } })
      } catch {
        notes.push(`[image at ${img.path} could not be read]`)
      }
    }
    const textBody = [input.text, ...notes].filter(Boolean).join('\n')
    blocks.unshift({ type: 'text', text: textBody || '(empty message)' })
    return {
      type: 'user',
      message: { role: 'user', content: blocks as never },
      parent_tool_use_id: null,
      // Delivered as written: no slash commands, no @file expansion.
      client_composed: true,
      uuid: randomUUID() as `${string}-${string}-${string}-${string}-${string}`,
      ...(priority ? { priority } : {}),
    }
  }

  async steer(input: BrainInput): Promise<void> {
    if (this.preparing && !this.closed) {
      // the turn is still waiting for the computer: this goes in right after its first message
      this.preparing.push(input)
      return
    }
    const turn = this.turn
    if (this.closed || !turn || !this.input) throw new Error('No turn in progress to steer; start a new run instead.')
    turn.steerPending = true
    this.clearIdle(turn)
    // Claude Code hands a mid-turn message to the model next to the running tool's result; say
    // plainly who it is from so the model doesn't mistake it for tool output (or for the owner's words).
    this.input.push(this.userMessage({ text: steerText(input), images: input.images }, 'next'))
  }

  async interrupt(): Promise<void> {
    const turn = this.turn
    if (!turn || !this.q) return
    turn.interrupted = true
    try {
      await withDeadline(this.q.interrupt(), CONTROL_TIMEOUT_MS)
    } catch (e) {
      log.warn(`interrupt didn't answer (${(e as Error)?.message}); restarting Claude`)
      await this.stopProcess()
    }
  }

  private async stopProcess() {
    const q = this.q
    const child = this.child
    // (its own: the next turn may start another one meanwhile)
    const proc = this.proc
    const input = this.input
    this.q = null
    this.input = null
    input?.end()
    try {
      q?.close()
    } catch {}
    await endProcess(child, proc)
    if (this.child === child) {
      this.child = null
      this.signIn.live.delete(this)
    }
  }

  /** the sign-in (or Claude Code) changed: stop the process now if no turn is using it (the next turn starts a new one) */
  async retireIfIdle(): Promise<void> {
    if (this.closed || this.turn || this.preparing || !this.q) return
    await this.stopProcess()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const turn = this.turn
    if (turn) {
      this.disarm(turn)
      turn.queue.fail(new Error('The Claude session was closed.'))
      this.turn = null
    }
    await this.stopProcess()
  }

  private async loadModels() {
    const q = this.q
    if (!q) return
    try {
      const models = toModels(await withDeadline(q.supportedModels(), CONTROL_TIMEOUT_MS))
      if (models.length && this.current && this.binary === this.signIn.binary()) this.health.models = models
    } catch (e) {
      log.debug('could not list Claude models', e)
    }
  }
}

export { modelName }

/** the model a new assistant gets: the setting while Claude Code lists it, otherwise its newest */
export const claudeDefaultModel = () => defaultFrom(listed?.models ?? FALLBACK_MODELS, settings().claude.defaultModel)
/** the brain's health, for claudeDefaultModel (one Claude brain a process) */
let listed: { models: Model[] | null } | null = null

function dedupeModels(models: Model[]) {
  const seen = new Set<string>()
  return models.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
}

function safe<T>(fn: () => T): T | null {
  try {
    return fn()
  } catch {
    return null
  }
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {}
  }
}

export function renameTools(ev: AguiEvent): AguiEvent {
  const name = ev.toolCallName
  if (typeof name === 'string' && name.startsWith(MCP_PREFIX)) return { ...ev, toolCallName: name.slice(MCP_PREFIX.length) }
  return ev
}

function runError(model: string, message: string, code: string): AguiEvent {
  return { type: 'RUN_ERROR', model, timestamp: Date.now(), message, code, error: { message, code } }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b: { type?: string; text?: string }) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined
  return Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`no answer in ${ms} ms`)), ms)))]).finally(() => clearTimeout(t))
}
