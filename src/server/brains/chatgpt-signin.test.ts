// ChatGPT sign-in, end to end through the brain and the HTTP routes: a dead login is found by the
// background check (status never waits for it), and the device sign-in endpoints start one Codex
// process, report its code, and flip the brain back to ready when it finishes.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import { prepareHome, stubServices, testAgent } from './smoke-harness'
import type { CheckOutcome } from './codex-check'

const { home } = await prepareHome()
fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ codex: { defaultModel: 'gpt-6.1-sol' } }))
// what the computer says about Codex's sign-in (auth.json there never changes in these tests)
const probe = async () => ({ mtime: 1_700_000_000_000, loggedIn: true, detail: null, models: null, down: null })

const { createChatgptBrain } = await import('./chatgpt')
const { apiRoutes, HttpError } = await import('../http/routes')
const { bus } = await import('../bus')

// The real check, replaced: each call waits for the test to answer it.
let checkCalls = 0
let answerCheck: (r: CheckOutcome) => void = () => {}
const check = () => {
  checkCalls++
  return new Promise<CheckOutcome>((r) => (answerCheck = r))
}

// The device sign-in, replaced: prints real-looking output, exits 0 once `done` exists.
const done = path.join(home, 'login-done')
const loginPids: number[] = []
const spawnLogin = () => {
  const script = `
    process.stdout.write('1. Open this link in your browser and sign in to your account\\n   https://auth.openai.com/codex/device\\n\\n2. Enter this one-time code (expires in 15 minutes)\\n   Q7RZ-K2M4P\\n')
    setInterval(() => { if (require('fs').existsSync(${JSON.stringify(done)})) process.exit(0) }, 50)`
  const c = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  if (c.pid) loginPids.push(c.pid)
  return c
}

const s = stubServices(testAgent(), home, [])
const brain = createChatgptBrain(s, { check, spawnLogin, probe })
s.brains = { get: () => brain, status: async () => [await brain.status()], stop: async () => brain.stop?.() }
const app = new Hono()
app.route('/api', apiRoutes(s, { state: async () => ({}) as never }))
app.onError((err, c) => c.json({ error: err.message }, err instanceof HttpError ? err.status : 500))
const call = async (method: string, p: string) => {
  const res = await app.request(`/api${p}`, { method })
  return { status: res.status, json: (await res.json()) as any }
}

let changes = 0
const off = bus.on((e) => e.type === 'brains.changed' && changes++)
const until = async (cond: () => boolean, what: string) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > 5_000) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

after(async () => {
  off()
  await brain.stop?.()
})

test('status answers at once while one background check runs, then reports the dead login', async () => {
  const t0 = Date.now()
  const all = await Promise.all([brain.status(), brain.status(), brain.status()])
  assert.ok(Date.now() - t0 < 1_500, `status took ${Date.now() - t0} ms`)
  assert.deepEqual(
    all.map((x) => x.state),
    ['ready', 'ready', 'ready'],
  )
  assert.equal(checkCalls, 1, 'one check, not one per caller')
  await brain.status()
  assert.equal(checkCalls, 1, 'no second check while the first runs')

  const before = changes
  answerCheck('signed_out')
  await until(() => changes > before, 'brains.changed')
  const st = await brain.status()
  assert.equal(st.state, 'signed_out')
  assert.match(st.detail ?? '', /stopped working/)
  assert.equal(checkCalls, 1)
})

test('POST /api/brains/chatgpt/login starts one device sign-in and returns its code', async () => {
  assert.deepEqual(await call('GET', '/brains/chatgpt/login'), { status: 200, json: null })
  const started = await call('POST', '/brains/chatgpt/login')
  assert.equal(started.status, 200, JSON.stringify(started.json))
  assert.equal(started.json.url, 'https://auth.openai.com/codex/device')
  assert.equal(started.json.code, 'Q7RZ-K2M4P')
  assert.ok(Date.parse(started.json.expiresAt) > Date.now() + 14 * 60_000)
  assert.deepEqual((await call('GET', '/brains/chatgpt/login')).json, started.json)
  assert.deepEqual((await call('POST', '/brains/chatgpt/login')).json, started.json, 'a second POST returns the same sign-in')
  assert.equal(loginPids.length, 1)
  const st = await brain.status()
  assert.equal(st.state, 'signed_out')
  assert.match(st.detail ?? '', /Signing in/)
})

test('finishing the sign-in flips the brain to ready and announces it', async () => {
  const before = changes
  fs.writeFileSync(done, '')
  await until(() => changes > before, 'brains.changed after sign-in')
  assert.deepEqual((await call('GET', '/brains/chatgpt/login')).json, null)
  assert.equal((await brain.status()).state, 'ready')
  assert.equal(alive(loginPids[0]), false)
  assert.equal(checkCalls, 1, 'a fresh sign-in counts as checked')
  fs.rmSync(done)
})

test('a signed-in brain refuses a new sign-in (it would drop the working login)', async () => {
  const r = await call('POST', '/brains/chatgpt/login')
  assert.equal(r.status, 409)
  assert.match(r.json.error, /already signed in/)
  assert.equal(loginPids.length, 1)
})

test('stop() kills a pending sign-in', async () => {
  await brain.login!.start()
  const pid = loginPids.at(-1)!
  assert.ok(alive(pid))
  await brain.stop!()
  assert.equal(alive(pid), false)
  assert.equal(brain.login!.current(), null)
  await assert.rejects(brain.login!.start(), /stopping/)
})
