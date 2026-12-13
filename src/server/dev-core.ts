// Development entry for the core alone: real agents/threads/conversation/plugins/HTTP, a fake brain, and
// stubs for everything else (no computer, no Matrix).
//
//   bun src/server/dev-core.ts            # http://127.0.0.1:7421, data in ~/.igor-dev-core
//   bun plugins try                       # the same, and opens it
//   IGOR_HOME=/tmp/x PORT=7500 bun src/server/dev-core.ts
//
// Talk to it: "hello" (echo), "use get_time", "use send_to_user hi there", "use weather_now {"place":"Lisbon"}",
// "use delegate find flights" (starts a helper whose result comes back to the main thread).
import os from 'node:os'
import path from 'node:path'

process.env.IGOR_HOME ??= path.join(os.homedir(), '.igor-dev-core')
process.env.IGOR_DEV = '1'

const { ensureHome, updateSettings } = await import('./config')
const { openDb } = await import('./db')
const { logger } = await import('./log')
const { finishRestore } = await import('./backups/restore')
const port = Number(process.env.PORT ?? 7421)
ensureHome()
finishRestore()
// the links it writes lead to itself
updateSettings({ port })
openDb()

const { createThreads } = await import('./threads/threads')
const { createAgents } = await import('./agents/agents')
const { createConversation } = await import('./threads/conversation')
const { FakeBrain } = await import('./threads/fake-brain')
const { createTools } = await import('./tools/registry')
const { createApprovals } = await import('./tools/approvals')
const { createConnectors } = await import('./connectors/connectors')
const { createScheduler } = await import('./scheduler/scheduler')
const stubs = await import('./threads/stubs')
const { startHttp } = await import('./http/server')
const { text } = await import('./tools/types')
const { announce } = await import('../service/local')
const { signInLink } = await import('./http/sign-in-link')
const { browser } = await import('./open-browser')
const { ownerProfile, ownerTimezone, saveOwnerProfile } = await import('./owner')
const { createBackups } = await import('./backups/backups')
const { startPush } = await import('./push')
import type { Services } from './services'
import type { ToolDef } from './tools/types'

const log = logger('dev-core')

const s = {} as Services
const brain = new FakeBrain({ chunkDelayMs: 25, execute: (tool, args, ctx) => s.tools.execute(tool, args, ctx) })
const chatgpt = new FakeBrain({ id: 'chatgpt', chunkDelayMs: 25, execute: (tool, args, ctx) => s.tools.execute(tool, args, ctx) })
s.threads = createThreads(s)
s.agents = createAgents(s)
s.brains = stubs.stubBrains({ claude: brain, chatgpt })
s.approvals = createApprovals(s)
s.tools = createTools(s)
s.conversation = createConversation(s)
s.connectors = createConnectors(s)
s.computer = stubs.stubComputer()
s.scheduler = createScheduler(s)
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
s.tools.addProvider('scheduler', (agent) => s.scheduler.tools(agent))
s.tools.addProvider('connectors', (agent) => s.connectors.tools(agent.connectors))

s.conversation.onOutbound((o) => {
  const t = o.message.parts.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join(' ')
  log.info(`outbound ${o.kind} → agent ${o.agentId}: ${t}`)
})

const server = await startHttp(s, port)
log.info(`igor core (dev) on http://127.0.0.1:${port}  ·  home ${process.env.IGOR_HOME}`)
announce(port)
await s.connectors.start()
s.scheduler.start()
startPush(s)
// past the first run, which wants a computer
if (!ownerProfile()) saveOwnerProfile({ name: 'Sam', timezone: ownerTimezone() })
if (!s.agents.list().length) await s.agents.create({ name: 'Juniper', description: '', instructions: '', brain: 'claude' })
if (process.argv.includes('--open')) await browser.open(signInLink())
else log.info(`open it: IGOR_HOME=${process.env.IGOR_HOME} bun igor open`)

let stopping = false
async function stop(sig: string) {
  if (stopping) return
  stopping = true
  log.info(`stopping (${sig})`)
  const force = setTimeout(() => process.exit(1), 10_000)
  force.unref()
  s.scheduler.stop()
  await s.conversation.shutdown()
  await s.connectors.stop()
  server.closeAllConnections()
  server.close(() => process.exit(0))
}
process.on('SIGINT', () => void stop('SIGINT'))
process.on('SIGTERM', () => void stop('SIGTERM'))
