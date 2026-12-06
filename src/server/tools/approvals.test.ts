import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeCtx, prepareHome, stubServices, testAgent } from '../brains/smoke-harness'
import type { AguiEvent } from '../brains/types'

const { home } = await prepareHome()
const { openDb, getDb } = await import('../db')
const { createApprovals } = await import('./approvals')
const { bus } = await import('../bus')
openDb()

const agent = testAgent()
const events: { threadId: string; ev: AguiEvent }[] = []
const s = stubServices(agent, home, events)
const req = { toolName: 'mail_send', title: 'Email Ana', detail: 'to: ana', effect: 'external' as const }

test('request waits for resolve, emits requested + resolved events and notifies listeners', async () => {
  const approvals = createApprovals(s)
  const seen: string[] = []
  approvals.onRequested((a) => seen.push(a.title))
  const before = events.length
  const p = approvals.request(makeCtx(agent, 'run-1', new AbortController().signal), req)
  const pending = approvals.pending(agent.id)
  assert.equal(pending.length, 1)
  assert.equal(approvals.latestPending(agent.id)?.id, pending[0].id)
  assert.deepEqual(seen, ['Email Ana'])
  const r = approvals.resolve(pending[0].id, true, 'matrix')
  assert.equal(r?.status, 'approved')
  assert.equal(r?.resolvedVia, 'matrix')
  assert.equal(await p, true)
  // second answer doesn't change anything
  assert.equal(approvals.resolve(pending[0].id, false, 'web')?.status, 'approved')
  const evs = events.slice(before).map((e) => (e.ev.value as { status: string }).status)
  assert.deepEqual(evs, ['pending', 'approved'])
  assert.equal(approvals.pending(agent.id).length, 0)
})

test('deny resolves false', async () => {
  const approvals = createApprovals(s)
  const p = approvals.request(makeCtx(agent, 'run-2', new AbortController().signal), req)
  approvals.resolve(approvals.latestPending(agent.id)!.id, false, 'web')
  assert.equal(await p, false)
})

test('timeout expires the approval as a no', async () => {
  const approvals = createApprovals(s, { timeoutMs: 50 })
  const ok = await approvals.request(makeCtx(agent, 'run-3', new AbortController().signal), req)
  assert.equal(ok, false)
  const row = getDb().prepare('SELECT status, resolved_via FROM approval WHERE run_id = ?').get('run-3') as { status: string; resolved_via: string }
  assert.deepEqual({ ...row }, { status: 'expired', resolved_via: 'timeout' })
})

test('aborting the run expires a waiting approval', async () => {
  const approvals = createApprovals(s)
  const ac = new AbortController()
  const p = approvals.request(makeCtx(agent, 'run-4', ac.signal), req)
  ac.abort()
  assert.equal(await p, false)
  assert.equal(approvals.pending(agent.id).length, 0)
})

test('pending rows from a previous process are expired', async () => {
  getDb()
    .prepare("INSERT INTO approval (id, agent_id, thread_id, run_id, tool_name, title, detail, effect, status, created_at) VALUES ('old', ?, 't', null, 'x', 'x', '', 'money', 'pending', ?)")
    .run(agent.id, new Date().toISOString())
  const approvals = createApprovals(s)
  const before = events.length
  const changed: string[] = []
  const off = bus.on((e) => {
    if (e.type === 'approvals.changed') changed.push(e.agentId)
  })
  assert.equal(approvals.pending(agent.id).length, 0)
  off()
  // announced, so Matrix and the web close the card instead of inviting an answer
  const ev = events.slice(before).map((e) => e.ev.value as { id: string; status: string })
  assert.deepEqual(
    ev.map((v) => [v.id, v.status]),
    [['old', 'expired']],
  )
  assert.deepEqual(changed, [agent.id])
  assert.equal(approvals.resolve('old', true, 'web')?.status, 'expired')
  assert.equal(approvals.resolve('nope', true, 'web'), null)
})
