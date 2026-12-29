// A scriptable fake brain for tests and dev-core: streams realistic AG-UI events (text in chunks,
// thinking, tool calls run through a ToolsService-like executor), supports steer/interrupt/close.
import type { BrainId, BrainStatus } from '@shared/types'
import type { AguiEvent, Brain, BrainInput, BrainSession, BrainSignIn, OpenSessionOptions } from '../brains/types'
import type { ToolContext, ToolDef, ToolResult } from '../tools/types'

export type FakeStep =
  /** tells the owner: with send_to_user in the main chat, in words anywhere else */
  | { say: string }
  /** words: in the main chat that's a note */
  | { text: string }
  | { thinking: string }
  | { tool: string; args?: Record<string, unknown> }
  /** what the last tool said, word for word */
  | { result: true }
  | { wait: number; /** ignore interrupts while waiting (simulates a stuck brain) */ stubborn?: boolean }
  | { error: string; /** what kind it is (brains/errors.ts) */ code?: string }
  | { throw: string }

export interface FakeTurn {
  input: BrainInput
  /** 1-based count of turns in this session */
  turn: number
  opts: OpenSessionOptions
  ctx: ToolContext
}

export interface FakeBrainOptions {
  id?: BrainId
  /** what the brain does for a turn (default: echo, and call a tool when asked "use <tool>") */
  script?: (t: FakeTurn) => FakeStep[]
  /** how tool calls are executed (default: the ToolDef's own run) */
  execute?: (tool: ToolDef, args: unknown, ctx: ToolContext) => Promise<ToolResult>
  chunkDelayMs?: number
  openDelayMs?: number
  /** a turn waits this long before the brain is given anything (the computer starts); stopped then, it ends `unread` */
  readyDelayMs?: number
  /** make open() fail with this message */
  failOpen?: string
  /** steer() rejects (e.g. the brain can't take messages mid-turn) */
  rejectSteer?: boolean
  /**
   * how a failed tool call is reported, like the real brains do it: 'claude' (translateSdkStream:
   * top-level `state: 'output-error'`) or 'chatgpt' (TanStack chat: `{"error":…}` content and
   * `metadata.tanstack.state`). Default 'claude'.
   */
  errorShape?: 'claude' | 'chatgpt'
  /** answer steered messages after each step (default true); false = they wait, unanswered */
  answerSteers?: boolean
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** the last non-header line of the input, e.g. "hello" from "[web · Sat 6 Dec 10:42]\nhello" */
export function lastUserLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.*\]$/.test(l))
  return lines[lines.length - 1] ?? ''
}

const pretty = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

export const echoScript = (t: FakeTurn): FakeStep[] => {
  const line = lastUserLine(t.input.text)
  const m = /\buse ([a-z0-9_]+)(?: (.*))?$/i.exec(line)
  if (m) {
    const tool = t.opts.tools.find((x) => x.name === m[1])
    let args: Record<string, unknown> = {}
    if (m[2]?.startsWith('{')) args = JSON.parse(m[2])
    else if (m[2]) {
      const key = Object.keys(tool?.inputSchema.properties ?? {})[0] ?? 'text'
      args[key] = m[2]
    }
    return [{ thinking: `Using ${m[1]}.` }, { tool: m[1], args }, { result: true }]
  }
  return [{ say: `You said: ${line}` }]
}

export class FakeBrain implements Brain {
  id: BrainId
  stats = {
    opened: 0,
    closed: 0,
    interrupts: 0,
    steers: [] as string[],
    steerInputs: [] as BrainInput[],
    inputs: [] as BrainInput[],
    systemPrompts: [] as string[],
    resumeIds: [] as (string | null)[],
    models: [] as string[],
    /** sends in progress right now, and the most seen at once */
    active: 0,
    maxActive: 0,
  }
  private n = 0
  /** what status() reports (tests flip it to sign the brain out and back in) */
  state: BrainStatus['state'] = 'ready'
  /** options can change mid-test (e.g. failOpen) */
  constructor(public o: FakeBrainOptions = {}) {
    this.id = o.id ?? 'claude'
  }

  async status(): Promise<BrainStatus> {
    return {
      id: this.id,
      name: this.id === 'claude' ? 'Claude (fake)' : 'ChatGPT (fake)',
      state: this.state,
      detail: 'Fake brain for development',
      account: this.state === 'ready' ? { kind: 'key', label: 'nobody', plan: null, endsAt: null } : null,
      models: [{ id: 'fake-model', name: 'Fake model' }],
      defaultModel: 'fake-model',
    }
  }

  signIn: BrainSignIn = {
    start: async () => Promise.reject(new Error('Not here.')),
    current: () => null,
    submit: async () => Promise.reject(new Error('Not here.')),
    cancel: async () => {},
    signOut: async () => {},
  }

  async open(opts: OpenSessionOptions): Promise<BrainSession> {
    if (this.o.openDelayMs) await sleep(this.o.openDelayMs)
    if (this.o.failOpen) throw new Error(this.o.failOpen)
    this.stats.opened++
    this.stats.systemPrompts.push(opts.systemPrompt)
    this.stats.resumeIds.push(opts.resumeSessionId)
    this.stats.models.push(opts.model)
    const sessionId = opts.resumeSessionId ?? `fake-${++this.n}`
    return new FakeSession(this, this.o, opts, sessionId)
  }
}

class FakeSession implements BrainSession {
  private turn = 0
  private inbox: BrainInput[] = []
  private interrupted = false
  private wake: (() => void) | null = null
  private closed = false
  private sending = false

  constructor(
    private brain: FakeBrain,
    private o: FakeBrainOptions,
    private opts: OpenSessionOptions,
    private sessionId: string,
  ) {}

  async *send(input: BrainInput, run: { runId: string; ctx: ToolContext }): AsyncIterable<AguiEvent> {
    if (this.closed) throw new Error('session is closed')
    const stats = this.brain.stats
    this.turn++
    this.interrupted = false
    this.sending = true
    stats.active++
    stats.maxActive = Math.max(stats.maxActive, stats.active)
    const { runId, ctx } = run
    let ids = 0
    let said = ''
    const id = (p: string) => `${p}-${runId}-${++ids}`
    try {
      if (this.turn === 1) this.opts.onSessionId(this.sessionId)
      yield { type: 'RUN_STARTED', threadId: this.opts.threadId, runId }
      if (this.o.readyDelayMs) await this.pause(this.o.readyDelayMs, false)
      if (this.o.readyDelayMs && this.interrupted) {
        this.inbox = []
        yield { type: 'RUN_FINISHED', threadId: this.opts.threadId, runId, outcome: { type: 'interrupt' }, unread: true }
        return
      }
      stats.inputs.push(input)
      const steps = (this.o.script ?? echoScript)({ input, turn: this.turn, opts: this.opts, ctx })
      for (const step of steps) {
        if (this.interrupted) break
        if ('say' in step) yield* this.tell(step.say, ctx, id)
        else if ('text' in step) yield* this.streamText(id('msg'), step.text)
        else if ('result' in step) yield* this.tell(['```json', pretty(said), '```'].join('\n'), ctx, id, Infinity)
        else if ('thinking' in step) {
          const mid = id('think')
          yield { type: 'REASONING_START', messageId: mid }
          yield { type: 'REASONING_MESSAGE_START', messageId: mid, role: 'reasoning' }
          yield { type: 'REASONING_MESSAGE_CONTENT', messageId: mid, delta: step.thinking }
          yield { type: 'REASONING_MESSAGE_END', messageId: mid }
          yield { type: 'REASONING_END', messageId: mid }
        } else if ('tool' in step) {
          said = yield* this.call(step.tool, step.args ?? {}, ctx, id)
        } else if ('wait' in step) {
          await this.pause(step.wait, !!step.stubborn)
        } else if ('error' in step) {
          yield { type: 'RUN_ERROR', message: step.error, code: step.code }
          return
        } else if ('throw' in step) {
          throw new Error(step.throw)
        }
        // answer anything steered in while we worked
        while (this.o.answerSteers !== false && this.inbox.length && !this.interrupted) {
          const steered = this.inbox.shift()!
          yield* this.tell(`Also noted: ${lastUserLine(steered.text)}`, ctx, id)
        }
      }
      yield {
        type: 'RUN_FINISHED',
        threadId: this.opts.threadId,
        runId,
        ...(this.interrupted ? { outcome: { type: 'interrupt' } } : {}),
      }
    } finally {
      this.sending = false
      stats.active--
    }
  }

  private async *call(name: string, args: Record<string, unknown>, ctx: ToolContext, id: (p: string) => string): AsyncGenerator<AguiEvent, string> {
    const callId = id('call')
    yield { type: 'TOOL_CALL_START', toolCallId: callId, toolCallName: `mcp__igor__${name}` }
    yield { type: 'TOOL_CALL_ARGS', toolCallId: callId, delta: JSON.stringify(args) }
    yield { type: 'TOOL_CALL_END', toolCallId: callId }
    const tool = this.opts.tools.find((t) => t.name === name)
    let result: ToolResult
    if (!tool) result = { content: [{ type: 'text', text: `Unknown tool ${name}` }], isError: true }
    else {
      try {
        result = await (this.o.execute ?? ((t, a, c) => t.run(a, c)))(tool, args, ctx)
      } catch (e) {
        result = { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true }
      }
    }
    const text = result.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join('\n')
    const chatgptError = result.isError && this.o.errorShape === 'chatgpt'
    yield {
      type: 'TOOL_CALL_RESULT',
      messageId: id('result'),
      toolCallId: callId,
      content: chatgptError ? JSON.stringify({ error: text }) : text,
      role: 'tool',
      ...(result.isError ? (chatgptError ? { metadata: { tanstack: { state: 'output-error' } } } : { state: 'output-error' }) : {}),
    }
    return text
  }

  private async *tell(text: string, ctx: ToolContext, id: (p: string) => string, size?: number): AsyncGenerator<AguiEvent> {
    if (ctx.threadId === ctx.mainThreadId) yield* this.call('send_to_user', { text }, ctx, id)
    else yield* this.streamText(id('msg'), text, size)
  }

  private async *streamText(messageId: string, text: string, size = 12): AsyncGenerator<AguiEvent> {
    yield { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' }
    for (let i = 0; i < text.length; i += size) {
      if (this.o.chunkDelayMs) await sleep(this.o.chunkDelayMs)
      if (this.interrupted) break
      yield { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text.slice(i, i + size) }
    }
    yield { type: 'TEXT_MESSAGE_END', messageId }
  }

  private pause(ms: number, stubborn: boolean): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms)
      function done() {
        clearTimeout(t)
        resolve()
      }
      if (!stubborn) this.wake = done
    })
  }

  async steer(input: BrainInput) {
    if (this.o.rejectSteer || !this.sending) throw new Error('not taking messages right now')
    this.brain.stats.steers.push(lastUserLine(input.text))
    this.brain.stats.steerInputs.push(input)
    this.inbox.push(input)
  }

  async interrupt() {
    this.brain.stats.interrupts++
    this.interrupted = true
    this.wake?.()
    this.wake = null
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this.interrupted = true
    this.wake?.()
    this.brain.stats.closed++
  }
}
