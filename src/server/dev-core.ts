// Development entry for the core alone: real agents/threads/conversation/HTTP, a fake brain, and
// stubs for everything else (no connectors, no computer, no Matrix).
//
//   bun src/server/dev-core.ts            # http://127.0.0.1:7421, data in ~/.igor-dev-core
//   IGOR_HOME=/tmp/x PORT=7500 bun src/server/dev-core.ts
//
// Talk to it: "hello" (echo), "use get_time", "use send_to_user hi there",
// "use delegate find flights" (starts a helper whose result comes back to the main thread).
import os from 'node:os'
import path from 'node:path'

process.env.IGOR_HOME ??= path.join(os.homedir(), '.igor-dev-core')
process.env.IGOR_DEV = '1'

const { ensureHome } = await import('./config')
const { openDb } = await import('./db')
const { logger } = await import('./log')
const { finishRestore } = await import('./backups/restore')
ensureHome()
finishRestore()
openDb()

const { createThreads } = await import('./threads/threads')
const { createAgents } = await import('./agents/agents')
const { createConversation } = await import('./threads/conversation')
const { FakeBrain } = await import('./threads/fake-brain')
const stubs = await import('./threads/stubs')
const { startHttp } = await import('./http/server')
const { text } = await import('./tools/types')
const { announce } = await import('../service/local')
const { createBackups } = await import('./backups/backups')
import type { Services } from './services'
import type { ToolDef } from './tools/types'

const log = logger('dev-core')
const port = Number(process.env.PORT ?? 7421)

const s = {} as Services
const brain = new FakeBrain({ chunkDelayMs: 25, execute: (tool, args, ctx) => s.tools.execute(tool, args, ctx) })
const chatgpt = new FakeBrain({ id: 'chatgpt', chunkDelayMs: 25, execute: (tool, args, ctx) => s.tools.execute(tool, args, ctx) })
s.threads = createThreads(s)
s.agents = createAgents(s)
s.brains = stubs.stubBrains({ claude: brain, chatgpt })
s.approvals = stubs.stubApprovals()
s.tools = stubs.stubTools()
s.conversation = createConversation(s)
s.connectors = stubs.stubConnectors()
s.computer = stubs.stubComputer()
s.scheduler = stubs.stubScheduler()
s.matrix = stubs.stubMatrix()
s.transcription = stubs.stubTranscription()
s.backups = createBackups(s)
s.stop = () => void stop('asked to')

const delegate: ToolDef = {
  name: 'delegate',
  origin: 'igor',
  description: 'Start a background helper with a complete brief; its result comes back to you.',
  inputSchema: { type: 'object', properties: { brief: { type: 'string' } }, required: ['brief'] },
  effect: 'write',
  async run(args: { brief?: string }, ctx) {
    const brief = String(args?.brief ?? '').trim() || 'do something useful'
    await s.conversation.startTask(ctx.agentId, { title: brief.slice(0, 60), task: brief, from: { kind: 'helper', id: null }, parentThreadId: ctx.threadId })
    return text('Helper started.')
  },
}
s.tools.addProvider('igor', () => [...stubs.stubIgorTools(s), delegate])

s.conversation.onOutbound((o) => {
  const t = o.message.parts.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join(' ')
  log.info(`outbound ${o.kind} → agent ${o.agentId}: ${t}`)
})

const server = await startHttp(s, port)
log.info(`igor core (dev) on http://127.0.0.1:${port}  ·  home ${process.env.IGOR_HOME}`)
announce(port)
log.info(`open it: IGOR_HOME=${process.env.IGOR_HOME} bun igor open`)

let stopping = false
async function stop(sig: string) {
  if (stopping) return
  stopping = true
  log.info(`stopping (${sig})`)
  const force = setTimeout(() => process.exit(1), 10_000)
  force.unref()
  await s.conversation.shutdown()
  server.closeAllConnections()
  server.close(() => process.exit(0))
}
process.on('SIGINT', () => void stop('SIGINT'))
process.on('SIGTERM', () => void stop('SIGTERM'))
