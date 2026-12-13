// Shared scaffolding for the live smoke tests (not used by the server): a temp IGOR_HOME, stub
// services around the real tool registry + approvals.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:net'
import type { Agent } from '@shared/types'
import type { Services } from '../services'
import type { ToolContext, ToolDef } from '../tools/types'
import type { AguiEvent } from './types'

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      srv.close(() => resolve(port))
    })
  })
}

/**
 * Must run before any module reads config: sets IGOR_HOME to a temp dir with its own port.
 * The brains run in a computer container: IGOR_SMOKE_CONTAINER (smoke.ts requires it) on
 * IGOR_SMOKE_CONTEXT (default Colima's); Claude uses whoever is signed in there. IGOR_SMOKE_HOME uses that folder as
 * the home instead (one the container mounts at the same path, with secrets/chatgpt.json for a signed-in ChatGPT).
 */
export async function prepareHome(): Promise<{ home: string }> {
  const home = process.env.IGOR_SMOKE_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'igor-smoke-'))
  const port = await freePort()
  const computer = {
    ...(process.env.IGOR_SMOKE_CONTAINER ? { container: process.env.IGOR_SMOKE_CONTAINER } : {}),
    ...(process.env.IGOR_SMOKE_CONTEXT ? { dockerContext: process.env.IGOR_SMOKE_CONTEXT } : {}),
  }
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ port, computer }))
  for (const d of ['logs', 'agents', 'shared', 'files', 'secrets']) fs.mkdirSync(path.join(home, d), { recursive: true })
  process.env.IGOR_HOME = home
  return { home }
}

export const testAgent = (): Agent => ({
  id: 'agent-smoke',
  slug: 'smoke',
  name: 'Smoke',
  avatar: null,
  description: 'test agent',
  brain: 'claude',
  model: '',
  effort: 'low',
  approvals: 'smart',
  connectors: [],
  mainThreadId: 'thread-smoke',
  createdAt: new Date().toISOString(),
  previousSlugs: [],
})

export function dummyTools(): ToolDef[] {
  return [
    {
      name: 'echo',
      origin: 'test',
      effect: 'read',
      description: 'Echo the given text back.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      async run(args) {
        return { content: [{ type: 'text', text: `echo: ${args.text}` }] }
      },
    },
    {
      name: 'wait_seconds',
      origin: 'test',
      effect: 'read',
      description: 'Wait the given number of seconds, then return "waited".',
      ...({ timeoutMs: 11 * 60_000 } as object), // ToolDefExtras: allow the 6-minute smoke call
      inputSchema: { type: 'object', properties: { seconds: { type: 'number' } }, required: ['seconds'] },
      async run(args, ctx) {
        const ms = Math.min(Number(args.seconds) || 1, 600) * 1000
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ms)
          ctx.signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
        })
        console.log(`  [tool] wait_seconds ended: ${ctx.signal.aborted ? 'aborted' : 'waited'}`)
        return { content: [{ type: 'text', text: ctx.signal.aborted ? 'aborted' : 'waited' }] }
      },
    },
    {
      name: 'pay',
      origin: 'test',
      effect: 'money',
      description: 'Pay the given amount of dollars (test tool; needs approval).',
      inputSchema: { type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] },
      describe: (a) => `Pay $${a?.amount}`,
      async run(args) {
        return { content: [{ type: 'text', text: `paid ${args.amount}` }] }
      },
    },
  ]
}

export function stubServices(agent: Agent, home: string, events: { threadId: string; ev: AguiEvent }[]): Services {
  const s = {} as Services
  s.agents = {
    list: () => [agent],
    get: (id: string) => (id === agent.id ? agent : null),
    getBySlug: (slug: string) => (slug === agent.slug ? agent : null),
    dir: () => path.join(home, 'agents', agent.slug),
  } as unknown as Services['agents']
  let seq = 0
  s.threads = {
    appendEvent: (threadId: string, runId: string | null, ev: AguiEvent) => {
      events.push({ threadId, ev })
      return { seq: ++seq, runId, type: ev.type, data: ev }
    },
    search: () => [],
    get: () => null,
    messages: () => ({ messages: [], hasMore: false }),
  } as unknown as Services['threads']
  s.connectors = { words: () => null } as unknown as Services['connectors']
  // the container is expected to run already (no start, no image work)
  s.computer = {
    status: async () => ({ state: 'running' }),
    ensureUp: async () => {},
    addBusyCheck: () => () => {},
    markSuspect: () => {},
  } as unknown as Services['computer']
  s.conversation = {
    deliver: (threadId: string, m: { parts: unknown[] }) => {
      console.log(`  [deliver → ${threadId}]`, JSON.stringify(m.parts))
      return { id: 'msg-' + Date.now(), threadId, role: 'assistant', parts: m.parts, source: 'web', runId: null, createdAt: new Date().toISOString() }
    },
    onOutbound: () => () => {},
  } as unknown as Services['conversation']
  return s
}

export function makeCtx(agent: Agent, runId: string, signal: AbortSignal): ToolContext {
  return {
    agentId: agent.id,
    threadId: agent.mainThreadId,
    mainThreadId: agent.mainThreadId,
    runId,
    trigger: 'web',
    userInitiated: true,
    signal,
    markSent: () => {},
    activity: (t) => console.log(`  [activity] ${t}`),
  }
}

/** One compact line per AG-UI event; text deltas are joined. */
export function printer() {
  let line = ''
  const flush = () => {
    if (line) console.log(`  TEXT: ${line}`)
    line = ''
  }
  return {
    on(ev: AguiEvent) {
      if (ev.type === 'TEXT_MESSAGE_CONTENT') {
        line += String(ev.delta ?? '')
        return
      }
      if (ev.type === 'REASONING_MESSAGE_CONTENT' || ev.type === 'TOOL_CALL_ARGS') return
      flush()
      const extra =
        ev.type === 'TOOL_CALL_START'
          ? ` ${ev.toolCallName}`
          : ev.type === 'TOOL_CALL_END'
            ? ` ${ev.toolCallName} ${JSON.stringify(ev.input)}`
            : ev.type === 'TOOL_CALL_RESULT'
              ? ` ${String(ev.content).slice(0, 120)}`
              : ev.type === 'RUN_ERROR'
                ? ` ${ev.message} (${ev.code})`
                : ev.type === 'RUN_FINISHED'
                  ? ` ${ev.finishReason ?? ''}${ev.interrupted ? ' (interrupted)' : ''}`
                  : ev.type === 'CUSTOM'
                    ? ` ${ev.name}`
                    : ''
      console.log(`  ${ev.type}${extra}`)
    },
    flush,
  }
}

/** pids of all descendants of `pid` (macOS/Linux `ps`). */
export function descendants(pid: number): { pid: number; command: string }[] {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
  const rows = out
    .split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m![1]), ppid: Number(m![2]), command: m![3] }))
  const result: { pid: number; command: string }[] = []
  const walk = (p: number) => {
    for (const r of rows) {
      if (r.ppid !== p) continue
      result.push({ pid: r.pid, command: r.command })
      walk(r.pid)
    }
  }
  walk(pid)
  return result
}

export function rssMb(pid: number): number | null {
  try {
    const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim())
    return Math.round(kb / 1024)
  } catch {
    return null
  }
}

/** Processes still in a process group (the claude process group survives only if something leaked). */
export function groupMembers(pgid: number): number[] {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,pgid='], { encoding: 'utf8' })
  return out
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 2 && r[1] === pgid)
    .map((r) => r[0])
}
