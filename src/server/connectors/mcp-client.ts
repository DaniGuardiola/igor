// One MCP client connection per connector (stdio child or Streamable HTTP), shared by all agents.
// Started lazily, stopped after 15 min idle, restarted with backoff after a crash. Every call has
// a deadline that pauses while an elicitation (approval) is pending. The stdio child runs in its
// own process group and is killed with it.
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { ElicitRequestSchema, ErrorCode, McpError, ResultSchema, type ElicitResult, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { SIGNED_OUT } from '../../plugin/protocol'
import { redact, type Logger } from '../log'
import type { JsonSchema, ToolContent, ToolContext, ToolResult } from '../tools/types'
import { spawnGroup, stopChild } from './proc'

export type McpLaunch =
  | {
      transport: 'stdio'
      command: string
      args: string[]
      env: NodeJS.ProcessEnv
      /** what it got that isn't to be read in the log or in an error */
      secrets?: string[]
      cwd?: string
      /** the program is fetched before it runs (npx, uvx): the first start may take minutes */
      downloads?: boolean
      /** plain words for a start that failed, from the last lines it printed; null = nothing better to say */
      explain?(lines: string[]): string | null
    }
  | {
      transport: 'http'
      url: string
      headers?: Record<string, string>
      /** signed in on the service's page (plugins/oauth.ts), and what it's asked with then */
      authProvider?: OAuthClientProvider
      fetch?: typeof fetch
    }

export interface McpTool {
  name: string
  description: string
  inputSchema: JsonSchema
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
}

export type ElicitParams = { message: string; requestedSchema?: unknown; mode?: string; [k: string]: unknown }

export interface McpConnectionOptions {
  id: string
  /** human name used in error messages ("Proton Calendar"); a function when it can change (renaming a custom connector) */
  name: string | (() => string)
  /** build the launch spec; throw an Error with a human message when it can't start */
  launch: () => McpLaunch | Promise<McpLaunch>
  /** before it connects: answers to what the server may ask igor */
  setup?: (client: Client) => void
  requestTimeoutMs: number
  idleMs?: number
  log: Logger
  /** handle a server's elicitation request in the context of the tool call that caused it */
  onElicit?: (ctx: ToolContext, params: ElicitParams) => Promise<ElicitResult>
  onStateChange?: () => void
  /** it doesn't let igor in (any more) */
  onSignedOut?: () => void
  /** the server's tool list was (re)fetched */
  onTools?: (tools: McpTool[]) => void
}

const MAX_TEXT = 60_000
const START_TIMEOUT = 30_000
const DOWNLOAD_START_TIMEOUT = 180_000
/**
 * `_meta` key igor puts on every tools/call; a server that elicits should echo it in the
 * elicitation's `_meta` so the approval lands on the call that asked (pass-helper/pass.mjs does).
 */
export const CALL_META_KEY = 'igor/call'

/** The service wants the owner to sign in (again). */
export class SignedOutError extends Error {}

type ActiveCall = { token: string; ctx: ToolContext; pause(): () => void }

/**
 * Which in-flight call an elicitation belongs to: the one whose token it echoes, else the only
 * call in flight. null when it can't be told (several calls and no token): guessing would put
 * the approval in the wrong thread and pause the wrong deadline.
 */
export function callForElicitation<T extends { token: string }>(active: T[], params: { [k: string]: unknown }): T | null {
  const meta = params?._meta as Record<string, unknown> | undefined
  const token = meta && typeof meta === 'object' ? meta[CALL_META_KEY] : undefined
  if (typeof token === 'string' && token) return active.find((a) => a.token === token) ?? null
  return active.length === 1 ? active[0] : null
}

export class McpConnection {
  private client: Client | null = null
  private starting: Promise<Client> | null = null
  private stopping = false
  /** dispose() was called: never start again (and cut a crash-backoff wait short) */
  private disposed = false
  private readonly disposing = new AbortController()
  private idleTimer: NodeJS.Timeout | null = null
  private failures = 0
  private lastFailureAt = 0
  private active: ActiveCall[] = []
  private requests = 0
  private secrets: string[] = []
  lastError: string | null = null
  tools: McpTool[] | null = null

  constructor(private o: McpConnectionOptions) {}

  private get name(): string {
    return typeof this.o.name === 'function' ? this.o.name() : this.o.name
  }

  get state(): 'stopped' | 'starting' | 'ready' | 'error' {
    if (this.starting) return 'starting'
    if (this.client) return 'ready'
    if (this.lastError && this.failures > 0) return 'error'
    return 'stopped'
  }

  get running() {
    return this.client !== null
  }

  /** calls and requests going on */
  get busy(): number {
    return this.active.length + this.requests
  }

  /** Tool list straight from the server (starts it if needed). */
  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    const client = await this.ensure(signal)
    this.touch()
    return this.tools ?? (await this.fetchTools(client))
  }

  async callTool(name: string, args: unknown, ctx: ToolContext, timeoutMs = this.o.requestTimeoutMs): Promise<ToolResult> {
    try {
      return await this.callOnce(name, args, ctx, timeoutMs)
    } catch (e) {
      // A Streamable HTTP session can expire on the server side; the request never ran, so retry once.
      if (sessionGone(e)) {
        this.o.log.info(`${this.o.id}: session expired, reconnecting`)
        await this.stop()
        try {
          return await this.callOnce(name, args, ctx, timeoutMs)
        } catch (e2) {
          return this.failed(e2, timeoutMs)
        }
      }
      return this.failed(e, timeoutMs)
    }
  }

  /** igor's own requests to the host of a plugin ("igor/check"). They take as long as they take: `signal` ends them. */
  async request(method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    this.requests++
    this.touch()
    try {
      const client = await this.ensure(signal)
      const answer = await client.request({ method, params } as never, ResultSchema, { signal, timeout: 24 * 3600_000 })
      this.failures = 0
      return answer
    } catch (e) {
      throw signal.aborted ? this.ended(signal) : this.why(e)
    } finally {
      this.requests--
      this.touch()
    }
  }

  private async callOnce(name: string, args: unknown, ctx: ToolContext, timeoutMs: number): Promise<ToolResult> {
    const client = await this.ensure(ctx.signal)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    // our own deadline, paused while the server waits on an approval (elicitation); the
    // registry's deadline for this call is paused with it
    const ac = new AbortController()
    let timer: NodeJS.Timeout | null = null
    let timedOut = false
    let finished = false
    let pauses = 0
    const arm = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        ac.abort()
      }, timeoutMs)
    }
    const entry: ActiveCall = {
      token: randomUUID(),
      ctx,
      pause: () => {
        if (pauses++ === 0 && timer) {
          clearTimeout(timer)
          timer = null
        }
        const resumeOuter = ctx.pauseDeadline?.() ?? (() => {})
        let resumed = false
        return () => {
          if (resumed) return
          resumed = true
          resumeOuter()
          if (--pauses === 0 && !finished) arm()
        }
      },
    }
    const onAbort = () => ac.abort()
    ctx.signal.addEventListener('abort', onAbort, { once: true })
    this.active.push(entry)
    arm()
    try {
      const res = await client.callTool({ name, arguments: (args ?? {}) as Record<string, unknown>, _meta: { [CALL_META_KEY]: entry.token } }, undefined, {
        signal: ac.signal,
        timeout: 24 * 3600_000,
      })
      this.failures = 0
      this.lastError = null
      const result = convertResult(res as any)
      if (!result.isError) return result
      return { ...result, content: result.content.map((c) => (c.type === 'text' ? { ...c, text: this.hide(c.text) } : c)) }
    } catch (e) {
      if (timedOut) {
        // a wedged server answers nothing; restart it on the next call unless others are mid-call
        if (this.busy <= 1) void this.stop()
        throw new McpError(ErrorCode.RequestTimeout, 'timeout')
      }
      if (ctx.signal.aborted) throw new Error('Stopped.')
      throw e
    } finally {
      finished = true
      if (timer) clearTimeout(timer)
      ctx.signal.removeEventListener('abort', onAbort)
      this.active = this.active.filter((a) => a !== entry)
      this.touch()
    }
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.busy > 0 || !this.client) return
    this.idleTimer = setTimeout(
      () => {
        this.o.log.info(`${this.o.id}: idle, stopping`)
        void this.stop()
      },
      this.o.idleMs ?? 15 * 60_000,
    )
    this.idleTimer.unref()
  }

  private async ensure(signal?: AbortSignal): Promise<Client> {
    if (this.client) return this.client
    if (this.disposed) throw new Error(`${this.name} was changed or removed. Try again.`)
    if (!this.starting) {
      // shared by every waiting caller, so one caller's abort must not cancel it
      this.starting = this.start().finally(() => {
        this.starting = null
        this.o.onStateChange?.()
      })
      this.o.onStateChange?.()
    }
    if (!signal) return this.starting
    if (signal.aborted) throw this.ended(signal)
    let onAbort: (() => void) | undefined
    return Promise.race([
      this.starting,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(this.ended(signal))
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ]).finally(() => signal.removeEventListener('abort', onAbort!))
  }

  private async start(): Promise<Client> {
    // backoff after crashes: 1s, 2s, 4s … max 30s since the last failure
    if (this.failures > 0) {
      const wait = Math.min(1000 * 2 ** (this.failures - 1), 30_000) - (Date.now() - this.lastFailureAt)
      if (wait > 0) await sleep(wait, this.disposing.signal)
    }
    if (this.disposed) throw new Error(`${this.name} was changed or removed. Try again.`)
    this.stopping = false
    let launch: McpLaunch
    try {
      launch = await this.o.launch()
    } catch (e) {
      this.noteFailure((e as Error).message)
      throw e
    }
    this.secrets = secretsOf(launch)
    const client = new Client({ name: 'igor', version: '0.1.0' }, { capabilities: { elicitation: {} } })
    client.setRequestHandler(ElicitRequestSchema, async (req) => this.elicit(req.params as ElicitParams))
    this.o.setup?.(client)
    const startTimeout = launch.transport === 'stdio' && launch.downloads ? DOWNLOAD_START_TIMEOUT : START_TIMEOUT
    const stdio = launch.transport === 'stdio' ? new GroupStdioTransport(launch, this.o.log, this.o.id, (line) => this.hide(line)) : null
    const transport: Transport =
      launch.transport === 'stdio'
        ? stdio!
        : new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers ?? {} }, authProvider: launch.authProvider, fetch: launch.fetch })
    client.onclose = () => {
      if (this.client !== client) return
      this.client = null
      if (!this.stopping) {
        this.noteFailure(`${this.name} stopped unexpectedly`)
        this.o.log.warn(`${this.o.id}: connection closed unexpectedly`)
      }
      this.o.onStateChange?.()
    }
    client.onerror = (e) => this.o.log.debug(`${this.o.id}: transport error`, this.hide(e.message))
    try {
      await client.connect(transport, { timeout: startTimeout })
      this.client = client
      await this.fetchTools(client)
      this.o.log.info(`${this.o.id}: connected (${this.tools?.length ?? 0} tools)`)
      this.lastError = null
      return client
    } catch (e) {
      this.client = null
      this.stopping = true
      await client.close().catch(() => {})
      const said = launch.transport === 'stdio' && e instanceof McpError && e.code === ErrorCode.ConnectionClosed && this.whyStopped(launch, stdio!.lastLines)
      const why = said ? new Error(said) : this.why(e, startTimeout)
      this.noteFailure(why.message)
      this.o.log.warn(`${this.o.id}: failed to start: ${this.hide((e as Error).message)}`)
      throw why
    }
  }

  private async fetchTools(client: Client): Promise<McpTool[]> {
    const all: McpTool[] = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: START_TIMEOUT })
      for (const t of page.tools) {
        all.push({
          name: t.name,
          description: t.description ?? '',
          inputSchema: { ...(t.inputSchema as JsonSchema), type: 'object' },
          annotations: t.annotations,
        })
      }
      cursor = page.nextCursor
      if (!cursor) break
    }
    this.tools = all
    this.o.onTools?.(all)
    return all
  }

  private async elicit(params: ElicitParams): Promise<ElicitResult> {
    const entry = callForElicitation(this.active, params)
    if (!entry || !this.o.onElicit) {
      this.o.log.warn(`${this.o.id}: ${this.active.length > 1 ? `elicitation can’t be matched to one of ${this.active.length} calls in flight` : 'elicitation outside a tool call'}, declined`)
      return { action: 'decline' }
    }
    const resume = entry.pause()
    try {
      return await this.o.onElicit(entry.ctx, params)
    } catch (e) {
      this.o.log.warn(`${this.o.id}: elicitation failed`, e)
      return { action: 'decline' }
    } finally {
      resume()
    }
  }

  /** a server that ended instead of answering: what it said on its way out */
  private whyStopped(launch: Extract<McpLaunch, { transport: 'stdio' }>, lines: string[]): string | null {
    const said = launch.explain?.(lines)
    if (said) return said
    // the line that says it, rather than the stack or the help after it
    const line = lines.find((l) => /\b(error|missing|required|invalid|cannot|can't|not found|failed)\b/i.test(l)) ?? lines.at(-1)
    return line ? `${this.name} stopped right away. It said: ${line.trim().slice(0, 200)}` : null
  }

  private hide = (text: string) => redact(text, this.secrets)

  /** somebody stopped waiting for it, or waited long enough */
  private ended(signal: AbortSignal): Error {
    return new Error(signal.reason?.name === 'TimeoutError' ? `${this.name} took too long.` : 'Stopped.')
  }

  private noteFailure(msg: string) {
    this.failures++
    this.lastFailureAt = Date.now()
    this.lastError = msg
  }

  private why(e: unknown, timeoutMs = 0): Error {
    if (e instanceof SignedOutError) return e // said by the start it waited for
    const signedOut = e instanceof UnauthorizedError || (e instanceof StreamableHTTPError && e.code === 401) || (e instanceof McpError && e.code === SIGNED_OUT)
    if (!signedOut) return new Error(this.humanize(e, timeoutMs))
    // one that was replaced has nothing to say about the sign-in there is now
    if (!this.disposed) this.o.onSignedOut?.()
    return new SignedOutError(`${this.name} needs a sign-in.`)
  }

  /** a call that didn't work, for the assistant */
  private failed(e: unknown, timeoutMs: number): ToolResult {
    const why = this.why(e, timeoutMs)
    return { content: [{ type: 'text', text: why instanceof SignedOutError ? `${why.message} Ask the owner to sign in again.` : why.message }], isError: true }
  }

  private humanize(e: unknown, timeoutMs: number): string {
    if (e instanceof McpError) {
      if (e.code === ErrorCode.RequestTimeout) return `${this.name} didn’t answer within ${Math.max(1, Math.round(timeoutMs / 1000))}s. Try again in a moment.`
      if (e.code === ErrorCode.ConnectionClosed) return `${this.name} stopped unexpectedly. Try again.`
    }
    const text = this.hide(e instanceof Error ? e.message : String(e)).replace(/^MCP error -?\d+: |^Streamable HTTP error: (Error POSTing to endpoint: )?/, '')
    const msg = e instanceof StreamableHTTPError ? refusal(text, e.code) : text
    if (!msg) {
      const { code } = e as StreamableHTTPError
      return code === 404 ? `${this.name} isn’t at that address.` : `${this.name} answered ${code}.`
    }
    if (msg.startsWith('Unexpected content type')) return `Something else answered instead of ${this.name}.`
    const elsewhere = /^Redirect to (\S+) not followed/.exec(msg)?.[1]
    if (elsewhere && URL.canParse(elsewhere)) return `${this.name} is at ${new URL(elsewhere).origin} now.`
    if (/ECONNREFUSED/.test(msg)) return `Couldn’t reach ${this.name}. Is the app running?`
    if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|fetch failed/i.test(msg)) return `Couldn’t reach ${this.name}.`
    if (/ENOENT/.test(msg)) return `${this.name} isn’t installed where igor expects it.`
    return msg.startsWith(this.name) || msg.length < 200 ? msg : `${this.name} failed: ${msg.slice(0, 300)}`
  }

  /**
   * Stop for good (the connector's settings changed or it was removed): a start that is still
   * waiting out its crash backoff gives up instead of launching, and nothing starts it again.
   */
  dispose(): Promise<void> {
    this.disposed = true
    this.disposing.abort()
    return this.stop()
  }

  async stop(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.starting) await this.starting.catch(() => {})
    const client = this.client
    if (!client) return
    this.stopping = true
    this.client = null
    await client.close().catch(() => {})
    this.o.onStateChange?.()
  }
}

/** stdio transport that runs the server in its own process group (kill(-pid)) with rate-limited stderr logging. */
class GroupStdioTransport implements Transport {
  private child: ChildProcess | null = null
  private buf = new ReadBuffer()
  private stderrLines = 0
  private stderrWindow = 0
  private suppressed = 0
  /** the end of what it printed to stderr */
  readonly lastLines: string[] = []
  onclose?: () => void
  onerror?: (e: Error) => void
  onmessage?: (m: JSONRPCMessage) => void

  constructor(
    private launch: Extract<McpLaunch, { transport: 'stdio' }>,
    private log: Logger,
    private id: string,
    private hide: (line: string) => string,
  ) {}

  async start() {
    await new Promise<void>((resolve, reject) => {
      const child = spawnGroup(this.launch.command, this.launch.args, { env: this.launch.env, cwd: this.launch.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
      this.child = child
      child.once('error', (e) => {
        reject(e)
        this.onerror?.(e)
      })
      child.once('spawn', () => resolve())
      child.once('exit', (code, sig) => {
        this.child = null
        if (code !== 0 && code !== null) this.log.warn(`${this.id}: server exited with code ${code}`)
        else if (sig && sig !== 'SIGTERM') this.log.warn(`${this.id}: server killed by ${sig}`)
        this.onclose?.()
      })
      child.stdout!.on('data', (chunk: Buffer) => {
        this.buf.append(chunk)
        for (;;) {
          let msg: JSONRPCMessage | null
          try {
            msg = this.buf.readMessage()
          } catch (e) {
            this.onerror?.(e as Error)
            continue
          }
          if (!msg) break
          this.onmessage?.(msg)
        }
      })
      child.stdout!.on('error', (e) => this.onerror?.(e))
      child.stdin!.on('error', (e) => this.onerror?.(e))
      let partial = ''
      child.stderr!.on('data', (chunk: Buffer) => {
        partial += chunk.toString('utf8')
        const lines = partial.split('\n')
        partial = lines.pop() ?? ''
        for (const l of lines) this.stderr(l)
      })
    })
  }

  private stderr(said: string) {
    if (!said.trim()) return
    const line = this.hide(said).slice(0, 500)
    this.lastLines.push(line)
    if (this.lastLines.length > 30) this.lastLines.shift()
    const now = Date.now()
    if (now - this.stderrWindow > 60_000) {
      if (this.suppressed) this.log.debug(`${this.id} stderr: (${this.suppressed} lines suppressed)`)
      this.stderrWindow = now
      this.stderrLines = 0
      this.suppressed = 0
    }
    if (++this.stderrLines > 20) {
      this.suppressed++
      return
    }
    this.log.debug(`${this.id} stderr: ${line}`)
  }

  async send(message: JSONRPCMessage) {
    const child = this.child
    if (!child?.stdin?.writable) throw new Error('not connected')
    await new Promise<void>((resolve, reject) => {
      child.stdin!.write(serializeMessage(message), (e) => (e ? reject(e) : resolve()))
    })
  }

  async close() {
    const child = this.child
    this.buf.clear()
    if (!child) return
    child.stdin?.end()
    await stopChild(child, 3000)
  }
}

/** the longest first: one may be a part of another. A key in a header often comes after a word, one in a file has lines. */
const secretsOf = (launch: McpLaunch): string[] =>
  (launch.transport === 'http' ? Object.values(launch.headers ?? {}).flatMap((v) => [v, ...v.split(' ')]) : (launch.secrets ?? []).flatMap((v) => [v, ...v.split('\n').map((l) => l.trim())])).sort(
    (a, b) => b.length - a.length,
  )

/** what a server says when it refuses, out of the JSON around it; a page for a browser and "404: Not Found" say nothing */
function refusal(text: string, code = 0): string {
  if (/^\s*</.test(text) || text.replace(/^\d+:? */, '').trim() === STATUS_CODES[code]) return ''
  try {
    const { error_description, error, message } = JSON.parse(text) ?? {}
    return [error_description, error?.message, message, error].find((s) => typeof s === 'string') ?? ''
  } catch {
    return text.trim()
  }
}

function sessionGone(e: unknown) {
  const code = (e as { code?: unknown })?.code
  const msg = e instanceof Error ? e.message : ''
  return code === 404 || /session not found|unknown session|invalid session/i.test(msg)
}

/** resolves after ms, or as soon as `signal` aborts */
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

type RawContent = { type: string; text?: string; data?: string; mimeType?: string; resource?: { uri?: string; text?: string; mimeType?: string }; uri?: string; name?: string }

/** MCP CallToolResult → igor ToolResult (text + images; everything else as short text). */
export function convertResult(res: { content?: RawContent[]; structuredContent?: unknown; isError?: boolean }): ToolResult {
  const out: ToolContent[] = []
  for (const c of res.content ?? []) {
    if (c.type === 'text') out.push({ type: 'text', text: clip(c.text ?? '') })
    else if (c.type === 'image' && c.data && c.mimeType) out.push({ type: 'image', data: c.data, mimeType: c.mimeType })
    else if (c.type === 'resource' && c.resource) out.push({ type: 'text', text: clip(c.resource.text ?? `[resource ${c.resource.uri ?? ''}]`) })
    else if (c.type === 'resource_link') out.push({ type: 'text', text: `[file ${c.name ?? ''} ${c.uri ?? ''}]` })
    else if (c.type === 'audio') out.push({ type: 'text', text: '[audio omitted]' })
  }
  if (out.length === 0 && res.structuredContent !== undefined) out.push({ type: 'text', text: clip(JSON.stringify(res.structuredContent)) })
  if (out.length === 0) out.push({ type: 'text', text: res.isError ? 'The tool failed without saying why.' : 'Done (no output).' })
  return { content: out, ...(res.isError ? { isError: true } : {}) }
}

function clip(t: string) {
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}\n… [cut: ${t.length - MAX_TEXT} more characters; narrow the request]` : t
}
