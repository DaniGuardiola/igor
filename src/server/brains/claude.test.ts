// Claude in the computer, against a fake docker CLI (fixtures/fake-docker.sh): what is run, with which
// environment, how it is stopped, and signing in and out. No container and no real Claude involved.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import type { Agent } from '@shared/types'
import { paths, writeSecret } from '../config'
import { kvDelete, openDb } from '../db'
import type { Services } from '../services'
import type { ToolContext } from '../tools/types'
import { bus } from '../bus'
import { addSilence, createClaudeBrain } from './claude'
import type { Harness } from './harness'
import type { AguiEvent } from './types'

const KEY = 'sk-ant-api03-TESTKEYTESTKEYTESTKEY-0123456789_ab'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-fake-docker-'))
const LOG = path.join(dir, 'calls.log')
process.env.IGOR_DOCKER_BIN = path.join(import.meta.dirname, 'fixtures/fake-docker.sh')
process.env.FAKE_DOCKER_LOG = LOG
process.env.FAKE_CLAUDE = dir
process.env.FAKE_JS = process.execPath
fs.mkdirSync(paths.secrets, { recursive: true })
openDb()

/** Claude's API, as far as a key is tried there */
const api = http.createServer((req, res) => {
  const key = req.headers['x-api-key']
  res.writeHead(req.url !== '/v1/models?limit=1' ? 404 : key === KEY ? 200 : key === 'sk-busy' ? 529 : 401).end('{}')
})
await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
const API = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
after(() => api.close())

const at = (name: string) => path.join(dir, name)
const signedInAs = (email: string | null) => {
  if (email) fs.writeFileSync(at('account'), JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email, subscriptionType: 'pro', loginExpiresAt: '2030-01-01T00:00:00.000Z' }))
  else fs.rmSync(at('account'), { force: true })
}
const computer = (up: boolean) => (up ? fs.rmSync(at('down'), { force: true }) : fs.writeFileSync(at('down'), ''))
const savedKey = path.join(paths.secrets, 'claude-api-key')

beforeEach(() => {
  for (const f of [LOG, savedKey, at('refuses')]) fs.rmSync(f, { force: true })
  for (const k of ['claude.plan', 'claude.leave']) kvDelete(k)
  signedInAs(null)
  computer(true)
  process.env.FAKE_PORT = '0'
})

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
  onSessionId: () => {},
}

const calls = () => {
  const lines = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n') : []
  const out: { argv: string; keyEnv: string }[] = []
  for (let i = 0; i + 1 < lines.length; i += 2) out.push({ argv: lines[i].slice(5), keyEnv: lines[i + 1].replace(/^KEY_ENV=/, '') })
  return out
}

async function waitFor(cond: () => boolean, ms = 10_000) {
  const until = Date.now() + ms
  while (!cond()) {
    if (Date.now() > until) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('a turn starts Claude in the computer: a key by name, workspace made once, stopped by igor-run on close', async () => {
  writeSecret('claude-api-key', KEY)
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
  assert.ok(!all.some((c) => c.argv.includes(KEY)), 'the key is in no argv')
  assert.match(spawn.argv, / -e ANTHROPIC_API_KEY /)
  assert.equal(spawn.keyEnv, KEY, 'the docker CLI got the key in its environment')
  assert.match(spawn.argv, /^--context \S+ exec -i -u abc -w \/config\/workspace\/max /)
  for (const kv of ['HOME=/config', 'CLAUDE_CONFIG_DIR=/config/.claude', 'DISPLAY=:1', 'AGENT_BROWSER_SESSION=max', 'CLAUDE_CODE_NO_MODEL_FALLBACK=1', 'DISABLE_UPDATES=1'])
    assert.ok(spawn.argv.includes(` -e ${kv} `), kv)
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
  // the key went to no other call
  assert.ok(calls().every((c) => c.argv === spawn.argv || c.keyEnv === '' || / auth status /.test(c.argv)))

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

test('Claude Code as igor chose it: asked through igor-harness, its version in the status, a switch told', async () => {
  signedInAs('sam@example.com')
  let switched: (() => void) | null = null
  const software = { name: 'Claude Code', version: '2.1.357', update: null, phase: 'idle', progress: null, error: null, previous: '2.1.337', checkedAt: null } as const
  const harness = { software: () => software, onSwitch: (cli: string, fn: () => void) => cli === 'claude' && (switched = fn) } as unknown as Harness
  const brain = createClaudeBrain(services().s, { harness })
  const st = await brain.status()
  assert.deepEqual([st.state, st.software], ['ready', software])
  const auth = calls().find((c) => c.argv.endsWith(' claude auth status --json'))
  assert.ok(auth?.argv.includes(' sh -c h=/opt/igor/runtime/igor-harness; [ -x "$h" ] && exec "$h" exec claude "$@"; exec /usr/local/bin/claude "$@" claude auth'), auth?.argv)
  const told: string[] = []
  const off = bus.on((e) => void told.push(e.type))
  switched!()
  off()
  assert.deepEqual(told, ['brains.changed'])
})

test("when the computer can't run, the turn stops with one clear message and nothing starts", async () => {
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
  assert.match(String(end.message), /The computer isn’t answering: Colima "igor" did not start: disk full\./)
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

/** a free port for the page to come back to */
async function freePort() {
  const server = http.createServer()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  await new Promise((r) => server.close(r))
  return port
}

test('status: whose account it is, also while the computer is down', async () => {
  writeSecret('claude-oauth-token', 'from an earlier build')
  const { s } = services()
  let brain = createClaudeBrain(s)
  assert.ok(!fs.existsSync(path.join(paths.secrets, 'claude-oauth-token')))
  assert.deepEqual([(await brain.status()).state, (await brain.status()).account], ['signed_out', null])

  signedInAs('sam@example.com')
  brain = createClaudeBrain(s)
  const account = { kind: 'subscription', label: 'sam@example.com', plan: 'Pro', endsAt: '2030-01-01T00:00:00.000Z' }
  let st = await brain.status()
  assert.deepEqual([st.state, st.account], ['ready', account])

  computer(false)
  brain = createClaudeBrain(s)
  st = await brain.status()
  assert.deepEqual([st.state, st.account], ['waiting', account])

  // it ended by itself (or was signed out on Claude's page)
  computer(true)
  signedInAs(null)
  st = await brain.status()
  assert.deepEqual([st.state, st.account, st.detail], ['signed_out', null, 'Your Claude sign-in ended.'])
  computer(false)
  st = await createClaudeBrain(s).status()
  assert.deepEqual([st.state, st.account], ['waiting', null])
})

test('signing in while signed in: the old account stays until the new one worked', async () => {
  signedInAs('old@example.com')
  const port = await freePort()
  process.env.FAKE_PORT = String(port)
  const brain = createClaudeBrain(services().s)
  assert.equal((await brain.status()).account?.label, 'old@example.com')
  await brain.signIn.start()
  await brain.signIn.cancel()
  assert.equal(brain.signIn.current(), null)
  assert.equal((await brain.status()).account?.label, 'old@example.com')

  await brain.signIn.start()
  const r = await fetch(`http://localhost:${port}/callback?code=good&state=st4te`, { redirect: 'manual' })
  assert.equal(r.status, 302)
  await waitFor(() => !brain.signIn.current())
  const st = await brain.status()
  assert.deepEqual(st.account, { kind: 'subscription', label: 'new@example.com', plan: 'Max', endsAt: '2030-01-05T00:00:00.000Z' })
  assert.ok(!calls().some((c) => /good|st4te/.test(c.argv)), 'what came back is in no command line')
})

test('an API key: tried, kept 0600, instead of the plan; and a plan instead of the key', async () => {
  signedInAs('sam@example.com')
  const brain = createClaudeBrain(services().s, { api: API })
  await assert.rejects(brain.signIn.useKey!('sk-wrong'), /doesn’t work/)
  await assert.rejects(brain.signIn.useKey!('sk-busy'), /right now/)
  await assert.rejects(createClaudeBrain(services().s, { api: 'http://127.0.0.1:1' }).signIn.useKey!(KEY), /internet/)
  assert.equal((await brain.status()).account?.label, 'sam@example.com')

  // the computer doesn't have to be up for it
  computer(false)
  await brain.signIn.useKey!(` ${KEY} `)
  assert.equal(fs.statSync(savedKey).mode & 0o777, 0o600)
  const account = { kind: 'key', label: 'API key ···9_ab', plan: null, endsAt: null }
  let st = await brain.status()
  assert.deepEqual([st.state, st.account], ['waiting', account])
  assert.ok(fs.existsSync(at('account')))
  computer(true)
  st = await brain.status()
  assert.deepEqual([st.state, st.account], ['ready', account])
  assert.ok(!fs.existsSync(at('account')), 'the plan is signed out as soon as the computer is there')

  process.env.FAKE_PORT = String(await freePort())
  await brain.signIn.start()
  await brain.signIn.submit('good#st4te')
  assert.ok(!fs.existsSync(savedKey))
  assert.equal((await brain.status()).account?.label, 'new@example.com')
})

test('signing out while the computer is down: nobody is signed in, and Claude Code is told before anything runs there', async () => {
  signedInAs('sam@example.com')
  const { s } = services()
  let brain = createClaudeBrain(s)
  assert.equal((await brain.status()).state, 'ready')
  computer(false)
  await brain.signIn.signOut()
  assert.equal((await brain.status()).account, null)
  assert.ok(fs.existsSync(at('account')))

  // also after igor started again
  computer(true)
  brain = createClaudeBrain(s)
  fs.rmSync(LOG, { force: true })
  const session = await brain.open(openOpts)
  const done = (async () => {
    for await (const _ of session.send({ text: 'hi' }, { runId: 'r', ctx: ctxOf(new AbortController().signal) })) void _
  })()
  await waitFor(() => calls().some((c) => /\/igor-run claude-thread/.test(c.argv)))
  const order = calls().map((c) => (/ auth logout /.test(c.argv) ? 'out' : /\/igor-run claude-thread/.test(c.argv) ? 'turn' : ''))
  assert.ok(order.indexOf('out') >= 0 && order.indexOf('out') < order.indexOf('turn'))
  await session.close()
  await done
  assert.equal((await brain.status()).state, 'signed_out')
})

test('a turn fails for its sign-in: only called signed out when it is, or when it happens again', async () => {
  signedInAs('sam@example.com')
  fs.writeFileSync(at('refuses'), '')
  process.env.FAKE_PORT = String(await freePort())
  const brain = createClaudeBrain(services().s)
  const session = await brain.open(openOpts)
  const name = () => (session as unknown as { processName: string }).processName
  let n = 0
  const turn = async () => {
    let last: AguiEvent | null = null
    for await (const ev of session.send({ text: 'hi' }, { runId: `r${++n}`, ctx: ctxOf(new AbortController().signal) })) last = ev
    return last!
  }
  // Claude Code still says signed in: it couldn't renew it just now
  assert.equal((await turn()).code, 'overloaded')
  assert.equal((await brain.status()).state, 'ready')
  const first = name()
  assert.equal((await turn()).code, 'auth')
  assert.equal(name(), first)
  let st = await brain.status()
  assert.deepEqual([st.state, st.account, st.detail], ['signed_out', null, 'Your Claude sign-in stopped working.'])

  // a new sign-in: another process, and it counts as good again
  await brain.signIn.start()
  await brain.signIn.submit('good#st4te')
  assert.equal((await brain.status()).state, 'ready')
  signedInAs(null)
  const end = await turn()
  assert.notEqual(name(), first)
  assert.deepEqual([end.code, end.message], ['auth', 'Claude is signed out.'])
  st = await brain.status()
  assert.deepEqual([st.state, st.detail], ['signed_out', 'Your Claude sign-in ended.'])
  await session.close()
})

test('a conversation that got too long goes on in a new one that knows its end', async () => {
  signedInAs('sam@example.com')
  fs.writeFileSync(at('refuses'), 'full')
  process.env.FAKE_PORT = String(await freePort())
  const { s } = services()
  const said = (role: string, text: string) => ({ role, context: null, parts: [{ type: 'text', text }] })
  s.threads = { messages: () => ({ messages: [said('user', 'The dentist?'), said('assistant', `Tuesday at 10. ${'x'.repeat(9000)}`), said('user', 'hi')] }) } as never
  const session = await createClaudeBrain(s).open({ ...openOpts, resumeSessionId: '22222222-2222-4222-8222-222222222222' })
  const events: AguiEvent[] = []
  for await (const ev of session.send({ text: 'hi' }, { runId: 'r1', ctx: ctxOf(new AbortController().signal) })) events.push(ev)
  assert.equal(events.at(-1)!.type, 'RUN_FINISHED')
  const told = events.map((e) => (e.type === 'TEXT_MESSAGE_CONTENT' ? String(e.delta) : '')).join('')
  assert.match(told, /Them: The dentist\?\n\nYou: Tuesday at 10\. x+…\n.*\nhi$/)
  assert.ok(told.length < 5000)
  await session.close()
})

test('a message right after another account came in: what stops is the old process, not the one that answers it', async () => {
  signedInAs('sam@example.com')
  fs.writeFileSync(at('refuses'), '')
  const { s, busy } = services()
  const brain = createClaudeBrain(s, { api: API })
  const session = await brain.open(openOpts)
  const name = () => (session as unknown as { processName: string }).processName
  const turn = async () => {
    for await (const _ of session.send({ text: 'hi' }, { runId: 'r', ctx: ctxOf(new AbortController().signal) })) void _
  }
  await turn()
  const old = name()
  fs.rmSync(at('refuses'))
  await brain.signIn.useKey!(KEY)
  const second = turn()
  await waitFor(() => name() !== old && calls().some((c) => c.argv.endsWith(`/igor-run --kill ${old}`)))
  await new Promise((r) => setTimeout(r, 500))
  assert.ok(!calls().some((c) => c.argv.endsWith(`/igor-run --kill ${name()}`)))
  assert.equal(busy[0]?.(false), 'Claude is working in it')

  // …and a limit of the account they left isn't the new one's
  const seen = session as unknown as { generation: number; dispatch(m: unknown): void }
  const limit = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 } }
  const now = seen.generation
  seen.generation = now - 1
  seen.dispatch(limit)
  assert.equal((await brain.status()).state, 'ready')
  seen.generation = now
  seen.dispatch(limit)
  assert.equal((await brain.status()).state, 'rate_limited')
  await session.close()
  await second
})

test('time asleep does not count as Claude being silent', () => {
  // a turn running when the lid closes, with the computer waking for a moment an hour later
  assert.equal(addSilence(0, 60 * 60_000), 2 * 60_000)
  // awake, ticking every minute: silence adds up
  let silent = 0
  for (let i = 0; i < 50; i++) silent = addSilence(silent, 60_000)
  assert.equal(silent, 50 * 60_000)
})
