import { makeServices, newAgent } from '../threads/testkit'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Approval } from '@shared/types'
import { updateSettings } from '../config'
import { getDb } from '../db'
import { createApprovals } from '../tools/approvals'
import type { ToolContext } from '../tools/types'
import { browserSession, computerTools } from './tools'

test('browserSession: agent slug for main thread, suffixed for tasks', () => {
  const agent = { slug: 'juniper', mainThreadId: 'main-1' }
  assert.equal(browserSession(agent, 'main-1'), 'juniper')
  assert.equal(browserSession(agent, 'abcd-ef01-2345'), 'juniper-abcdef01')
})

test('an OK for one thing in the browser: a card in the chat and the owner’s answer, but not for an assistant that never asks', async (t) => {
  updateSettings({ owner: { name: 'Sam' } })
  const k = makeServices()
  t.after(() => k.dispose())
  k.s.approvals = createApprovals(k.s)
  const { id, mainThreadId } = await newAgent(k.s, 'Juniper')
  getDb().prepare("INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES ('r', ?, 'web', 'running', ?)").run(mainThreadId, new Date().toISOString())
  const agent = await k.s.agents.update(id, { approvals: 'always' })
  const ask = computerTools(k.s, agent, { requestTakeover: () => assert.fail() }).find((x) => x.name === 'computer_ask_ok')!
  const cards: Approval[] = []
  let answer: (a: Approval) => void = () => {}
  k.s.approvals.onRequested((a) => {
    cards.push(a)
    // longer than the tool may take
    setTimeout(() => answer(a), 60)
  })
  const say = async (args: object, then: typeof answer, signal = new AbortController().signal) => {
    answer = then
    const ctx = { agentId: id, threadId: mainThreadId, mainThreadId, runId: 'r', trigger: 'web', userInitiated: true, signal, markSent() {}, activity() {} } as ToolContext
    const { content } = await k.s.tools.execute({ ...ask, timeoutMs: 20 }, args, ctx)
    return content.map((c) => ('text' in c ? c.text : '')).join()
  }
  const seats = { what: 'Buy 2 seats to Porto', site: 'trains.example.com', cost: '€38' }

  assert.equal(await say(seats, (a) => k.s.approvals.resolve(a.id, true, 'web')), 'Sam said yes to this: Buy 2 seats to Porto. Nothing else.')
  assert.match(await say({ what: 'Send the form', site: 'town.example.com' }, (a) => k.s.approvals.resolve(a.id, false, 'matrix')), /^Not approved: Sam said no/)
  const stop = new AbortController()
  assert.match(await say(seats, () => stop.abort(), stop.signal), /stopped before Sam answered/)
  assert.match(await say({ site: 'trains.example.com' }, () => {}), /what you want to do/)
  assert.deepEqual(
    cards.map((a) => [a.title, a.detail, a.effect, a.canAlways]),
    [
      ['Buy 2 seats to Porto', 'Site: trains.example.com\nCost: €38', 'money', false],
      ['Send the form', 'Site: town.example.com', 'external', false],
      ['Buy 2 seats to Porto', 'Site: trains.example.com\nCost: €38', 'money', false],
    ],
  )

  const long = await say({ ...seats, what: `Buy ${'many '.repeat(60)}seats` }, (a) => k.s.approvals.resolve(a.id, true, 'web'))
  assert.equal(long, `Sam said yes to this: ${cards.at(-1)!.title}. Nothing else.`)

  await k.s.agents.update(id, { approvals: 'never' })
  assert.match(await say(seats, () => {}), /^Sam doesn't want to be asked: go on/)
  assert.equal(cards.length, 4)
})
