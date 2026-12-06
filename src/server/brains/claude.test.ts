// Claude in the computer, against a fake docker CLI (fixtures/fake-docker.sh): what is run, with which
// environment, how it is stopped, and the sign-in status. No container and no real Claude involved.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { Agent } from '@shared/types'
import { paths, writeSecret } from '../config'
import type { Services } from '../services'
import type { ToolContext } from '../tools/types'
import { createClaudeBrain } from './claude'
import type { AguiEvent } from './types'

const TOKEN = 'sk-ant-oat01-TESTTOKENTESTTOKENTESTTOKEN-0123456789_ab'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-fake-docker-'))
const LOG = path.join(dir, 'calls.log')
process.env.IGOR_DOCKER_BIN = path.join(import.meta.dirname, 'fixtures/fake-docker.sh')
process.env.FAKE_DOCKER_LOG = LOG
fs.mkdirSync(paths.secrets, { recursive: true })

const agent: Agent = {
  id: 'agent-1',
  slug: 'max',
  name: 'Max',
  avatar: null,
  description: '',
  brain: 'claude',
  model: '',
  effort: 'low',
  approvals: 'smart',
  connectors: [],
  mainThreadId: 'thread-main',
  createdAt: new Date().toISOString(),
  setup: false,
  setupReady: false,
  selfEditedAt: null,
  previousSlugs: [],
}

function services(opts: { ensureUp?: (o?: { signal?: AbortSignal; onStarting?: () => void }) => Promise<void> } = {}) {
  const busy: ((restart: boolean) => string | null)[] = []
  const s = {
    agents: { get: (id: string) => (id === agent.id ? agent : null), dir: () => path.join(paths.agents, agent.slug) },
    computer: {
      ensureUp: opts.ensureUp ?? (async () => {}),
      addBusyCheck: (fn: (restart: boolean) => string | null) => (busy.push(fn), () => {}),
      markSuspect: () => {},
    },
    tools: { execute: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
  } as unknown as Services
  return { s, busy }
}

const ctxOf = (signal: AbortSignal, activity: string[] = []): ToolContext => ({
  agentId: agent.id,
  threadId: 'thread-main',
  mainThreadId: 'thread-main',
  runId: 'run-1',
  trigger: 'web',
  userInitiated: true,
  signal,
  markSent: () => {},
  activity: (t) => void activity.push(t),
})

const openOpts = {
  threadId: 'thread-main',
  agentId: agent.id,
  resumeSessionId: null,
  model: 'claude-haiku-5-5',
  effort: 'low' as const,
  systemPrompt: 'test',
  tools: [],
  mcpUrl: '',
  onSessionId: () => {},
}

const calls = () => {
  const lines = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n') : []
  const out: { argv: string; tokenEnv: string }[] = []
  for (let i = 0; i + 1 < lines.length; i += 2) out.push({ argv: lines[i].slice(5), tokenEnv: lines[i + 1].replace(/^TOKEN_ENV=/, '') })
  return out
}

async function waitFor(cond: () => boolean, ms = 10_000) {
  const until = Date.now() + ms
  while (!cond()) {
    if (Date.now() > until) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('a turn starts Claude in the computer: token by name, workspace made once, stopped by igor-run on close', async () => {
  fs.rmSync(LOG, { force: true })
  writeSecret('claude-oauth-token', TOKEN)
  const ensured: number[] = []
  const { s, busy } = services({
    ensureUp: async (o) => {
      ensured.push(Date.now())
      o?.onStarting?.()
    },
  })
  const brain = createClaudeBrain(s)
  const session = await brain.open(openOpts)
  const activity: string[] = []
  const events: AguiEvent[] = []
  const done = (async () => {
    for await (const ev of session.send({ text: 'hi' }, { runId: 'run-1', ctx: ctxOf(new AbortController().signal, activity) })) events.push(ev)
  })()
  await waitFor(() => calls().some((c) => / claude-thread-main-[0-9a-f]{6} claude /.test(c.argv)))
  assert.equal(ensured.length, 1, 'the computer is checked before the process starts')
  assert.deepEqual(activity, ['Starting the computer…'])
  assert.equal(busy[0]?.(false), 'Claude is working in it', 'a live process holds off container updates')
  assert.equal(busy[0]?.(true), null, 'but not a restart of igor: it resumes')

  const all = calls()
  const mkdir = all.filter((c) => c.argv.endsWith(' mkdir -p -- /config/workspace/max'))
  assert.equal(mkdir.length, 1)
  const spawn = all.find((c) => /\/igor-run claude-/.test(c.argv))!
  assert.ok(!all.some((c) => c.argv.includes(TOKEN)), 'the token is in no argv')
  assert.match(spawn.argv, / -e CLAUDE_CODE_OAUTH_TOKEN /)
  assert.equal(spawn.tokenEnv, TOKEN, 'the docker CLI got the token in its environment')
  assert.match(spawn.argv, /^--context \S+ exec -i -u abc -w \/config\/workspace\/max /)
  for (const kv of ['HOME=/config', 'CLAUDE_CONFIG_DIR=/config/.claude', 'DISPLAY=:1', 'AGENT_BROWSER_SESSION=max', 'CLAUDE_CODE_NO_MODEL_FALLBACK=1']) assert.ok(spawn.argv.includes(` -e ${kv} `), kv)
  assert.ok(!/ -e (PATH|TMPDIR|SHELL)=/.test(spawn.argv), 'nothing of the Mac')
  assert.match(spawn.argv, / --permission-mode=dontAsk /)
  assert.match(spawn.argv, / --tools=Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,TodoWrite /)
  assert.match(spawn.argv, / --add-dir=\S+\/agents\/max /)
  const name = spawn.argv.match(/ (claude-thread-main-[0-9a-f]{6}) claude /)![1]
  assert.equal((session as unknown as { processName: string }).processName, name)
  // Claude Code reports nothing here (the fake is `cat`), so the turn waits until it is closed
  await session.close()
  await done
  assert.equal(events[0]?.type, 'RUN_STARTED')
  assert.equal(events[events.length - 1]?.type, 'RUN_ERROR')
  await waitFor(() => calls().some((c) => c.argv.endsWith(`/igor-run --kill ${name}`)))
  assert.equal(busy[0]?.(false), null)
  // the token went to no other call
  assert.ok(calls().every((c) => c.argv === spawn.argv || c.tokenEnv === '' || / auth status /.test(c.argv)))

  // a second session of the same agent: the workspace is known, the process name is new
  const again = await brain.open(openOpts)
  const d2 = (async () => {
    for await (const _ of again.send({ text: 'hi' }, { runId: 'run-2', ctx: ctxOf(new AbortController().signal) })) void _
  })()
  await waitFor(() => calls().filter((c) => /\/igor-run claude-/.test(c.argv)).length === 2)
  assert.equal(calls().filter((c) => / mkdir /.test(c.argv)).length, 1)
  assert.notEqual((again as unknown as { processName: string }).processName, name)
  await again.close()
  await d2
})

test("when the computer can't run, the turn stops with one clear message and nothing starts", async () => {
  fs.rmSync(LOG, { force: true })
  const { s } = services({
    ensureUp: async () => {
      throw new Error('Colima "igor" did not start: disk full')
    },
  })
  const session = await createClaudeBrain(s).open(openOpts)
  const events: AguiEvent[] = []
  for await (const ev of session.send({ text: 'hi' }, { runId: 'r', ctx: ctxOf(new AbortController().signal) })) events.push(ev)
  const end = events[events.length - 1]
  assert.equal(end.type, 'RUN_ERROR')
  assert.equal(end.code, 'computer')
  assert.match(String(end.message), /igor's computer, which isn't answering right now: Colima "igor" did not start: disk full\. See the Computer page\./)
  assert.ok(!calls().some((c) => /\/igor-run /.test(c.argv)))
  await session.close()
})

test('stopping while the computer starts ends the turn as interrupted; a steer waits for the turn', async () => {
  const ac = new AbortController()
  let release!: () => void
  const { s } = services({
    ensureUp: (o) =>
      new Promise<void>((resolve, reject) => {
        release = resolve
        o?.signal?.addEventListener('abort', () => reject(new Error('stopped.')), { once: true })
      }),
  })
  const session = await createClaudeBrain(s).open(openOpts)
  const events: AguiEvent[] = []
  const done = (async () => {
    for await (const ev of session.send({ text: 'hi' }, { runId: 'r', ctx: ctxOf(ac.signal) })) events.push(ev)
  })()
  await new Promise((r) => setTimeout(r, 50))
  await session.steer({ text: 'and this', fromUser: true }) // accepted while preparing
  ac.abort()
  await done
  assert.equal(events[events.length - 1].type, 'RUN_FINISHED')
  assert.equal(events[events.length - 1].interrupted, true)
  void release
  await session.close()
})

test('status: signed out without a token, ready with one, signed out again after Sign out', async () => {
  fs.rmSync(path.join(paths.secrets, 'claude-oauth-token'), { force: true })
  const { s } = services()
  const brain = createClaudeBrain(s)
  const out = await brain.status()
  assert.equal(out.state, 'signed_out')

  writeSecret('claude-oauth-token', TOKEN)
  const brain2 = createClaudeBrain(s)
  assert.equal((await brain2.status()).state, 'ready')
  const statusCall = calls()
    .filter((c) => / auth status --json/.test(c.argv))
    .pop()!
  assert.ok(!statusCall.argv.includes(TOKEN))
  assert.equal(statusCall.tokenEnv, TOKEN)

  await brain2.codeLogin!.signOut()
  assert.equal(fs.existsSync(path.join(paths.secrets, 'claude-oauth-token')), false)
  assert.equal((await brain2.status()).state, 'signed_out')
})
