// Test helpers: a throwaway igor home + real core services wired to stubs and a FakeBrain.
// Import this module FIRST in a test file (before anything that reads config).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-test-'))
process.env.IGOR_HOME = home

const { ensureHome } = await import('../config')
const { openDb } = await import('../db')
ensureHome()
openDb()

const { createThreads } = await import('./threads')
const { createAgents } = await import('../agents/agents')
const { createConversation } = await import('./conversation')
const { FakeBrain } = await import('./fake-brain')
const stubs = await import('./stubs')
const { createBackups } = await import('../backups/backups')
const { igorTools } = await import('../tools/igor-tools')

import type { Services } from '../services'
import type { Outbound } from '../services'
import type { ConversationOptions } from './conversation'
import type { FakeBrainOptions } from './fake-brain'

export const testHome = home

export function makeServices(o: { brain?: FakeBrainOptions; conversation?: ConversationOptions } = {}) {
  const s = {} as Services
  const brain = new FakeBrain(o.brain)
  const threads = createThreads(s)
  s.threads = threads
  s.agents = createAgents(s)
  s.brains = stubs.stubBrains({ claude: brain, chatgpt: brain })
  s.approvals = stubs.stubApprovals()
  s.tools = stubs.stubTools()
  const conversation = createConversation(s, { idleCloseMs: 60_000, interruptGraceMs: 300, ...o.conversation })
  s.conversation = conversation
  s.connectors = stubs.stubConnectors()
  s.computer = stubs.stubComputer()
  s.scheduler = stubs.stubScheduler()
  const matrix = stubs.stubMatrix()
  s.matrix = matrix
  s.transcription = stubs.stubTranscription()
  s.voice = stubs.stubVoice()
  s.backups = createBackups(s)
  s.stop = () => {}
  s.tools.addProvider('igor', (agent) => [...igorTools(s, agent), stubs.getTime])
  const outbound: Outbound[] = []
  s.conversation.onOutbound((x) => outbound.push(x))
  // as the Matrix service does: to the agent's account, and a reply only into a chat that exists
  s.conversation.onOutbound((x) => {
    const st = matrix.status(x.agentId)
    if (st && (x.kind === 'push' || st.roomId)) matrix.send(x)
  })
  return {
    s,
    brain,
    conversation,
    matrix,
    outbound,
    async dispose() {
      await conversation.shutdown()
      threads.dispose()
    },
  }
}

export async function waitFor(pred: () => boolean, ms = 3000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let agentN = 0
export async function newAgent(s: Services, name = `Tester ${++agentN}`) {
  return s.agents.create({ name, description: 'Test agent', instructions: '', brain: 'claude' })
}
