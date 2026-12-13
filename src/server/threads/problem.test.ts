// What igor says when something went wrong, in the chat and on Matrix.
import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actionLines, outboundText } from '../channels/matrix/content'
import { getDb } from '../db'
import { problem, shortError, soThat } from './problem'

const SIGNED_OUT = 'Claude is signed out. Sign in from Settings, then try again.'
const signIn = { type: 'action', action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' }
const onMatrix = (parts: ReturnType<typeof problem>) => [outboundText(parts), actionLines(parts, 'https://igor.example.org', 'juniper')].filter(Boolean).join('\n\n')

test('the problem first, then whose it is; a sign-in has its card', () => {
  assert.equal(soThat('Claude is signed out.', '“Morning briefing” is waiting'), 'Claude is signed out, so “Morning briefing” is waiting.')
  assert.equal(soThat('Claude isn’t answering. Try again later.', 'a background task didn’t finish'), 'Claude isn’t answering. Try again later. A background task didn’t finish.')
  assert.equal(soThat('Claude 5.5 isn’t there', 'it waits'), 'Claude 5.5 isn’t there, so it waits.')
  assert.equal(shortError(SIGNED_OUT), 'Claude is signed out.')
  assert.equal(shortError('Your Claude API key doesn’t work. Change it in Settings, then try again.'), 'Your Claude API key doesn’t work.')
  assert.equal(shortError('Usage limit reached until 14:00. Pick another model.'), 'Usage limit reached until 14:00. Pick another model.')

  assert.deepEqual(problem('ChatGPT is signed out.')[1], { type: 'action', action: 'sign_in_brain', target: 'chatgpt', title: 'Sign in to ChatGPT' })
  assert.equal(problem('Your Claude API key doesn’t work, so “Mail” is waiting.').length, 2)
  assert.equal(problem('Claude hit a problem: no disk space.').length, 1)
  assert.equal(onMatrix(problem('Claude is signed out, so “Mail” is waiting.')), 'Claude is signed out, so “Mail” is waiting.\n\nSign in to Claude: https://igor.example.org/settings/brains')
})

test("the owner's own turn that fails: the same words in the chat, its log and on Matrix", async () => {
  for (const brain of [{ failOpen: SIGNED_OUT }, { script: () => [{ error: SIGNED_OUT }] }]) {
    const k = makeServices({ brain })
    try {
      const { mainThreadId: t } = await newAgent(k.s)
      await k.s.conversation.post(t, { text: 'hi', source: 'matrix' })
      await waitFor(() => !k.s.conversation.isRunning(t))
      const m = k.s.threads.messages(t).messages.at(-1)!
      assert.deepEqual([m.role, m.parts], ['system', [{ type: 'text', text: 'Claude is signed out.', problem: true }, signIn]])
      assert.deepEqual(
        k.outbound.map((o) => o.message.parts),
        [m.parts],
      )
      // the app knows by these that the chat says it already
      const log = k.s.threads.eventsAfter(t, 0).map((e) => e.data as { type: string; message?: string; name?: string; value?: { status: string; error?: string } })
      assert.equal(log.findLast((e) => e.name === 'igor.run')!.value!.error, 'Claude is signed out.')
      for (const e of log) if (e.type === 'RUN_ERROR') assert.equal(e.message, 'Claude is signed out.')
    } finally {
      await k.dispose()
    }
  }
})

test('igor restarted in the middle: the chat says so, the owner hears which task, and a task that waited still has its context', async () => {
  const k = makeServices()
  const agent = await newAgent(k.s)
  const running = getDb().prepare(`INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES (?, ?, ?, 'running', ?)`)
  running.run('cut-main', agent.mainThreadId, 'web', new Date().toISOString())
  const cut = k.s.threads.createTask(agent.id, 'Pay rent', null, { kind: 'schedule', id: 's' })
  k.s.threads.addMessage({ threadId: cut.id, role: 'user', parts: [{ type: 'text', text: 'pay it' }], source: 'schedule', runId: null })
  running.run('cut-task', cut.id, 'schedule', new Date().toISOString())
  const queued = k.s.threads.createTask(agent.id, 'Parcel', null, { kind: 'watch', id: 'w' })
  k.s.threads.addMessage({ threadId: queued.id, role: 'user', parts: [{ type: 'text', text: 'tell them' }], context: '[watch “Parcel”: email-received]\n', source: 'watch', runId: null, waits: true })
  await k.dispose()

  const k2 = makeServices()
  try {
    await waitFor(() => k2.brain.stats.inputs.length > 0)
    await sleep(30)
    assert.match(k2.brain.stats.inputs[0].text, /^\[watch · [^\]]+\]\n\[watch “Parcel”: email-received\]\n\ntell them$/)
    const said = k2.s.threads.messages(agent.mainThreadId).messages
    assert.deepEqual(
      said.map((m) => [m.parts, m.taskId]),
      [
        [[{ type: 'text', text: 'igor restarted, so this didn’t finish.', problem: true }], null],
        [[{ type: 'text', text: 'igor restarted, so “Pay rent” didn’t finish.', problem: true }], cut.id],
      ],
    )
    assert.deepEqual(
      k2.outbound.map((o) => o.message.id),
      [said[1].id],
    )
  } finally {
    await k2.dispose()
  }
})
