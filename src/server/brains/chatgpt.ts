// ChatGPT brain: TanStack AI `chat()` with the Codex harness adapter. Codex runs inside igor's
// computer (one `codex exec` per turn through the "docker" sandbox provider in codex-sandbox.ts,
// resumed by Codex thread id). The owner's ChatGPT sign-in stays on the Mac (chatgpt-auth.ts) and model
// calls go through igor's relay there (chatgpt-relay.ts). Codex works with its own shell and apply_patch
// in the machine; igor's tools reach it as TanStack server tools over a per-turn bridge on the Mac's
// loopback and run through the registry.
import { agentFolder } from '../agents/folder'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { chat, toolDefinition, type JSONSchema, type ModelMessage } from '@tanstack/ai'
import { codexText } from '@tanstack/ai-codex'
import { defineSandbox, withSandbox } from '@tanstack/ai-sandbox'
import type { Agent, BrainStatus, Effort } from '@shared/types'
import { bus } from '../bus'
import { paths, settings } from '../config'
import { computerAbsent, workspaceDir } from '../computer/docker'
import { browserSession } from '../computer/tools'
import { logger, redact } from '../log'
import type { Services } from '../services'
import { sharedPath } from '../shared-folders'
import type { ToolContext, ToolDef } from '../tools/types'
import { ChatgptAuth, SignedOut } from './chatgpt-auth'
import { ChatgptRelay, listModels, type ModelFailure } from './chatgpt-relay'
import { BRIDGE_HOST, codexCommand, CODEX_HOME, dockerSandbox, RELAY_KEY_ENV, sessionName, withLoopbackBridge, type ComputerProcessDeps } from './codex-sandbox'
import { chatgptErrorMessage, classifyOpenai, classifyText, computerDownMessage, WAITING_DETAIL, type BrainErrorClass } from './errors'
import { earlier, recentMessages } from './history'
import type { Harness } from './harness'
import type { AguiEvent, Brain, BrainInput, BrainSession, OpenSessionOptions } from './types'
import { ownerTimezone } from '../owner'

const log = logger('chatgpt')

const TURN_TIMEOUT_MS = 60 * 60_000
/** Codex waits this long for one igor tool call (approvals can take 30 min). */
const TOOL_TIMEOUT_SEC = 45 * 60
/** the account's models are looked at again after this, when somebody looks at the status */
const MODELS_FRESH_MS = 60 * 60_000
const KEEP_ALIVE_MS = 12 * 60 * 60_000
/** status() never waits longer than this for the computer's answer. */
const STATUS_WAIT_MS = 1_000
/** Codex writes this into a thread and never resumes it with another one: don't rename it. (Nor "OpenAI" as its name: that turns other routes on.) */
const PROVIDER = 'igor_chatgpt'
/** a thread Codex can't go on with: it's gone, or it was made with another way to sign in (or it's too long: `lost`) */
const LOST = /no rollout found|no saved session|model provider|invalid_encrypted_content/i

const FALLBACK_MODELS = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna' },
]

const toml = (s: string) => JSON.stringify(s)

/** Codex's own tools: shell (+ unified exec) on, so it works in the computer like Claude does. */
const FEATURES_ON = ['shell_tool', 'unified_exec']
/** Off: Codex's agents, apps/plugins, its own browser and computer use (the computer has `browser`), memories (igor owns memory). */
const FEATURES_OFF = ['multi_agent', 'multi_agent_v2', 'apps', 'plugins', 'image_generation', 'computer_use', 'browser_use', 'goals', 'hooks', 'memories', 'tool_suggest', 'skill_search']

const features = (onlyLooks = false) => ({
  ...Object.fromEntries(FEATURES_ON.map((f) => [`features.${f}`, String(!onlyLooks)])),
  ...Object.fromEntries(FEATURES_OFF.map((f) => [`features.${f}`, 'false'])),
})

/** Without a shell it still patches files. In a call it only looks. */
export const sandboxOf = (onlyLooks = false) => (onlyLooks ? 'read-only' : 'danger-full-access')

export function codexConfig(o: { effort: Effort; instructionsFile: string; relay: { port: number; search: boolean }; /** a call: no shell */ onlyLooks?: boolean }): Record<string, string> {
  const url = `http://${BRIDGE_HOST}:${o.relay.port}/v1`
  const provider = [
    'name="ChatGPT plan"',
    `base_url=${toml(url)}`,
    `model_catalog_url=${toml(`${url}/models`)}`,
    `env_key=${toml(RELAY_KEY_ENV)}`,
    'wire_api="responses"',
    'requires_openai_auth=false',
    'supports_websockets=false',
    `supports_standalone_web_search=${o.relay.search}`,
  ]
  return {
    ...features(o.onlyLooks),
    // the models' own catalog turns Codex's helpers on again, whatever the features say
    'agents.enabled': 'false',
    model_provider: toml(PROVIDER),
    [`model_providers.${PROVIDER}`]: `{${provider.join(',')}}`,
    // igor's prompt is the instructions; no AGENTS.md pickup from the workspace
    project_doc_max_bytes: '0',
    model_reasoning_effort: toml(o.effort),
    model_instructions_file: toml(o.instructionsFile),
    check_for_update_on_startup: 'false',
    'mcp_servers.tanstack.tool_timeout_sec': String(TOOL_TIMEOUT_SEC),
    'mcp_servers.tanstack.startup_timeout_sec': '30',
    // read-only, Codex would ask about igor's tools, and nobody answers there: igor asks itself
    ...(o.onlyLooks && { 'mcp_servers.tanstack.default_tools_approval_mode': '"approve"' }),
  }
}

/** Environment of Codex in the computer (on top of the image's ENV). No API keys: the turn's key to the relay comes on its own. */
export function codexEnv(agent: Pick<Agent, 'slug' | 'mainThreadId'>, threadId: string): Record<string, string> {
  return {
    CODEX_HOME,
    TZ: ownerTimezone(),
    // the agent's own tabs in the computer's Chrome (the `browser` wrapper)
    AGENT_BROWSER_SESSION: browserSession(agent, threadId),
    NO_COLOR: '1',
    // who OpenAI sees asking: the name igor is registered with
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'igor',
  }
}

interface Health {
  /** the account's models, as last seen, and when that was */
  models: { id: string; name: string }[] | null
  modelsAt: number
  rateLimitedUntil: number
  /** OpenAI said that plan can't be used here */
  unusable: boolean
}

/** What a session needs of the brain. */
interface Link {
  auth: ChatgptAuth
  relay: ChatgptRelay
  health: Health
}

/** the wanted one, or the account's first when it doesn't have that */
const modelOf = (h: Health, wanted = settings().codex.defaultModel) => (!h.models || h.models.some((m) => m.id === wanted) ? wanted : h.models[0].id)

export interface ChatgptBrainOptions {
  /** stand-ins for auth.openai.com and api.openai.com/v1; tests */
  issuer?: string
  api?: string
  /** how processes start and stop in the computer, the workspace folder and the codex binary; tests run them locally */
  computer?: { deps?: ComputerProcessDeps; workspace?: (slug: string) => string; codex?: string }
  /** Codex's updates (its version shows in the status) */
  harness?: Harness
}

export function createChatgptBrain(s: Services, o: ChatgptBrainOptions = {}): Brain {
  const health: Health = { models: null, modelsAt: 0, rateLimitedUntil: 0, unusable: false }
  const changed = () => bus.publish({ type: 'brains.changed' })
  const auth = new ChatgptAuth({
    issuer: o.issuer,
    onChange: changed,
    onAccount() {
      relay.endAll()
      relay.search = true
      Object.assign(health, { models: null, modelsAt: 0, rateLimitedUntil: 0, unusable: false })
    },
    async refusal(token) {
      const r = await listModels(token, o.api).catch(() => null)
      return r && 'failure' in r && classifyOpenai(r.failure) === 'account' ? chatgptErrorMessage('account', {}) : null
    },
  })
  const relay = new ChatgptRelay(auth, o.api)

  /** Asks for the account's models. It costs nothing, and shows whether the sign-in still works: OpenAI tells nobody when igor is disconnected there. */
  const lookAgain = async () => {
    const who = auth.account()?.clientId
    if (!who) return
    health.modelsAt = Date.now()
    /** …in a minute */
    const notNow = (why: string) => {
      log.info(`could not list ChatGPT's models: ${why}`)
      health.modelsAt = Date.now() - MODELS_FRESH_MS + 60_000
    }
    try {
      const token = await auth.access()
      let r = await listModels(token, o.api)
      if ('failure' in r && r.failure.status === 401) r = await listModels(await auth.access(token), o.api)
      if ('failure' in r) return notNow(`${r.failure.status} ${r.failure.code ?? ''}`)
      if (!r.models.length || auth.account()?.clientId !== who || JSON.stringify(r.models) === JSON.stringify(health.models)) return
      health.models = r.models
      changed()
    } catch (e) {
      notNow((e as Error)?.message)
    }
  }
  // a sign-in nobody uses ends after 30 days
  const timer = setInterval(() => void lookAgain(), KEEP_ALIVE_MS)
  timer.unref()

  /** can a turn start right away? (one starts the computer if it has to) */
  const computerUp = async (): Promise<boolean> => {
    if (!s.computer) return true
    if (s.computer.settingUp?.()) return false
    let t: NodeJS.Timeout | undefined
    const slow = new Promise<null>((r) => (t = setTimeout(r, STATUS_WAIT_MS, null)))
    const st = await Promise.race([s.computer.status().catch(() => null), slow])
    clearTimeout(t)
    return st?.state !== 'stopped' && st?.state !== 'unavailable'
  }

  return {
    id: 'chatgpt',
    async status(): Promise<BrainStatus> {
      const who = auth.account()
      if (who && Date.now() - health.modelsAt > MODELS_FRESH_MS) void lookAgain()
      const base = {
        id: 'chatgpt' as const,
        name: 'ChatGPT',
        account: who && { kind: 'subscription' as const, label: who.label, plan: null, endsAt: null },
        models: health.models ?? FALLBACK_MODELS,
        defaultModel: modelOf(health),
        ...(o.harness && { software: o.harness.software('codex') }),
      }
      if (!who) return { ...base, state: 'signed_out', detail: auth.ended() ? 'ChatGPT signed igor out.' : null }
      if (health.unusable) return { ...base, state: 'unavailable', detail: chatgptErrorMessage('account', {}) }
      if (!(await computerUp())) return { ...base, state: 'waiting', detail: WAITING_DETAIL }
      if (health.rateLimitedUntil > Date.now()) return { ...base, state: 'rate_limited', detail: chatgptErrorMessage('rate_limit', {}) }
      return { ...base, state: 'ready', detail: null }
    },
    async open(opts) {
      return new ChatgptSession(s, opts, { auth, relay, health }, o.computer ?? {})
    },
    signIn: auth,
    async stop() {
      clearInterval(timer)
      await relay.stop()
      await auth.stop()
    },
  }
}

export class ChatgptSession implements BrainSession {
  /** "<client id>/<codex thread>": a thread holds reasoning only its own account can read, so another one starts afresh */
  private sessionId: string | null
  private ctx: ToolContext | null = null
  private abort: AbortController | null = null
  private running = false
  private interrupted = false
  private steers: BrainInput[] = []
  /** what OpenAI said no with in the last turn */
  private failure: ModelFailure | null = null
  private closed = false
  /** the agent's workspace in the computer (a stable cwd keeps resume working) */
  private readonly cwd: string
  /** igor's prompt, in the agent's folder (mounted at the same path in the computer) */
  private readonly instructionsFile: string
  private instructionsWritten: string | null = null
  private readonly agent: Pick<Agent, 'slug' | 'mainThreadId'>
  /** igor-run session of this thread's `codex exec` */
  private readonly session: string
  private readonly tanstackTools: ReturnType<typeof toTanstackTools>

  constructor(
    private s: Services,
    private opts: OpenSessionOptions,
    private link: Link,
    private computer: NonNullable<ChatgptBrainOptions['computer']> = {},
  ) {
    this.sessionId = opts.resumeSessionId
    this.agent = agentOf(s, opts.agentId)
    this.cwd = (computer.workspace ?? workspaceDir)(agentFolder(this.agent))
    // a new name each time: the computer goes on not finding a file that was gone a moment ago, also when it's back
    this.instructionsFile = path.join(agentDir(s, opts.agentId, this.agent.slug), '.codex', `${this.instructionsName}${randomBytes(4).toString('hex')}.md`)
    this.session = sessionName('codex', this.agent.slug, opts.threadId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12))
    this.tanstackTools = toTanstackTools(opts.tools, (tool, args) => {
      const ctx = this.ctx
      if (!ctx) throw new Error('No run is active; the tool was not run.')
      return s.tools.execute(tool, args, ctx)
    })
  }

  /** (another account has other ones) */
  private get model() {
    return modelOf(this.link.health, this.opts.model || undefined)
  }

  private get instructionsName() {
    return `${this.opts.threadId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'thread'}.`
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
    let isRead = false
    try {
      yield started
      while (next && !this.interrupted && !this.closed) {
        turn++
        terminal = null
        this.failure = null
        const resumed = this.thread()
        const who = this.link.auth.clientId
        let quiet = true
        for await (const ev of this.oneTurn(next, `${runId}${turn > 1 ? `-${turn}` : ''}`)) {
          if (ev.type === 'RUN_STARTED') {
            // Codex's first word: it has the prompt
            isRead = true
            continue
          }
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
          quiet = false
          // Codex counts its messages and calls from the start in each of its turns, and this is one run
          const own = (id: unknown) => (turn > 1 ? `x${turn}-${String(id)}` : id)
          yield { ...ev, ...(ev.messageId !== undefined && { messageId: own(ev.messageId) }), ...(ev.toolCallId !== undefined && { toolCallId: own(ev.toolCallId) }) }
        }
        if (resumed && quiet && terminal?.type === 'RUN_ERROR' && this.lost(String(terminal.message))) {
          log.info('Codex can’t go on with its thread; starting a new one with the recent messages')
          this.sessionId = null
          continue
        }
        // Keep the Codex thread only once a turn really ran in it (a failed first turn leaves an empty one).
        if (newSession && newSession !== resumed && (terminal?.type === 'RUN_FINISHED' || this.interrupted)) {
          this.sessionId = `${who}/${newSession}`
          try {
            this.opts.onSessionId(this.sessionId)
          } catch (e) {
            log.warn('onSessionId failed', e)
          }
        }
        newSession = null
        if (terminal?.type === 'RUN_ERROR') break
        const { health } = this.link
        if (terminal && (health.unusable || health.rateLimitedUntil > Date.now())) {
          health.unusable = false
          health.rateLimitedUntil = 0
          bus.publish({ type: 'brains.changed' })
        }
        // The owner wrote again while Codex worked: continue in the same run with what they added.
        next = this.steers.length ? mergeInputs(this.steers.splice(0)) : null
      }
    } catch (e) {
      crash = e
    } finally {
      // Also reached when the caller stops reading early: kill codex and free the session.
      this.abort?.abort(new Error('run ended'))
      this.running = false
      this.abort = null
      this.ctx = null
    }

    if (this.interrupted) {
      yield { type: 'RUN_FINISHED', runId, threadId, model: this.model, timestamp: Date.now(), finishReason: 'stop', interrupted: true, ...(!isRead && { unread: true }) }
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

  /** the Codex thread to go on with, when it's this account's */
  private thread(): string | null {
    const [who, id] = this.sessionId?.split('/') ?? []
    return id && who === this.link.auth.clientId ? id : null
  }

  private lost(message: string): boolean {
    return LOST.test(`${message} ${this.failure?.code}`) || (this.failure ? classifyOpenai(this.failure) : classifyText(message)) === 'context'
  }

  private async *oneTurn(input: BrainInput, runId: string): AsyncIterable<AguiEvent> {
    // written on the Mac into the agent's folder, which the computer mounts at the same path: no exec
    if (this.instructionsWritten !== this.opts.systemPrompt) {
      const dir = path.dirname(this.instructionsFile)
      if (!sharedPath(dir)) throw new Error(`${dir} is a link to somewhere else.`)
      fs.mkdirSync(dir, { recursive: true })
      // what an igor that was killed left behind
      for (const f of fs.readdirSync(dir)) if (f.startsWith(this.instructionsName)) fs.rmSync(path.join(dir, f), { force: true })
      fs.writeFileSync(this.instructionsFile, this.opts.systemPrompt, { flag: 'wx' })
      this.instructionsWritten = this.opts.systemPrompt
    }

    const ac = new AbortController()
    this.abort = ac
    const { auth, relay } = this.link
    try {
      await auth.access()
    } catch (e) {
      // Codex would find out by itself, but not say so
      this.failure = e instanceof SignedOut ? { status: 401, code: null, message: e.message } : { status: 503, code: 'igor_unreachable', message: (e as Error).message }
      yield runError(this.model, this.failure.message, 'unknown')
      return
    }
    // the container runs (free when it was just seen running) and leftovers of a crash are gone
    try {
      await this.s.computer?.ensureUp({ signal: ac.signal })
    } catch (e) {
      if (ac.signal.aborted) return
      // the computer service's own sentence (fit for the owner)
      yield runError(this.model, computerDownMessage(String((e as Error)?.message ?? e)), 'computer')
      return
    }
    const timer = setTimeout(() => ac.abort(new Error('turn timeout')), TURN_TIMEOUT_MS)
    const grant = relay.grant()
    const sandbox = defineSandbox({
      id: `igor-codex-${this.opts.agentId}`,
      provider: dockerSandbox({ session: this.session, cwd: this.cwd, secretEnv: { [RELAY_KEY_ENV]: grant.key }, deps: this.computer.deps }),
      lifecycle: { reuse: 'none', destroyOnComplete: true },
      fileEvents: false,
    })
    const adapter = codexText(this.model as never, {
      // never 'host': that would copy the Mac's own Codex login in
      authMode: 'api-key',
      codexExecutable: codexCommand(this.computer.codex),
      cwd: this.cwd,
      // the computer is the boundary: Codex's shell and patches act freely inside it
      sandboxMode: sandboxOf(this.opts.onlyLooks),
      approvalPolicy: 'never',
      skipGitRepoCheck: true,
      webSearchMode: 'live',
      env: codexEnv(this.agent, this.opts.threadId),
      config: codexConfig({ onlyLooks: this.opts.onlyLooks, effort: this.opts.effort, instructionsFile: this.instructionsFile, relay: { port: await relay.port(), search: relay.search } }),
    })
    const thread = this.thread()
    const messages = this.messagesFor(input, !!thread)
    try {
      const stream = chat({
        adapter,
        messages,
        threadId: this.opts.threadId,
        runId,
        tools: this.tanstackTools,
        modelOptions: thread ? { sessionId: thread } : {},
        abortController: ac,
        middleware: [withSandbox(sandbox), withLoopbackBridge],
        // what went wrong igor logs itself, redacted, in its own lines
        debug: false,
      }) as AsyncIterable<AguiEvent>
      for await (const ev of stream) yield ev
    } finally {
      clearTimeout(timer)
      this.failure = grant.failure
      grant.end()
      if (!ac.signal.aborted) ac.abort()
    }
  }

  /** With a Codex thread to resume, only the new message; otherwise recent thread history too: told, so that it isn't an example of how to answer. */
  private messagesFor(input: BrainInput, resuming: boolean): ModelMessage[] {
    const before = resuming ? '' : earlier(recentMessages(this.s.threads, this.opts.threadId))
    return [{ role: 'user', content: withImagePaths({ ...input, text: before + input.text }) }]
  }

  private errorEvent(raw: string): AguiEvent {
    const detail = redact(raw)
    if (computerAbsent(detail)) {
      // Docker's text goes to the log only; the next turn checks the computer again (and starts it)
      log.warn(`chatgpt turn failed: the computer is not answering: ${detail.slice(0, 300)}`)
      this.s.computer?.markSuspect()
      return runError(this.model, computerDownMessage(), 'computer')
    }
    const { auth, health } = this.link
    const f = this.failure
    // OpenAI's own answer says more than what Codex makes of it
    const cls: BrainErrorClass = !auth.account() ? 'auth' : f ? classifyOpenai(f) : classifyText(detail)
    if (cls === 'rate_limit') health.rateLimitedUntil = Date.now() + 15 * 60_000
    if (cls === 'account') health.unusable = true
    if (cls === 'rate_limit' || cls === 'account') bus.publish({ type: 'brains.changed' })
    log.warn(`chatgpt turn failed (${cls}): ${f ? `${f.status} ${f.code ?? ''} ` : ''}${detail.slice(0, 500)}`)
    const message = chatgptErrorMessage(cls, { detail: f?.message || detail.match(/^Error: (.+)/m)?.[1] || detail.split('\n')[0] })
    return runError(this.model, message, cls)
  }

  async steer(input: BrainInput): Promise<void> {
    if (this.closed || !this.running) throw new Error('No turn in progress to steer; start a new run instead.')
    this.steers.push(input)
  }

  /** Codex starts with every turn; the computer and a fresh token needn't wait for the first one. */
  async warm(): Promise<void> {
    if (this.closed || this.running) return
    await Promise.all([this.link.auth.access(), this.s.computer?.ensureUp()])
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
