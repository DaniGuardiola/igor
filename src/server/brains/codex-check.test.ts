// The real sign-in check: reading `codex exec --json` output, and when/how often it runs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { CheckGate, parseCheckOutput, runCheck, type CheckOutcome } from './codex-check'

// What codex-cli 0.166 prints with a dead login (the case that started this).
const DEAD_LOGIN = [
  '{"type":"thread.started","thread_id":"01a24976-7c77-7482-bd66-d3ac2b747d50"}',
  '{"type":"turn.started"}',
  '{"type":"error","message":"Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again."}',
  '{"type":"turn.failed","error":{"message":"Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again."}}',
].join('\n')

test('parses check outcomes', () => {
  assert.equal(parseCheckOutput(DEAD_LOGIN, ''), 'signed_out')
  const ok = '{"type":"thread.started","thread_id":"x"}\n{"type":"turn.started"}\n{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n{"type":"turn.completed","usage":{}}\n'
  assert.equal(parseCheckOutput(ok, 'ERROR something noisy in the log: 401'), 'ok')
  assert.equal(parseCheckOutput('{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit."}}', ''), 'rate_limited')
  assert.equal(parseCheckOutput('{"type":"error","message":"stream error: error sending request: fetch failed"}', ''), 'inconclusive')
  assert.equal(parseCheckOutput('', 'Error: Not logged in'), 'signed_out', 'falls back to stderr when there are no events')
  assert.equal(parseCheckOutput('', ''), 'inconclusive')
})

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms: number) => (t += ms) }
}
const H = 60 * 60_000

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

test('gate: one check at a time, then not again for 6 h after it passes', async () => {
  const c = clock()
  const gate = new CheckGate({ intervalMs: 6 * H, retryMs: 0.5 * H, now: c.now })
  let calls = 0
  const d = deferred<CheckOutcome>()
  const results: CheckOutcome[] = []
  const check = () => (calls++, d.promise)
  assert.equal(gate.due(), true)
  const p = gate.maybeRun(check, (r) => results.push(r))
  assert.ok(p)
  assert.equal(
    gate.maybeRun(check, (r) => results.push(r)),
    null,
    'no second check while one runs',
  )
  assert.equal(gate.running(), true)
  d.resolve('ok')
  assert.equal(await p, 'ok')
  assert.deepEqual(results, ['ok'])
  assert.equal(gate.running(), false)
  assert.equal(calls, 1)
  c.advance(5.9 * H)
  assert.equal(
    gate.maybeRun(check, () => {}),
    null,
    'cached for 6 h',
  )
  c.advance(0.2 * H)
  assert.equal(gate.due(), true)
})

test('gate: finished turns count as proof; inconclusive checks retry after 30 min', async () => {
  const c = clock()
  const gate = new CheckGate({ intervalMs: 6 * H, retryMs: 0.5 * H, now: c.now })
  gate.markOk()
  c.advance(5 * H)
  assert.equal(gate.due(), false, 'a turn 5 h ago is recent enough')
  c.advance(1 * H)
  assert.equal(
    await gate.maybeRun(
      async () => 'inconclusive',
      () => {},
    ),
    'inconclusive',
  )
  c.advance(0.4 * H)
  assert.equal(gate.due(), false)
  c.advance(0.1 * H)
  assert.equal(
    await gate.maybeRun(
      async () => {
        throw new Error('boom')
      },
      () => {},
    ),
    'inconclusive',
    'a throwing check is inconclusive',
  )
  c.advance(0.5 * H)
  assert.equal(
    await gate.maybeRun(
      async () => 'rate_limited',
      () => {},
    ),
    'rate_limited',
  )
  assert.equal(gate.due(), false, 'a usage limit still proves the login works')
  gate.reset()
  assert.equal(gate.due(), true)
})

test('gate: a synchronous throw from the check does not escape', async () => {
  const gate = new CheckGate({ intervalMs: 1, retryMs: 1 })
  const r = gate.maybeRun(
    () => {
      throw new Error('sync')
    },
    () => {},
  )
  assert.equal(await r, 'inconclusive')
})

test('runCheck: parses a finished process, and kills one that hangs', async () => {
  const node = (script: string) => () => spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  assert.equal(await runCheck(node(`console.log(${JSON.stringify(DEAD_LOGIN)}); process.exit(1)`), { timeoutMs: 10_000 }), 'signed_out')
  assert.equal(await runCheck(node(`console.log('{"type":"turn.completed"}')`), { timeoutMs: 10_000 }), 'ok')
  let pid: number | undefined
  const t0 = Date.now()
  const r = await runCheck(
    () => {
      const c = node('setInterval(() => {}, 1000)')()
      pid = c.pid
      return c
    },
    { timeoutMs: 300 },
  )
  assert.equal(r, 'inconclusive')
  assert.ok(Date.now() - t0 < 5_000)
  assert.throws(() => process.kill(pid!, 0), 'the hung check is gone')
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 100)
  let insideKills = 0
  assert.equal(await runCheck(node('setInterval(() => {}, 1000)'), { timeoutMs: 10_000, signal: ac.signal, onKill: () => insideKills++ }), 'inconclusive')
  assert.equal(insideKills, 1, 'the check in the computer is stopped too')
})
