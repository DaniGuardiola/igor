// ChatGPT brain wiring, offline: the real TanStack chat() + Codex adapter + the "docker" sandbox
// provider + the loopback tool bridge + igor tool registry + sign-in and model relay, with this Mac standing
// in for the computer (fixtures/local-computer.ts) and for OpenAI (fixtures/fake-openai.ts), and a fake
// `codex` (fixtures/fake-codex.mjs) in place of the real one.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { descendants, dummyTools, makeCtx, prepareHome, stubServices, testAgent } from './smoke-harness'
import { fakeOpenai, says } from './fixtures/fake-openai'
import { localComputer } from './fixtures/local-computer'
import type { AguiEvent, BrainSession } from './types'

const { home } = await prepareHome()
const fake = path.join(import.meta.dirname, 'fixtures/fake-codex.mjs')
fs.chmodSync(fake, 0o755)
const workspace = path.join(home, 'workspace')
fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ codex: { defaultModel: 'gpt-6.1-sol' } }))
process.env.OPENAI_API_KEY = 'sk-should-not-leak'

const { openDb } = await import('../db')
const { createTools } = await import('../tools/registry')
const { createApprovals } = await import('../tools/approvals')
const { createChatgptBrain, codexConfig, sandboxOf } = await import('./chatgpt')

openDb()
const agent = testAgent()
const s = stubServices(agent, home, [])
s.approvals = createApprovals(s)
s.tools = createTools(s)
let history: { role: string; text: string; context?: string }[] = []
s.threads.messages = (() => ({
  messages: history.map((h, i) => ({
    id: `m${i}`,
    threadId: agent.mainThreadId,
    role: h.role,
    parts: h.text ? [{ type: 'text', text: h.text }] : [],
    context: h.context ?? null,
    source: 'web',
    runId: null,
    createdAt: '',
  })),
  hasMore: false,
})) as never

const computer = localComputer()
const ai = await fakeOpenai()
const brain = createChatgptBrain(s, {
  issuer: ai.url,
  api: ai.api,
  computer: { deps: computer.deps, workspace: (slug) => path.join(workspace, slug), codex: fake },
})
const signIn = async (who = { sub: 'u1', email: 'me@example.com' }) => void (await (await fetch(ai.approve((await brain.signIn.start()).here, who))).text())
const answer = (status: number, body: unknown) => (ai.respond = (_c, res) => void res.writeHead(status).end(typeof body === 'string' ? body : JSON.stringify(body)))
const sessionIds: string[] = []
let session: BrainSession

const open = (resumeSessionId: string | null) =>
  brain.open({
    threadId: agent.mainThreadId,
    agentId: agent.id,
    resumeSessionId,
    model: '',
    effort: 'medium',
    systemPrompt: 'IGOR TEST PROMPT\nsecond line',
    tools: dummyTools(),
    onSessionId: (id) => sessionIds.push(id),
  })
before(async () => {
  session = await open(null)
})
after(async () => {
  await session?.close()
  await brain.stop?.()
  ai.close()
})

async function run(text: string, runId: string, during?: (ev: AguiEvent) => void | Promise<void>) {
  const evs: AguiEvent[] = []
  for await (const ev of session.send({ text }, { runId, ctx: makeCtx(agent, runId, new AbortController().signal) })) {
    evs.push(ev)
    await during?.(ev)
  }
  return evs
}
const textOf = (evs: AguiEvent[]) =>
  evs
    .filter((e) => e.type === 'TEXT_MESSAGE_CONTENT')
    .map((e) => String(e.delta ?? ''))
    .join('')
const terminals = (evs: AguiEvent[]) => evs.filter((e) => e.type === 'RUN_FINISHED' || e.type === 'RUN_ERROR')

test('signed out until somebody signs in, for which no computer is needed; then it has their models', async () => {
  const s0 = await brain.status()
  assert.deepEqual([s0.state, s0.detail, s0.account], ['signed_out', null, null])
  const evs = await run('hi', 'r0')
  assert.match(String(evs.at(-1)!.message), /ChatGPT is signed out\./)

  const running = s.computer.status
  s.computer.status = async () => ({ state: 'stopped' }) as never
  await signIn()
  const st = await brain.status()
  assert.equal(st.state, 'waiting')
  assert.deepEqual(st.account, { kind: 'subscription', label: 'me@example.com', plan: null, endsAt: null })
  s.computer.status = running

  const models = async () => (await brain.status()).models.map((m) => m.id).join()
  for (let i = 0; i < 100 && (await models()) !== 'gpt-6.1-sol,gpt-7-luna'; i++) await new Promise((r) => setTimeout(r, 10))
  assert.equal(await models(), 'gpt-6.1-sol,gpt-7-luna')
  assert.equal((await brain.status()).state, 'ready')
  assert.equal((await brain.status()).defaultModel, 'gpt-6.1-sol')
  assert.deepEqual(
    (await brain.status()).models.map((m) => m.name),
    ['GPT-6.1 Sol', 'GPT-7 Luna'],
  )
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
  assert.ok(
    evs.some((e) => e.type === 'TOOL_CALL_START' && e.toolCallName === 'echo'),
    'echo tool call shown',
  )
  assert.ok(
    evs.some((e) => e.type === 'TOOL_CALL_RESULT' && String(e.content).includes('echo: hi')),
    'echo result shown',
  )
  const text = textOf(evs)
  assert.match(text, /Tool said: echo: hi/)
  const env = JSON.parse(text.slice(text.indexOf('{')))
  assert.equal(env.codexHome, '/config/.codex', "Codex's home is the computer's")
  assert.equal(env.openaiKey, null, 'no API keys reach the computer')
  assert.equal(env.originator, 'igor')
  assert.match(env.provider, /^\{name="ChatGPT plan",base_url="http:\/\/host\.lima\.internal:\d+\/v1",/)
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
  assert.equal(turn.secretEnv.IGOR_CHATGPT_KEY, env.relayKey)
  const seen = JSON.stringify([turn.argv, turn.env])
  assert.ok(!seen.includes(env.relayKey), 'nor the key to the model relay')
  assert.ok(!(seen + JSON.stringify(turn.secretEnv)).includes(ai.tokens.at(-1)!), 'the real token never gets there')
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
  assert.match(sessionIds[0], /^oaiapp_1\//)
  assert.equal(`oaiapp_1/${env.resume}`, sessionIds[0])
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
})

test('what it does after they wrote again doesn’t pass for what it did before, though Codex counts from the start again', async () => {
  let steered = false
  const evs = await run('nap, then echo', 'r-ids', async (ev) => {
    if (steered || ev.type !== 'RUN_STARTED') return
    steered = true
    await new Promise((r) => setTimeout(r, 300))
    await session.steer({ text: 'echo again' })
  })
  for (const [type, id] of [
    ['TEXT_MESSAGE_START', 'messageId'],
    ['TOOL_CALL_START', 'toolCallId'],
  ]) {
    const ids = evs.filter((e) => e.type === type).map((e) => e[id])
    assert.equal(ids.length, 2, type)
    assert.equal(new Set(ids).size, 2, ids.join(' '))
  }
})

test('for a call the computer is started before the first turn is there', async () => {
  let ups = 0
  const { ensureUp } = s.computer
  s.computer.ensureUp = async () => void ups++
  await session.warm!()
  s.computer.ensureUp = ensureUp
  assert.equal(ups, 1)
})

test('stopped while the computer starts: nobody read it', async () => {
  const { ensureUp } = s.computer
  s.computer.ensureUp = (o) => new Promise((_ok, no) => o?.signal?.addEventListener('abort', () => no(new Error('stopped')), { once: true }))
  try {
    const evs = await run('the blue one', 'r-unread', (ev) => void (ev.type === 'RUN_STARTED' && setTimeout(() => void session.interrupt(), 50)))
    assert.partialDeepStrictEqual(evs.at(-1), { type: 'RUN_FINISHED', interrupted: true, unread: true })
  } finally {
    s.computer.ensureUp = ensureUp
  }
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
  assert.equal(last.unread, undefined, 'Codex had it')
  assert.ok(computer.killed.includes('codex-smoke-threadsmoke'), 'stopped with igor-run --kill in the computer')
  await new Promise((r) => setTimeout(r, 300))
  assert.deepEqual(
    descendants(process.pid).filter((p) => /fake-codex/.test(p.command)),
    [],
  )
})

test('a thread Codex can’t go on with is replaced by one that knows the recent messages', async () => {
  history = [{ role: 'user', text: 'earlier question' }]
  history.push(
    { role: 'system', text: 'igor restarted' },
    { role: 'system', text: '', context: 'Helper finished: 3 flights' },
    { role: 'assistant', text: 'earlier answer' },
    { role: 'system', text: '', context: 'the report this turn is about' },
  )
  // lost with the computer, from another sign-in, and from before igor had its own
  for (const id of ['oaiapp_1/gone-1', 'oaiapp_other/0b5c', '0b5c']) {
    await session.close()
    session = await open(id)
    const evs = await run('env', `gone ${id}`)
    assert.deepEqual([evs.at(-1)!.type, terminals(evs).length], ['RUN_FINISHED', 1])
    const env = JSON.parse(textOf(evs))
    assert.equal(env.resume, null)
    assert.match(env.prompt, /earlier question[^]*Helper finished: 3 flights[^]*earlier answer/)
    assert.doesNotMatch(env.prompt, /igor restarted|the report this turn is about/)
  }
  history = []
})

test('a thread that got too long is replaced the same way', async () => {
  answer(200, says('ok'))
  await run('model', 'short')
  const before = sessionIds.length
  history = [
    { role: 'user', text: 'earlier question' },
    { role: 'assistant', text: 'earlier answer' },
  ]
  let calls = 0
  ai.respond = (_c, res) => void (calls++ ? res.writeHead(200).end(says('ok')) : res.writeHead(400).end(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'Too long.' } })))
  const evs = await run('model env', 'long')
  history = []
  assert.deepEqual([evs.at(-1)!.type, terminals(evs).length, calls], ['RUN_FINISHED', 1, 2])
  assert.equal(sessionIds.length, before + 1)
})

test('model calls go through the relay; a connection lost and found again isn’t the end of the turn', async () => {
  answer(200, says('from the model'))
  const evs = await run('blink, then the model', 'r6')
  assert.equal(evs.at(-1)!.type, 'RUN_FINISHED')
  assert.equal(textOf(evs), 'from the model')
  assert.equal(ai.calledWith('/v1/responses').at(-1)!.headers.authorization, `Bearer ${ai.tokens.at(-1)}`)
})

test('what OpenAI says no with becomes one clear sentence, and the status knows', async () => {
  const fails = async (status: number, body: unknown) => {
    answer(status, body)
    const last = (await run('model', `f${status}`)).at(-1)!
    assert.equal(last.type, 'RUN_ERROR')
    return [last.code, last.message, (await brain.status()).state]
  }
  assert.deepEqual(await fails(403, { error: { message: 'No.', code: 'subscription_sharing_user_not_eligible' } }), [
    'account',
    'This ChatGPT account can’t be used in other apps. Plus and Pro can.',
    'unavailable',
  ])
  answer(200, says('ok'))
  await run('model', 'f200')
  assert.equal((await brain.status()).state, 'ready')
  assert.equal((await fails(503, { detail: 'x' }))[0], 'overloaded')
  assert.match(String((await fails(400, { error: { message: 'tool_search is not supported' } }))[1]), /: tool_search is not supported$/)
  assert.deepEqual(
    (await fails(429, { error: { code: 'subscription_sharing_usage_limit_exceeded' } })).filter((_, i) => i !== 1),
    ['rate_limit', 'rate_limited'],
  )
  answer(200, says('ok'))
  await run('model', 'again')
  assert.equal((await brain.status()).state, 'ready', 'it works, so there is no limit')

  // refused for a moment: the conversation goes on where it was
  const id = sessionIds.at(-1)!
  assert.deepEqual(
    (await fails(401, {})).filter((_, i) => i !== 1),
    ['auth', 'signed_out'],
  )
  answer(200, says('ok'))
  assert.equal(`oaiapp_1/${JSON.parse(textOf(await run('model env', 'passed')).slice(2)).resume}`, id)
  assert.equal((await brain.status()).state, 'ready')

  // disconnected in ChatGPT's settings
  ai.disconnect()
  assert.deepEqual(await fails(200, ''), ['auth', 'ChatGPT is signed out.', 'signed_out'])
  assert.equal((await brain.status()).detail, 'ChatGPT signed igor out.')
  await signIn()
  assert.equal((await brain.status()).state, 'ready')
})

test('its instructions are never written where a link leads', async () => {
  const dir = path.join(home, 'agents', agent.slug, '.codex')
  const elsewhere = path.join(home, 'elsewhere')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(elsewhere)
  fs.symlinkSync(elsewhere, dir)
  const before = session
  session = await open(null)
  try {
    assert.match(String((await run('hi', 'r-link')).at(-1)!.message), /somewhere else/)
    assert.deepEqual(fs.readdirSync(elsewhere), [])
  } finally {
    await session.close()
    session = before
    fs.rmSync(dir)
  }
})

test('codex config: shell and unified exec on; apps, plugins, memories off; no AGENTS.md', () => {
  const c = codexConfig({ effort: 'high', instructionsFile: '/x/y.md', relay: { port: 5, search: false } })
  assert.equal(c['features.shell_tool'], 'true')
  assert.equal(c['features.unified_exec'], 'true')
  assert.equal(c['agents.enabled'], 'false')
  assert.equal(c.model_provider, '"igor_chatgpt"')
  assert.match(c['model_providers.igor_chatgpt'], /base_url="http:\/\/host\.lima\.internal:5\/v1".*requires_openai_auth=false.*supports_standalone_web_search=false/)
  for (const f of ['apps', 'plugins', 'memories', 'multi_agent', 'browser_use', 'computer_use']) assert.equal(c[`features.${f}`], 'false', f)
  assert.equal(c.project_doc_max_bytes, '0')
  assert.equal(c.model_reasoning_effort, '"high"')
  assert.equal(c.model_instructions_file, '"/x/y.md"')
  // on the phone it only looks: no shell of its own
  const call = codexConfig({ effort: 'low', instructionsFile: '/x/y.md', relay: { port: 5, search: true }, onlyLooks: true })
  assert.deepEqual([call['features.shell_tool'], call['features.unified_exec']], ['false', 'false'])
  // … nor its patches, and igor's own tools still work
  assert.deepEqual([sandboxOf(true), sandboxOf()], ['read-only', 'danger-full-access'])
  assert.deepEqual([call['mcp_servers.tanstack.default_tools_approval_mode'], c['mcp_servers.tanstack.default_tools_approval_mode']], ['"approve"', undefined])
})
