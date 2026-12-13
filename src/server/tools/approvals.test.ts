import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeCtx, prepareHome, stubServices, testAgent } from '../brains/smoke-harness'
import type { Approval } from '@shared/types'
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
  assert.equal(await p, 'approved')
  // second answer doesn't change anything
  assert.equal(approvals.resolve(pending[0].id, false, 'web')?.status, 'approved')
  const evs = events.slice(before).map((e) => (e.ev.value as { status: string }).status)
  assert.deepEqual(evs, ['pending', 'approved'])
  assert.equal(approvals.pending(agent.id).length, 0)
})

test('a no', async () => {
  const approvals = createApprovals(s)
  const p = approvals.request(makeCtx(agent, 'run-2', new AbortController().signal), req)
  approvals.resolve(approvals.latestPending(agent.id)!.id, false, 'web')
  assert.equal(await p, 'denied')
})

test("a background task's shows in the chat, too, opens and closes there, and is asked for once", async () => {
  const approvals = createApprovals(s)
  const asked: string[] = []
  approvals.onRequested((a) => asked.push(a.id))
  const changes: string[] = []
  const off = bus.on((e) => e.type === 'approvals.changed' && changes.push(e.agentId))
  const before = events.length
  const p = approvals.request({ ...makeCtx(agent, 'run-task', new AbortController().signal), threadId: 'task-1', trigger: 'schedule', userInitiated: false }, req)
  const [open] = approvals.pending(agent.id)
  approvals.resolve(open.id, true, 'matrix')
  assert.equal(await p, 'approved')
  off()
  assert.deepEqual(
    events.slice(before).map((e) => [e.threadId, (e.ev.value as Approval).status, (e.ev.value as Approval).threadId]),
    [
      ['task-1', 'pending', 'task-1'],
      [agent.mainThreadId, 'pending', 'task-1'],
      ['task-1', 'approved', 'task-1'],
      [agent.mainThreadId, 'approved', 'task-1'],
    ],
  )
  // Matrix goes by these two
  assert.deepEqual(asked, [open.id])
  assert.equal(changes.length, 2)
})

test('two answers at once: the first one counts, and the tool goes on once', async () => {
  const approvals = createApprovals(s)
  const before = events.length
  const p = approvals.request(makeCtx(agent, 'run-race', new AbortController().signal), req)
  const { id } = approvals.latestPending(agent.id)!
  const [web, matrix] = [approvals.resolve(id, false, 'web'), approvals.resolve(id, true, 'matrix')]
  assert.equal(await p, 'denied')
  assert.deepEqual([web?.status, web?.resolvedVia, matrix?.status, matrix?.resolvedVia], ['denied', 'web', 'denied', 'web'])
  assert.equal(events.length - before, 2)
})

test('only what a connected thing does, and neither money nor destruction, can be let through for good', () => {
  const approvals = createApprovals({ ...s, connectors: { words: (name: string) => (name.startsWith('mail_') ? { doing: '', done: '', from: 'mail' } : null) } } as any)
  const can = (toolName: string, effect: 'external' | 'write' | 'money' | 'destructive') => {
    const stop = new AbortController()
    void approvals.request(makeCtx(agent, `run-${toolName}-${effect}`, stop.signal), { ...req, toolName, effect })
    const a = approvals.latestPending(agent.id)!
    stop.abort()
    return a.canAlways
  }
  assert.deepEqual([can('mail_send', 'external'), can('mail_move', 'write')], [true, true])
  assert.deepEqual([can('mail_pay', 'money'), can('mail_delete', 'destructive'), can('ask_agent', 'external'), can('react', 'external')], [false, false, false, false])
  agent.approvals = 'always'
  assert.equal(can('mail_send', 'external'), false, 'they want to be asked before every message')
  agent.approvals = 'smart'
})

test('no answer in time isn’t a no, and the run doesn’t count as one at work until then', async () => {
  const approvals = createApprovals(s, { timeoutMs: 50 })
  const steps: string[] = []
  const pause = () => (steps.push('waits'), () => void steps.push('goes on'))
  const answer = await approvals.request({ ...makeCtx(agent, 'run-3', new AbortController().signal), pause }, req)
  assert.equal(answer, 'expired')
  assert.deepEqual(steps, ['waits', 'goes on'])
  const row = getDb().prepare('SELECT status, resolved_via FROM approval WHERE run_id = ?').get('run-3') as { status: string; resolved_via: string }
  assert.deepEqual({ ...row }, { status: 'expired', resolved_via: 'timeout' })
})

test('aborting the run expires a waiting approval', async () => {
  const approvals = createApprovals(s)
  const ac = new AbortController()
  const p = approvals.request(makeCtx(agent, 'run-4', ac.signal), req)
  ac.abort()
  assert.equal(await p, 'expired')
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
  // announced where its card is, so Matrix and the web close it instead of inviting an answer
  assert.deepEqual(
    events.slice(before).map((e) => [e.threadId, (e.ev.value as Approval).id, (e.ev.value as Approval).status]),
    [
      ['t', 'old', 'expired'],
      [agent.mainThreadId, 'old', 'expired'],
    ],
  )
  assert.deepEqual(changed, [agent.id])
  assert.equal(approvals.resolve('old', true, 'web')?.status, 'expired')
  assert.equal(approvals.resolve('nope', true, 'web'), null)
})
