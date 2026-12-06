// Claude brain: Claude Code runs inside igor's computer (a `docker exec -i` through igor-run), driven
// by the Claude Agent SDK on the Mac in streaming-input mode. One long-lived process per BrainSession
// (keeps the prompt cache warm, allows steering and interrupt). It works with its native tools (Bash,
// Read, Edit, …) on the computer itself; igor's own tools travel in-process over the same stdio pipe.
// It signs in with a long-lived token from `claude setup-token` (claude-login.ts), saved on the Mac and
// passed by name only; igor never reads any other Claude credential.
import { agentFolder } from '../agents/folder'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { query, type Options, type Query, type SDKMessage, type SDKUserMessage, type SpawnOptions, type SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'
import { translateSdkStream, type AgentSdkMessage } from '@tanstack/ai-claude-code'
import type { BrainStatus } from '@shared/types'
import { bus } from '../bus'
import { paths, readSecret, settings, writeSecret } from '../config'
import { computerAbsent, exec, IGOR_RUN, killSession, spawnExec, workspaceDir } from '../computer/docker'
import { browserSession } from '../computer/tools'
import { logger } from '../log'
import type { Services } from '../services'
import type { AguiEvent, Brain, BrainInput, BrainSession, CodeLogin, OpenSessionOptions } from './types'
import { AsyncQueue } from './queue'
import { claudeErrorMessage, classifyClaudeCode, classifyText, WAITING_DETAIL, type BrainErrorClass } from './errors'
import { igorSdkServer } from './claude-mcp'
import { SetupTokenLogin } from './claude-login'
import { appendStderr, CLAUDE_CONFIG_DIR, CLAUDE_IN_COMPUTER, claudeExec, claudeSessionName, redactTokens, stderrText, TOKEN_ENV, TOKEN_SECRET } from './claude-spawn'
import { ownerName, ownerTimezone } from '../owner'

const log = logger('claude')

/** Our MCP server key; Claude sees igor's tools as `mcp__igor__<name>`. */
export const MCP_SERVER = 'igor'
const MCP_PREFIX = `mcp__${MCP_SERVER}__`
/** Claude Code's own tools, used on the computer itself (no permission prompts: the computer is the boundary) */
export const NATIVE_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite']
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Time to wait for `session_state idle` after a result before ending the turn anyway. */
const IDLE_GRACE_MS = 5_000
const CONTROL_TIMEOUT_MS = 10_000
const KILL_GRACE_MS = 3_000
/** No message at all from Claude for this long during a turn means it is stuck. */
const SILENCE_LIMIT_MS = 50 * 60_000
/** in the computer: a folder whose xdg-open does nothing */
const NO_BROWSER = '/run/igor/no-browser'
/** igor-run session of the sign-in (`claude setup-token` under a pty) */
const SIGNIN_SESSION = 'claude-signin'
export const lostNote = () => `[igor: this conversation's earlier messages could not be restored, so you're starting fresh. Ask ${ownerName()} if you need context.]`
export const steerLead = () => `[${ownerName('The user')} sent this new message while you were working. It is from them, not from a tool.]`
/** lead for a steered message that isn't the owner's (a helper's result, another agent, a takeover note) */
export const steerLeadOther = () => `[A new message arrived while you were working. Its header line says who it is from: it is not from ${ownerName()}, and not from a tool.]`

/** The text of a steered message: a lead line that says who it is from, then the message. */
export function steerText(input: BrainInput): string {
  return `${input.fromUser ? steerLead() : steerLeadOther()}\n${input.text}`
}

const FALLBACK_MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-1', name: 'Claude Fable 5.1' },
]

/**
 * igor's knobs for Claude Code (the SDK adds its own). Nothing of the Mac's environment: the paths,
 * user and sign-in token of the computer are set when the process starts there (claude-spawn.ts).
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
    DISABLE_AUTOUPDATER: '1',
    // Every igor tool stays in view instead of behind a tool search.
    ENABLE_TOOL_SEARCH: 'false',
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '150000',
    // Fail fast to igor's health handling instead of retrying an outage for minutes.
    CLAUDE_CODE_MAX_RETRIES: '3',
    // Never answer with another model than the chosen one.
    CLAUDE_CODE_NO_MODEL_FALLBACK: '1',
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
    // `session_state_changed: idle` marks the real end of a turn (steers included).
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    // Tool calls can wait for an approval (30 min) — don't let Claude give up on them first.
    MCP_TOOL_TIMEOUT: String(45 * 60_000),
    // Claude Code also aborts a call silent for 300 s; the server sends progress, this is the backstop.
    CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(45 * 60_000),
    MCP_TIMEOUT: '30000',
  }
}

/** The saved sign-in token, or null. Read at every process start (a new sign-in applies to new sessions). */
const readToken = () => readSecret(TOKEN_SECRET) || null

/** workspaces known to exist (the /config volume keeps them across restarts and upgrades) */
const workspaces = new Set<string>()
async function ensureWorkspace(dir: string): Promise<void> {
  if (workspaces.has(dir)) return
  const r = await exec(['mkdir', '-p', '--', dir], { timeoutMs: 20_000, cwd: '/' })
  if (r.code !== 0) throw new Error(`couldn't create ${dir} in the computer: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  workspaces.add(dir)
}

// ── shared brain-level state ────────────────────────────────────────────────
interface Health {
  rateLimitedUntil: number
  /** a turn failed for its sign-in; until a new sign-in (or a turn that works) the status says signed out */
  signedOutSeen: boolean
  auth: ({ at: number } & AuthStatus) | null
  models: { id: string; name: string }[] | null
}

interface AuthStatus {
  loggedIn: boolean
  detail: string | null
  /** Claude Code isn't in the computer */
  missing?: boolean
  /** the computer isn't up, so nobody could be asked */
  waiting?: boolean
}

/** the computer isn't running (or Docker isn't): a saved token is assumed good until a turn says otherwise */
const whileDown = (token: boolean): AuthStatus => ({ loggedIn: token, detail: token ? null : WAITING_DETAIL, waiting: true })

/** Asks the computer's Claude Code whether it is signed in (with the saved token, if any). */
async function runAuthStatus(): Promise<AuthStatus> {
  const token = readToken()
  const r = await exec([CLAUDE_IN_COMPUTER, 'auth', 'status', '--json'], {
    timeoutMs: 20_000,
    cwd: '/config',
    env: { CLAUDE_CONFIG_DIR },
    secretEnv: token ? { [TOKEN_ENV]: token } : undefined,
  })
  // stdout holds account details: parse it, never log it.
  try {
    const j = JSON.parse(r.stdout)
    if (typeof j.authMethod === 'string' && /api.?key/i.test(j.authMethod)) log.error(`Claude Code in the computer reports an API key (${j.authMethod}), not the owner's subscription`)
    return { loggedIn: j.loggedIn === true, detail: j.loggedIn === true ? null : 'Sign in to Claude to use it.' }
  } catch {}
  if (computerAbsent(r.stderr)) return whileDown(!!token)
  if (r.code === 126 || r.code === 127 || /executable file not found|no such file or directory/i.test(r.stderr))
    return { loggedIn: false, missing: true, detail: "Claude Code isn't installed in the computer. Update the computer on the Computer page." }
  // no answer: a saved token is assumed good until a turn says otherwise
  log.debug(`claude auth status didn't answer: ${redactTokens(r.stderr, token).slice(0, 300)}`)
  return token ? { loggedIn: true, detail: null } : { loggedIn: false, detail: 'Sign in to Claude to use it.' }
}

export function createClaudeBrain(s: Services): Brain {
  const health: Health = { rateLimitedUntil: 0, signedOutSeen: false, auth: null, models: null }
  /** sessions with a live process in the computer (they hold off container updates) */
  const live = new Set<ClaudeSession>()
  let busyCheckAdded = false
  /** a live process or a sign-in in the computer holds off container updates (registered on first use) */
  const watchBusy = () => {
    if (busyCheckAdded) return
    busyCheckAdded = true
    s.computer.addBusyCheck((restart) => (live.size && !restart ? 'Claude is working in it' : setup.busy() ? 'Claude is being signed in' : null))
  }
  /** the sign-in changed: idle processes stop now (they hold the old token); busy ones at their next turn */
  const retireLive = () => {
    for (const session of live) session.retireIfIdle()
  }

  async function authStatus(force = false): Promise<AuthStatus> {
    if (!force && health.auth && Date.now() - health.auth.at < 60_000) return health.auth
    if (s.computer?.settingUp?.()) return whileDown(!!readToken())
    const r = await runAuthStatus()
    // asked again next time: the computer may be up by then
    health.auth = r.waiting ? null : { at: Date.now(), ...r }
    return r
  }

  const signedIn = () => {
    health.auth = null
    health.signedOutSeen = false
    bus.publish({ type: 'brains.changed' })
  }

  const setup = new SetupTokenLogin({
    spawn: async () => {
      watchBusy()
      await s.computer.ensureUp()
      // a pty (script) so the CLI shows its sign-in screen; wide, so the link is never wrapped.
      // The owner opens the link in their own browser: an xdg-open that does nothing keeps the CLI from
      // also opening it in the computer's Chrome, where the tab would stay (it doesn't go by $BROWSER).
      const script = [
        'stty cols 1000 rows 50 2>/dev/null',
        `mkdir -p ${NO_BROWSER} && ln -sfn /bin/true ${NO_BROWSER}/xdg-open`,
        `PATH=${NO_BROWSER}:$PATH exec ${CLAUDE_IN_COMPUTER} setup-token`,
      ].join('; ')
      return spawnExec([IGOR_RUN, SIGNIN_SESSION, 'script', '-qfec', script, '/dev/null'], {
        cwd: '/config',
        env: { HOME: '/config', CLAUDE_CONFIG_DIR, TERM: 'xterm-256color', LANG: 'en_US.UTF-8', DISPLAY: '', TZ: ownerTimezone(), ...claudeEnv() },
      })
    },
    kill: () => killSession(SIGNIN_SESSION),
    onToken: (token) => {
      writeSecret(TOKEN_SECRET, token)
      fs.chmodSync(path.join(paths.secrets, TOKEN_SECRET), 0o600)
      log.info('Claude is signed in (token saved)')
      signedIn()
      retireLive()
    },
    onEnd: (outcome) => {
      if (outcome === 'success') return
      log.info(`Claude sign-in ended: ${outcome}`)
      // the web app's sign-in form goes away (or offers a new link) at once
      bus.publish({ type: 'brains.changed' })
    },
  })

  const codeLogin: CodeLogin = {
    start: () => setup.start(),
    current: () => setup.current(),
    submit: (code) => setup.submit(code),
    cancel: () => setup.cancel(),
    async signOut() {
      fs.rmSync(path.join(paths.secrets, TOKEN_SECRET), { force: true })
      log.info('Claude signed out (token removed)')
      health.auth = null
      retireLive()
      bus.publish({ type: 'brains.changed' })
    },
  }

  const brain: Brain = {
    id: 'claude',
    codeLogin,
    async status(): Promise<BrainStatus> {
      const cfg = settings()
      const base = { id: 'claude' as const, name: 'Claude', models: health.models ?? FALLBACK_MODELS, defaultModel: cfg.claude.defaultModel }
      if (health.signedOutSeen) return { ...base, state: 'signed_out', detail: readToken() ? "Claude's sign-in stopped working. Sign in again." : 'Sign in to Claude to use it.' }
      const auth = await authStatus()
      if (auth.missing) return { ...base, state: 'unavailable', detail: auth.detail }
      if (auth.waiting && !auth.loggedIn) return { ...base, state: 'waiting', detail: auth.detail }
      if (!auth.loggedIn) return { ...base, state: 'signed_out', detail: auth.detail ?? 'Sign in to Claude to use it.' }
      if (health.rateLimitedUntil > Date.now()) {
        return { ...base, state: 'rate_limited', detail: claudeErrorMessage('rate_limit', { timezone: ownerTimezone(), resetsAt: health.rateLimitedUntil }) }
      }
      return { ...base, state: 'ready', detail: null }
    },
    async open(opts) {
      watchBusy()
      return new ClaudeSession(s, opts, health, { live, signedIn })
    },
    async stop() {
      await setup.cancel()
    },
  }
  return brain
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
  lastMessageAt: number
  watchdog: NodeJS.Timeout | null
}

interface TurnErrors {
  assistant: { code: string; text: string } | null
  rateLimitResetsAt: number | null
  result: { subtype: string; isError: boolean; text: string } | null
}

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
  private token: string | null = null
  /** the context of the run in progress (igor's tools run with it) */
  private runCtx: import('../tools/types').ToolContext | null = null
  /** messages steered in while the turn was still getting the computer ready */
  private preparing: BrainInput[] | null = null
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
    private brainCtl: { live: Set<ClaudeSession>; signedIn(): void },
  ) {
    this.sessionId = opts.resumeSessionId
    this.model = opts.model || settings().claude.defaultModel
    const agent = safe(() => s.agents.get(opts.agentId))
    this.slug = agent?.slug ?? opts.agentId
    this.agentDir = agent ? (safe(() => s.agents.dir(agent)) ?? path.join(paths.agents, agent.slug)) : path.join(paths.agents, opts.agentId)
    this.cwd = workspaceDir(agent ? agentFolder(agent) : this.slug)
    this.browserSession = browserSession({ slug: this.slug, mainThreadId: agent?.mainThreadId ?? opts.threadId }, opts.threadId)
  }

  /** the end of Claude's stderr with tokens removed (kept raw, redacted on every read) */
  private get stderrTail(): string {
    return stderrText(this.stderrRaw, this.token)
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
  private async prepare(ctx: import('../tools/types').ToolContext) {
    try {
      await this.s.computer.ensureUp({ signal: ctx.signal, onStarting: () => ctx.activity('Starting the computer…') })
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
    const options: Options = {
      // the image's pinned CLI, started by spawnProcess inside the computer (never on the Mac)
      pathToClaudeCodeExecutable: CLAUDE_IN_COMPUTER,
      env: claudeEnv(),
      cwd: this.cwd,
      additionalDirectories: [this.agentDir, paths.shared, paths.files, '/config', '/tmp'],
      // SDK isolation: no user/project settings, CLAUDE.md or auto memory from the computer's config dir
      settingSources: [],
      settings: { autoMemoryEnabled: false, autoDreamEnabled: false },
      strictMcpConfig: true,
      systemPrompt: this.opts.systemPrompt,
      tools: NATIVE_TOOLS,
      allowedTools: [...NATIVE_TOOLS, `mcp__${MCP_SERVER}`],
      // No permission prompts: the computer is the agent's own; igor gates risky tools inside them (approvals).
      permissionMode: 'dontAsk',
      mcpServers: {
        [MCP_SERVER]: igorSdkServer(
          MCP_SERVER,
          this.opts.tools,
          (t, a, c) => this.s.tools.execute(t, a, c),
          () => this.runCtx,
        ),
      },
      includePartialMessages: true,
      thinking: { type: 'adaptive', display: 'summarized' },
      model: this.model,
      effort: this.opts.effort,
      ...(this.sessionId ? { resume: this.sessionId } : {}),
      spawnClaudeCodeProcess: (o) => this.spawnProcess(o),
    }
    const q = query({ prompt: input, options })
    this.input = input
    this.q = q
    void this.readLoop(q)
  }

  /**
   * Claude Code in the computer: `docker exec -i … igor-run <session> claude <flags>`, with the token
   * by name only. Killing the docker client doesn't stop the process inside: igor-run --kill does.
   */
  private spawnProcess(o: SpawnOptions): SpawnedProcess {
    const token = readToken()
    this.token = token
    const session = claudeSessionName(this.opts.threadId)
    const plan = claudeExec(o, { session, cwd: this.cwd, token, tz: ownerTimezone(), browserSession: this.browserSession })
    const child = spawnExec(plan.argv, { cwd: plan.cwd, env: plan.env, secretEnv: plan.secretEnv })
    this.child = child
    this.proc = session
    this.brainCtl.live.add(this)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => {
      this.stderrRaw = appendStderr(this.stderrRaw, d)
    })
    child.on('error', (e) => log.warn('claude process error', e))
    child.once('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
        this.brainCtl.live.delete(this)
      }
      // the workspace may have been removed (the process couldn't start in it): check it next time
      if (/chdir|no such file or directory/i.test(this.stderrTail)) workspaces.delete(this.cwd)
      if (code && !this.closed) log.warn(`claude exited with code ${code}${signal ? ` (${signal})` : ''}: ${this.stderrTail.slice(-500).trim()}`)
      // whatever the process group still holds (Bash children, the SDK's watchdog) goes too
      void killSession(session).catch(() => {})
    })
    const onAbort = () => {
      void killSession(session).catch(() => {})
      killGroup(child, 'SIGTERM')
    }
    o.signal.addEventListener('abort', onAbort, { once: true })
    child.once('exit', () => o.signal.removeEventListener('abort', onAbort))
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
      // The subscription sign-in only: an API key must never be what Claude Code uses here.
      if (m.apiKeySource === 'ANTHROPIC_API_KEY' || m.apiKeySource === 'apiKeyHelper') log.error(`Claude is using an API key (${m.apiKeySource}), not the owner's subscription`)
    }
    if (m.type === 'rate_limit_event' && m.rate_limit_info.status === 'rejected') {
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
    turn.lastMessageAt = Date.now()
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
    turn.watchdog = setInterval(() => {
      if (Date.now() - turn.lastMessageAt < SILENCE_LIMIT_MS) return
      log.error(`Claude went silent for ${Math.round(SILENCE_LIMIT_MS / 60_000)} min in thread ${this.opts.threadId}; restarting it`)
      this.disarm(turn)
      turn.queue.fail(new Error('Claude stopped responding.'))
      if (this.turn === turn) this.turn = null
      void this.stopProcess()
    }, 60_000)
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
    for (let attempt = 0; ; attempt++) {
      // Set the turn up before the first yield, so a steer() right after RUN_STARTED finds it.
      let setupError: AguiEvent | null = null
      let turn: Turn | null = null
      const errors: TurnErrors = { assistant: null, rateLimitResetsAt: null, result: null }
      if (this.closed) setupError = runError(this.model, 'This Claude session was closed.', 'closed')
      else if (this.turn) setupError = runError(this.model, 'Claude is still busy with the previous turn.', 'busy')
      else {
        // signed out or in again since this process started: it carries the old token
        if (this.q && this.token !== readToken()) await this.stopProcess()
        if (!this.q) {
          // a new process: the computer must be up (started now if it isn't) and the workspace there
          this.preparing = []
          try {
            await this.prepare(run.ctx)
          } catch (e) {
            const msg = String((e as Error)?.message ?? e)
            setupError = run.ctx.signal.aborted
              ? { type: 'RUN_FINISHED', runId, threadId, model: this.model, timestamp: Date.now(), finishReason: 'stop', interrupted: true }
              : this.errorEvent('computer', msg, undefined, (e as { reason?: string }).reason)
          }
        }
        const steered = this.preparing ?? []
        this.preparing = null
        if (!setupError && this.closed) setupError = runError(this.model, 'This Claude session was closed.', 'closed')
        if (!setupError) {
          try {
            this.start()
            turn = { queue: new AsyncQueue(), sawResult: false, steerPending: false, interrupted: false, idleTimer: null, q: this.q, lastMessageAt: Date.now(), watchdog: null }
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

      // Claude no longer has the stored conversation (transcript deleted / config dir changed):
      // start a new one once, and tell the model it lost the earlier context.
      const lost = crash || errors.result?.isError ? `${(crash as Error)?.message ?? ''} ${errors.result?.text ?? ''} ${this.stderrTail}` : ''
      if (attempt === 0 && shown === 0 && !turn.interrupted && /No conversation found with session ID/i.test(lost)) {
        log.warn(`Claude lost conversation ${this.sessionId}; starting a new one`)
        await this.stopProcess()
        this.sessionId = null
        turnInput = { ...input, text: `${lostNote()}\n${input.text}` }
        continue
      }
      yield this.finish(runId, turn, errors, terminal, crash)
      return
    }
  }

  private finish(runId: string, turn: Turn, errors: TurnErrors, terminal: AguiEvent | null, crash: unknown): AguiEvent {
    if (turn.interrupted) return { type: 'RUN_FINISHED', runId, threadId: this.opts.threadId, model: this.model, timestamp: Date.now(), finishReason: 'stop', interrupted: true }
    if (errors.assistant) {
      const cls = classifyClaudeCode(errors.assistant.code, errors.assistant.text)
      return this.errorEvent(cls, errors.assistant.text, errors.rateLimitResetsAt ?? undefined)
    }
    if (errors.rateLimitResetsAt !== null && errors.result?.isError) return this.errorEvent('rate_limit', '', errors.rateLimitResetsAt)
    if (crash) {
      const text = `${(crash as Error)?.message ?? crash}\n${this.stderrTail}`
      return this.errorEvent(classifyText(text), (crash as Error)?.message ?? String(crash))
    }
    if (!terminal) return this.errorEvent(classifyText(this.stderrTail), this.stderrTail.trim() || 'Claude ended the turn without a result.')
    if (errors.result?.isError) {
      return this.errorEvent(classifyText(errors.result.text), errors.result.text || errors.result.subtype)
    }
    // it works: a sign-in that failed earlier is fixed
    if (this.health.signedOutSeen) this.brainCtl.signedIn()
    // only now: signed out, Claude Code lists other models than your plan has
    if (!this.health.models) void this.loadModels()
    return terminal
  }

  /** `reason`: why the computer can't run, from the computer service (fit for the owner) */
  private errorEvent(cls: BrainErrorClass, detail: string, resetsAt?: number, reason?: string): AguiEvent {
    // the computer failed under it: the next turn checks it again (and starts it) instead of trusting it is up
    if (cls === 'computer') this.s.computer.markSuspect()
    if (cls === 'auth') {
      this.health.signedOutSeen = true
      this.health.auth = null
      bus.publish({ type: 'brains.changed' })
    }
    if (cls === 'rate_limit') {
      const at = resetsAt ? (resetsAt < 1e12 ? resetsAt * 1000 : resetsAt) : this.health.rateLimitedUntil || undefined
      if (at && at > this.health.rateLimitedUntil) this.health.rateLimitedUntil = at
      resetsAt = at
      bus.publish({ type: 'brains.changed' })
    }
    const message = claudeErrorMessage(cls, {
      timezone: ownerTimezone(),
      resetsAt,
      detail: detail.trim().split('\n')[0],
      reason,
    })
    log.warn(`claude turn failed (${cls}): ${redactTokens(detail, this.token).trim().slice(0, 300)}`)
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
    const input = this.input
    this.q = null
    this.input = null
    input?.end()
    try {
      q?.close()
    } catch {}
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((r) => child.once('exit', () => r()))
      const t = setTimeout(() => killGroup(child, 'SIGKILL'), KILL_GRACE_MS)
      await Promise.race([exited, new Promise<void>((r) => setTimeout(r, KILL_GRACE_MS + 2_000))])
      clearTimeout(t)
    }
    // The process in the computer and whatever its group still holds (Bash children, the SDK's watchdog).
    const proc = this.proc
    if (proc) await withDeadline(killSession(proc), CONTROL_TIMEOUT_MS).catch((e) => log.warn(`igor-run --kill ${proc} failed: ${(e as Error)?.message ?? e}`))
    if (child?.pid) killGroup(child, 'SIGKILL')
    if (this.child === child) this.child = null
    this.brainCtl.live.delete(this)
  }

  /** the sign-in changed: stop the process now if no turn is using it (the next turn starts a new one) */
  retireIfIdle(): void {
    if (this.closed || this.turn || this.preparing || !this.q) return
    void this.stopProcess()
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
      const list = await withDeadline(q.supportedModels(), CONTROL_TIMEOUT_MS)
      const models = list
        .filter((m) => m.value && m.value !== 'default')
        .map((m) => {
          const id = m.resolvedModel && m.resolvedModel.startsWith('claude-') ? m.resolvedModel : m.value
          return { id, name: modelName(id, m.displayName || m.value) }
        })
      if (models.length) this.health.models = dedupeModels(models)
    } catch (e) {
      log.debug('could not list Claude models', e)
    }
  }
}

/** "Claude Opus 5.5" for claude-opus-5-5 (Claude Code says just "Opus"); anything else by its own name */
export function modelName(id: string, shown: string): string {
  const m = id.match(/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?=$|[-[@])/)
  if (!m) return shown
  const long = id.endsWith('[1m]') ? ' (1M context)' : ''
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}${long}`
}

function dedupeModels(models: { id: string; name: string }[]) {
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
