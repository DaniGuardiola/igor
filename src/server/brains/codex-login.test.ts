// Device sign-in: parsing Codex's output, and the one-at-a-time process lifecycle (with small node
// scripts standing in for `codex login --device-auth`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { started } from '../computer/docker'
import { DeviceLogin, outputTail, parseDeviceAuth, stripAnsi, type LoginOutcome } from './codex-login'

// What codex-cli 0.166 prints (code replaced), colours included.
const REAL_OUTPUT = [
  '',
  'Welcome to Codex [v\x1b[90m0.166.0-alpha.5.1\x1b[0m]',
  "\x1b[90mOpenAI's command-line coding agent\x1b[0m",
  '',
  'Follow these steps to sign in with ChatGPT using device code authorization:',
  '',
  '1. Open this link in your browser and sign in to your account',
  '   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m',
  '',
  '2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m',
  '   \x1b[94mQ7RZ-K2M4P\x1b[0m',
  '',
  '\x1b[90mContinue only if you started this login in Codex. If a website or another person gave you this code, cancel.\x1b[0m',
  '',
].join('\n')

test('parses the link, code and expiry from real codex output', () => {
  assert.deepEqual(parseDeviceAuth(REAL_OUTPUT), { url: 'https://auth.openai.com/codex/device', code: 'Q7RZ-K2M4P', expiresInMs: 15 * 60_000 })
})

test('waits until both the link and the code are printed', () => {
  const upToLink = REAL_OUTPUT.slice(0, REAL_OUTPUT.indexOf('2. Enter'))
  assert.equal(parseDeviceAuth(upToLink), null)
  assert.equal(parseDeviceAuth('Welcome to Codex [v0.166.0-alpha.5.1]\n'), null, 'the version is not a code')
  assert.equal(parseDeviceAuth(''), null)
})

test('copes with other wording: no expiry, plain text, trailing punctuation', () => {
  const p = parseDeviceAuth('Go to https://auth.openai.com/activate. Then type ABCD-1234 there.')
  assert.deepEqual(p, { url: 'https://auth.openai.com/activate', code: 'ABCD-1234', expiresInMs: null })
})

test('stripAnsi and outputTail keep only readable text', () => {
  assert.equal(stripAnsi('\x1b[94mhi\x1b[0m'), 'hi')
  const out = 'Welcome\n2026-12-06T03:47:12.508628Z DEBUG codex: noise\nError: device code login is not enabled for this workspace\n'
  assert.equal(outputTail(out), 'Welcome Error: device code login is not enabled for this workspace')
})

// ── process lifecycle ─────────────────────────────────────────────────────────

/** A stand-in codex: prints `output`, then exits with `code` after `exitAfterMs` (or never). */
function fakeCodex(output: string, o: { exitAfterMs?: number; code?: number } = {}) {
  const script = `process.stdout.write(${JSON.stringify(output)}); ${o.exitAfterMs === undefined ? 'setInterval(() => {}, 1000)' : `setTimeout(() => process.exit(${o.code ?? 0}), ${o.exitAfterMs})`}`
  return () => spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
}

const alive = (pid: number | undefined) => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function harness(spawnFn: () => ReturnType<typeof spawn>, opts: { timeoutMs?: number; codeWaitMs?: number } = {}) {
  const spawned: ReturnType<typeof spawn>[] = []
  const ends: LoginOutcome[] = []
  let successes = 0
  let resolveEnd!: (o: LoginOutcome) => void
  let ended = new Promise<LoginOutcome>((r) => (resolveEnd = r))
  const login = new DeviceLogin({
    spawn: () => {
      const c = spawnFn()
      spawned.push(c)
      return c
    },
    onSuccess: () => successes++,
    onEnd: (o) => {
      ends.push(o)
      resolveEnd(o)
      ended = new Promise<LoginOutcome>((r) => (resolveEnd = r))
    },
    ...opts,
  })
  return { login, spawned, ends, successes: () => successes, ended: () => ended }
}

test('one sign-in at a time: concurrent and repeated starts share one process', async () => {
  const h = harness(fakeCodex(REAL_OUTPUT))
  const [a, b] = await Promise.all([h.login.start(), h.login.start()])
  assert.equal(a, b)
  assert.equal(a.code, 'Q7RZ-K2M4P')
  assert.equal(await h.login.start(), a)
  assert.equal(h.spawned.length, 1)
  assert.equal(h.login.current(), a)
  const left = Date.parse(a.expiresAt) - Date.now()
  assert.ok(left > 14 * 60_000 && left <= 15 * 60_000, `expires in ${left} ms`)
  const pid = h.spawned[0].pid
  const ended = h.ended()
  await h.login.stop()
  assert.equal(await ended, 'stopped')
  assert.equal(h.login.current(), null)
  assert.equal(alive(pid), false, 'process is gone after stop()')
  assert.equal(h.successes(), 0)
})

test('a finished sign-in calls onSuccess once and clears the pending login', async () => {
  const h = harness(fakeCodex(REAL_OUTPUT + 'Successfully logged in\n', { exitAfterMs: 300, code: 0 }))
  const ended = h.ended()
  await h.login.start()
  assert.equal(await ended, 'success')
  assert.equal(h.successes(), 1)
  assert.equal(h.login.current(), null)
  assert.equal(h.login.busy(), false)
})

test('the sign-in is killed when it times out', async () => {
  const h = harness(fakeCodex(REAL_OUTPUT), { timeoutMs: 400 })
  const ended = h.ended()
  const l = await h.login.start()
  assert.ok(Date.parse(l.expiresAt) - Date.now() <= 400, 'expiry is capped by the timeout')
  assert.equal(await ended, 'timeout')
  assert.equal(h.successes(), 0)
  assert.equal(h.login.current(), null)
  assert.equal(alive(h.spawned[0].pid), false)
})

test('codex exiting before showing a code rejects with what it said', async () => {
  const h = harness(fakeCodex('Error: device code login is not enabled\n', { exitAfterMs: 50, code: 1 }))
  await assert.rejects(h.login.start(), /Codex couldn't start the sign-in: Error: device code login is not enabled/)
  assert.deepEqual(h.ends, ['failed'])
  assert.equal(h.login.busy(), false)
  // and a new attempt starts a new process
  await assert.rejects(h.login.start(), /not enabled/)
  assert.equal(h.spawned.length, 2)
})

test('no code in time: rejects and kills the process', async () => {
  const h = harness(fakeCodex('Welcome to Codex\n'), { codeWaitMs: 300 })
  await assert.rejects(h.login.start(), /didn't show a sign-in code/)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(h.spawned[0].pid), false)
  assert.equal(h.login.busy(), false)
})

test('a missing executable rejects cleanly', async () => {
  const h = harness(() => started(spawn('/nonexistent/codex', ['login', '--device-auth'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })))
  await assert.rejects(h.login.start(), /Couldn't start Codex/)
  assert.equal(h.login.busy(), false)
})

test('onKill also stops the sign-in where it really runs (the computer), on stop and on timeout', async () => {
  let kills = 0
  const login = new DeviceLogin({ spawn: fakeCodex(REAL_OUTPUT), onSuccess: () => {}, onKill: () => kills++, timeoutMs: 300 })
  await login.start()
  await new Promise((r) => setTimeout(r, 600))
  assert.ok(kills >= 1, 'killed inside on timeout')
  const before = kills
  await login.start()
  await login.stop()
  assert.ok(kills > before, 'killed inside on stop')
})
