// Stand-ins for the services core doesn't own, for tests and src/server/dev-core.ts.
import { Hono } from 'hono'
import type { Agent } from '@shared/types'
import type {
  ApprovalsService,
  BrainsService,
  ComputerPanels,
  ComputerService,
  ConnectorsService,
  MatrixService,
  Outbound,
  SchedulerService,
  Services,
  ToolsService,
  TranscriptionService,
} from '../services'
import type { Brain } from '../brains/types'
import type { ToolDef } from '../tools/types'
import { text } from '../tools/types'
import { paths } from '../config'
import { createFiles } from '../computer/files'
import { createHistory } from '../computer/history'

export function stubTools(): ToolsService {
  const providers: { origin: string; fn: (a: Agent) => ToolDef[] | Promise<ToolDef[]> }[] = []
  return {
    addProvider(origin: string, fn: (a: Agent) => ToolDef[] | Promise<ToolDef[]>) {
      providers.push({ origin, fn })
    },
    async forAgent(agent: Agent) {
      const lists = await Promise.all(providers.map((p) => p.fn(agent)))
      return lists.flat()
    },
    async execute(tool: ToolDef, args: unknown, ctx: Parameters<ToolDef['run']>[1]) {
      try {
        return await tool.run(args, ctx)
      } catch (e) {
        return { content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true }
      }
    },
  }
}

/** The two igor tools the conversation rules depend on, minimal versions. */
export function stubIgorTools(s: Services): ToolDef[] {
  return [
    {
      name: 'send_to_user',
      origin: 'igor',
      description: 'Send the user a message (reaches their phone).',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      effect: 'read',
      async run(args: { text?: string }, ctx) {
        const t = String(args?.text ?? '').trim()
        if (!t) return text('Nothing to send.')
        s.conversation.deliver(ctx.mainThreadId, { role: 'assistant', parts: [{ type: 'text', text: t }], source: ctx.trigger, runId: ctx.runId, push: true })
        ctx.markSent()
        return text('Sent.')
      },
    },
    {
      name: 'get_time',
      origin: 'igor',
      description: 'The current time.',
      inputSchema: { type: 'object', properties: {} },
      effect: 'read',
      async run(_args, ctx) {
        ctx.activity('Checking the clock')
        return text(new Date().toISOString())
      },
    },
  ]
}

export function stubBrains(brains: Partial<Record<'claude' | 'chatgpt', Brain>>): BrainsService {
  return {
    get(id) {
      const b = brains[id] ?? brains.claude
      if (!b) throw new Error(`No ${id} brain configured`)
      return b
    },
    async status() {
      return Promise.all(Object.values(brains).map((b) => b!.status()))
    },
    async stop() {
      await Promise.allSettled(Object.values(brains).map((b) => b!.stop?.()))
    },
  }
}

export function stubApprovals(): ApprovalsService {
  return {
    async request() {
      return 'approved'
    },
    get() {
      return null
    },
    resolve() {
      return null
    },
    pending() {
      return []
    },
    over() {
      return []
    },
    latestPending() {
      return null
    },
    onRequested() {
      return () => {}
    },
  }
}

export function stubConnectors(): ConnectorsService {
  return {
    async list() {
      return []
    },
    async plugins() {
      return []
    },
    icon() {
      return null
    },
    async get() {
      return null
    },
    async detail() {
      return null
    },
    async setEnabled(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async check(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async connect(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async cancelConnect(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async answerConnect(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async actConnect(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async openApp(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async disconnect(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async update(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async takeUpdate(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async setToolPolicy(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    async create() {
      throw new Error('Connectors are not available here.')
    },
    async test() {
      return { ok: false, tools: [], error: 'Connectors are not available here.', signIn: false }
    },
    async remove(id) {
      throw new Error(`Unknown connector ${id}`)
    },
    revision() {
      return 0
    },
    async tools() {
      return []
    },
    words() {
      return null
    },
    watchable() {
      return []
    },
    watching() {},
    lookedAt() {
      return 0
    },
    watchingAgain() {},
    async readyIds() {
      return []
    },
    onEvent() {
      return () => {}
    },
    async start() {},
    async stop() {},
  }
}

export function stubComputer(): ComputerService {
  return {
    async status() {
      return { state: 'unavailable', detail: 'No computer in this build.', failed: false, viewUrl: null, noView: null, takeover: null }
    },
    async ensureRunning() {
      throw new Error('No computer in this build.')
    },
    async ensureUp() {
      throw new Error('No computer in this build.')
    },
    markSuspect() {},
    tools() {
      return []
    },
    takeover() {
      return null
    },
    async finishTakeover() {
      return null
    },
    addBusyCheck() {
      return () => {}
    },
    panels: stubPanels(),
    async rollback() {
      throw new Error('No computer in this build.')
    },
    async applyVmConfig() {
      throw new Error('No computer in this build.')
    },
    proxyRoutes() {
      const app = new Hono()
      app.all('/computer/*', async (c, next) => (new URL(c.req.url).pathname === '/computer' ? next() : c.text('The computer is not available in this build.', 503)))
      return app
    },
    handleUpgrade() {
      return false
    },
    async start() {},
    busy: () => null,
    async stop() {},
  }
}

/** Terminal, Health and the workspace are unavailable; Files works on igor's own folders, without history. */
export function stubPanels(): ComputerPanels {
  const none = async (): Promise<never> => {
    throw new Error('No computer in this build.')
  }
  return {
    health: none,
    updateNow: none,
    stopSession: none,
    stopProcess: none,
    clearCaches: none,
    bake: none,
    files: createFiles({
      workspace: {
        exec: async () => ({ code: 1, stdout: '', stderr: 'no such container', timedOut: false, aborted: false }),
        spawn: () => {
          throw new Error('No computer in this build.')
        },
        isUp: async () => false,
      },
    }),
    history: createHistory({ home: paths.home, git: null }),
    terminalUpgrade(_req, socket) {
      socket.destroy()
    },
  }
}

export function stubScheduler(): SchedulerService {
  return { tools: () => [], start() {}, stop() {} }
}

/** `room`: whether an attached agent's chat with the owner is open already */
export function stubMatrix(): MatrixService & { attached: [string, string][]; detached: string[]; sent: Outbound[]; room: boolean } {
  const sent: Outbound[] = []
  const unavailable = () => {
    throw new Error('Matrix is not available here.')
  }
  const attached: [string, string][] = []
  const detached: string[] = []
  type Stub = MatrixService & { attached: [string, string][]; detached: string[]; sent: Outbound[]; room: boolean }
  const stub: Stub = {
    attached,
    detached,
    sent,
    room: true,
    send: (o: Outbound) => void sent.push(o),
    async start() {},
    async stop() {},
    status(agentId: string) {
      const a = attached.find((x) => x[1] === agentId)
      return a ? { botUserId: '@bot:example.org', roomId: stub.room ? '!chat:example.org' : null, state: 'connected' as const, detail: null } : null
    },
    accounts() {
      return []
    },
    setup: { current: () => ({ step: null, added: null }), start: unavailable, answer: unavailable, act: unavailable, cancel: () => ({ step: null, added: null }), back: () => false },
    invite: unavailable,
    removeAccount: unavailable,
    async attach(channelId, agentId) {
      attached.push([channelId, agentId])
    },
    async detach(agentId: string) {
      detached.push(agentId)
    },
  }
  return stub
}

export function stubTranscription(): TranscriptionService {
  return {
    available: () => false,
    async setKey() {},
    async transcribe() {
      throw new Error('Transcription is not set up.')
    },
  }
}
