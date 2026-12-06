// ChatGPT brain wiring, offline: the real TanStack chat() + Codex adapter + the "docker" sandbox
// provider + the loopback tool bridge + igor tool registry, with this Mac standing in for the computer
// (fixtures/local-computer.ts) and a fake `codex` (fixtures/fake-codex.mjs) in place of the real one.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { descendants, dummyTools, makeCtx, prepareHome, stubServices, testAgent } from './smoke-harness'
import { localComputer } from './fixtures/local-computer'
import type { AguiEvent, BrainSession } from './types'

const { home } = await prepareHome()
// auth.json stands for the one in the computer: the probe reports its mtime
const authFile = path.join(home, 'auth.json')
fs.writeFileSync(authFile, '{}')
const fake = path.join(import.meta.dirname, 'fixtures/fake-codex.mjs')
fs.chmodSync(fake, 0o755)
const workspace = path.join(home, 'workspace')
fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ codex: { defaultModel: 'gpt-6.1-sol' } }))
process.env.OPENAI_API_KEY = 'sk-should-not-leak'

const { openDb } = await import('../db')
const { createTools } = await import('../tools/registry')
const { createApprovals } = await import('../tools/approvals')
const { createChatgptBrain, codexConfig } = await import('./chatgpt')

openDb()
const agent = testAgent()
const s = stubServices(agent, home, [])
s.approvals = createApprovals(s)
s.tools = createTools(s)
let history: { role: string; text: string }[] = []
s.threads.messages = (() => ({
  messages: history.map((h, i) => ({ id: `m${i}`, threadId: agent.mainThreadId, role: h.role, parts: [{ type: 'text', text: h.text }], source: 'web', runId: null, createdAt: '' })),
  hasMore: false,
})) as never

const computer = localComputer()
const brain = createChatgptBrain(s, {
  check: async () => 'ok',
  probe: async () => ({ mtime: fs.statSync(authFile).mtimeMs, loggedIn: true, detail: null, models: null, down: null }),
  computer: { deps: computer.deps, workspace: (slug) => path.join(workspace, slug), codex: fake },
})
const sessionIds: string[] = []
let session: BrainSession

before(async () => {
  session = await brain.open({
    threadId: agent.mainThreadId,
    agentId: agent.id,
    resumeSessionId: null,
    model: '',
    effort: 'medium',
    systemPrompt: 'IGOR TEST PROMPT\nsecond line',
    tools: dummyTools(),
    mcpUrl: '',
    onSessionId: (id) => sessionIds.push(id),
  })
})
after(async () => {
  await session?.close()
})

async function run(text: string, runId: string, during?: (ev: AguiEvent) => void | Promise<void>) {
  const evs: AguiEvent[] = []
  for await (const ev of session.send({ text }, { runId, ctx: makeCtx(agent, runId, new AbortController().signal) })) {
    evs.push(ev)
    await during?.(ev)
  }
  return evs
}
const textOf = (evs: AguiEvent[]) => evs.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => String(e.delta ?? '')).join('')
const terminals = (evs: AguiEvent[]) => evs.filter((e) => e.type === 'RUN_FINISHED' || e.type === 'RUN_ERROR')

test('status is ready with a login file and lists models', async () => {
  const st = await brain.status()
  assert.equal(st.state, 'ready', st.detail ?? '')
  assert.equal(st.defaultModel, 'gpt-6.1-sol')
  assert.ok(st.models.length > 0)
})

test('first turn sends recent history, calls an igor tool through the bridge, reports the session', async () => {
  history = [
    { role: 'user', text: 'earlier question' },
    { role: 'assistant', text: 'earlier answer' },
    { role: 'user', text: 'the current message (already stored)' },
  ]
  const evs = await run('echo please, and env', 'r1')
  history = []
  assert.equal(evs[0].type, 'RUN_STARTED')
  assert.ok(evs.some((e) => e.type === 'TOOL_CALL_START' && e.toolCallName === 'echo'), 'echo tool call shown')
  assert.ok(evs.some((e) => e.type === 'TOOL_CALL_RESULT' && String(e.content).includes('echo: hi')), 'echo result shown')
  const text = textOf(evs)
  assert.match(text, /Tool said: echo: hi/)
  const env = JSON.parse(text.slice(text.indexOf('{')))
  assert.equal(env.codexHome, '/config/.codex', "Codex's home is the computer's")
  assert.equal(env.openaiKey, null, 'no API keys reach the computer')
  assert.equal(env.instructions, 'IGOR TEST PROMPT', 'system prompt goes in model_instructions_file')
  assert.equal(env.shell, 'true', 'codex works with its own shell in the computer')
  assert.equal(env.sandbox, 'danger-full-access', 'the computer is the boundary')
  assert.equal(fs.realpathSync(env.cwd), fs.realpathSync(path.join(workspace, 'smoke')), 'runs in the agent workspace (created on first use)')
  assert.equal(env.browserSession, 'smoke', "the agent's own browser session")
  assert.equal(env.bearerInArgv, false, 'the bridge bearer is not on the command line')
  assert.equal(env.bearerEnv, '"IGOR_BRIDGE_TOKEN"')
  assert.match(env.bridgeUrl, /^http:\/\/host\.lima\.internal:\d+\/mcp$/, 'the computer reaches the bridge through Colima')
  // how it was started: igor-run with the thread's session, the bearer passed by name only
  const turn = computer.spawned.find((x) => x.argv[1] === 'codex-smoke-threadsmoke')!
  assert.ok(turn, computer.spawned.map((x) => x.argv[1]).join(','))
  assert.equal(turn.argv[0], '/opt/igor/runtime/igor-run')
  assert.match(turn.secretEnv.IGOR_BRIDGE_TOKEN, /^[0-9a-f]{48}$/)
  assert.ok(!turn.argv.join(' ').includes(turn.secretEnv.IGOR_BRIDGE_TOKEN), 'token not in argv')
  assert.equal(turn.env.CODEX_HOME, '/config/.codex')
  assert.equal(turn.env.OPENAI_API_KEY, undefined)
  assert.match(env.prompt, /earlier question/)
  assert.doesNotMatch(env.prompt, /already stored/, 'trailing stored user message is not duplicated')
  assert.equal(terminals(evs).length, 1)
  assert.equal(evs.at(-1)!.type, 'RUN_FINISHED')
  assert.equal(sessionIds.length, 1)
  assert.ok(!evs.some((e) => e.type === 'ACTIVITY_SNAPSHOT' || (e.type === 'CUSTOM' && String(e.name).startsWith('sandbox.'))), 'no sandbox noise')
})

test('next turn resumes the codex thread and sends only the new message', async () => {
  const evs = await run('env again', 'r2')
  const text = textOf(evs)
  const env = JSON.parse(text.slice(text.indexOf('{')))
  assert.equal(env.resume, sessionIds[0])
  assert.equal(env.prompt.trim(), 'env again')
})

test('steer during a turn continues in the same run', async () => {
  let steered = false
  const evs = await run('nap first', 'r3', async (ev) => {
    if (!steered && ev.type === 'RUN_STARTED') {
      steered = true
      await new Promise((r) => setTimeout(r, 300))
      await session.steer({ text: 'and echo too' })
    }
  })
  assert.ok(steered)
  assert.equal(evs.filter((e) => e.type === 'RUN_STARTED').length, 1)
  assert.equal(terminals(evs).length, 1)
  assert.match(textOf(evs), /ok: nap first/)
  assert.match(textOf(evs), /Tool said: echo: hi/)
  await assert.rejects(session.steer({ text: 'late' }), /No turn in progress/)
})

test('interrupt kills codex quickly and ends cleanly', async () => {
  const t0 = Date.now()
  const evs = await run('sleep now', 'r4', (ev) => {
    if (ev.type === 'RUN_STARTED') setTimeout(() => void session.interrupt(), 800)
  })
  assert.ok(Date.now() - t0 < 15_000, `ended in ${Date.now() - t0} ms`)
  const last = evs.at(-1)!
  assert.equal(last.type, 'RUN_FINISHED')
  assert.equal(last.interrupted, true)
  assert.ok(computer.killed.includes('codex-smoke-threadsmoke'), 'stopped with igor-run --kill in the computer')
  await new Promise((r) => setTimeout(r, 300))
  assert.deepEqual(descendants(process.pid).filter((p) => /fake-codex/.test(p.command)), [])
})

test('a sign-in failure becomes one clear RUN_ERROR and status turns signed_out until a new login', async () => {
  const evs = await run('fail please', 'r5')
  const last = evs.at(-1)!
  assert.equal(last.type, 'RUN_ERROR')
  assert.equal(last.code, 'auth')
  assert.match(String(last.message), /ChatGPT is signed out\. Sign in again from igor.s Settings page \(or run `codex login --device-auth` in the computer.s terminal\)/)
  assert.equal((await brain.status()).state, 'signed_out')
  assert.equal((await brain.status()).state, 'signed_out', 'still signed out: auth.json did not change')
  const later = new Date(Date.now() + 5_000)
  fs.utimesSync(authFile, later, later)
  assert.equal((await brain.status()).state, 'ready')
})

test('a computer that is down is one clear error, not a sign-in problem', async () => {
  const down = createChatgptBrain(s, { check: async () => 'ok', probe: async () => ({ mtime: null, loggedIn: false, detail: null, models: null, down: 'Error response from daemon: container x is not running' }) })
  // nothing known yet: signed out, in plain words (no Docker text), and signing in starts the computer
  const st = await down.status()
  assert.equal(st.state, 'signed_out')
  assert.equal(st.detail, "igor's computer isn't up yet. Signing in starts it.")
  await down.stop?.()

})

test('a sign-in while the computer was down starts it and asks again: no new sign-in when Codex is signed in', async () => {
  let up = false
  let ensured = 0
  let spawned = 0
  const s2 = { ...s, computer: { ensureUp: async () => void (ensured++, (up = true)), addBusyCheck: () => () => {}, markSuspect: () => {} } } as unknown as typeof s
  const brain = createChatgptBrain(s2, {
    check: async () => 'ok',
    probe: async () => (up ? { mtime: 1, loggedIn: true, detail: null, models: null, down: null } : { mtime: null, loggedIn: false, detail: null, models: null, down: 'No such container: igor-computer' }),
    spawnLogin: () => {
      spawned++
      throw new Error('should not start')
    },
  })
  assert.equal((await brain.status()).state, 'signed_out')
  await assert.rejects(brain.login!.start(), /already signed in/)
  assert.equal(ensured, 1)
  assert.equal(spawned, 0)
  assert.equal((await brain.status()).state, 'ready')
  await brain.stop?.()
})

test('codex config: shell, unified exec and apply_patch on; apps, plugins, memories off; no AGENTS.md', () => {
  const c = codexConfig({ effort: 'high', instructionsFile: '/x/y.md' })
  assert.equal(c['features.shell_tool'], 'true')
  assert.equal(c['features.unified_exec'], 'true')
  assert.equal(c.include_apply_patch_tool, 'true')
  for (const f of ['apps', 'plugins', 'memories', 'multi_agent', 'browser_use', 'computer_use']) assert.equal(c[`features.${f}`], 'false', f)
  assert.equal(c.project_doc_max_bytes, '0')
  assert.equal(c.model_reasoning_effort, '"high"')
  assert.equal(c.model_instructions_file, '"/x/y.md"')
})
