import { test } from 'node:test'
import assert from 'node:assert/strict'
import { kvGet, getDb } from '../db'
import { makeServices, newAgent, waitFor } from '../threads/testkit'
import { redactSecrets, seenTools, seesKey, toolLabel, type StoredSees } from './sees'

test("tool labels and the seen tool list (the brain's own report wins, igor's effects kept)", () => {
  assert.equal(toolLabel('send_to_user'), 'Send to user')
  assert.equal(toolLabel('mcp__igor__send_to_user'), 'Send to user')
  assert.equal(toolLabel('mcp__google_calendar__list_events'), 'List events')
  assert.equal(toolLabel('WebFetch'), 'Web fetch')
  const st: StoredSees = {
    systemPrompt: 'x',
    openedAt: '2026-12-06T00:00:00Z',
    brain: 'claude',
    model: 'm',
    tools: [{ name: 'send_to_user', origin: 'igor', effect: 'write' }],
    reported: ['Bash', 'mcp__igor__send_to_user'],
  }
  assert.deepEqual(seenTools(st), [
    { name: 'Bash', label: 'Bash', origin: 'native', effect: null },
    { name: 'mcp__igor__send_to_user', label: 'Send to user', origin: 'igor', effect: 'write' },
  ])
  assert.deepEqual(
    seenTools({ ...st, reported: null }).map((t) => t.name),
    ['send_to_user'],
  )
})

test('token-shaped strings are cut out of the stored prompt', () => {
  const t = redactSecrets('key sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789 and ghp_abcdefghijklmnopqrstuvwxyz0123 ok')
  assert.doesNotMatch(t, /abcdefghijklmnopqrstuvwxyz0123456789/)
  assert.match(t, /sk-ant-oat01-ab…/)
  assert.match(t, / ok$/)
})

test('opening a session stores what the assistant sees; each run logs the computer memory', async () => {
  const k = makeServices()
  let samples = 0
  ;(k.s.computer as any).memorySample = async () => ({ peak: 1000 + 500 * samples++, current: 800 })
  try {
    const agent = await newAgent(k.s)
    await k.s.conversation.post(agent.mainThreadId, { text: 'hello', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(agent.mainThreadId), 3000, 'run end')
    const st = kvGet<StoredSees>(seesKey(agent.id))!
    assert.ok(st.systemPrompt.length > 100)
    assert.equal(st.brain, agent.brain)
    assert.ok(st.openedAt)
    await waitFor(() => !!(getDb().prepare('SELECT mem_peak_bytes FROM run WHERE thread_id = ?').get(agent.mainThreadId) as any)?.mem_peak_bytes, 2000, 'memory logged')
    const row = getDb().prepare('SELECT mem_peak_bytes AS peak, mem_peak_delta_bytes AS delta FROM run WHERE thread_id = ?').get(agent.mainThreadId) as { peak: number; delta: number }
    assert.deepEqual({ ...row }, { peak: 1500, delta: 500 })
  } finally {
    await k.dispose()
  }
})
