// What igor says when something went wrong, in the chat and on Matrix.
import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actionLines, outboundText } from '../channels/matrix/content'
import { getDb } from '../db'
import { because, problem } from './problem'

const SIGNED_OUT = 'Claude is signed out.'
const signIn = { type: 'action', action: 'sign_in_brain', target: 'claude', title: 'Sign in to Claude' }
const onMatrix = (parts: ReturnType<typeof problem>) => [outboundText(parts), actionLines(parts, 'https://igor.example.org', 'juniper')].filter(Boolean).join('\n\n')

test('whose it is, then what is wrong; a sign-in has its card', () => {
  assert.equal(because('“Morning briefing” is waiting', SIGNED_OUT), '“Morning briefing” is waiting: Claude is signed out.')
  assert.equal(because('“Mail” didn’t finish', 'Your Claude plan has no usage left. See claude.ai/settings/usage'), '“Mail” didn’t finish: your Claude plan has no usage left.')
  assert.equal(because('“Mail” didn’t finish', 'It needed your OK for “Message Ana: I’m late. Sorry!”.'), '“Mail” didn’t finish: it needed your OK for “Message Ana: I’m late. Sorry!”.')
  assert.equal(because('Background work didn’t finish', 'Claude 5.5 isn’t there'), 'Background work didn’t finish: Claude 5.5 isn’t there.')

  assert.deepEqual(problem('ChatGPT is signed out.')[1], { type: 'action', action: 'sign_in_brain', target: 'chatgpt', title: 'Sign in to ChatGPT' })
  assert.equal(problem('“Mail” is waiting: your Claude API key doesn’t work.').length, 2)
  assert.equal(problem('Claude hit a problem: no disk space.').length, 1)
  assert.equal(onMatrix(problem('“Mail” is waiting: Claude is signed out.')), '“Mail” is waiting: Claude is signed out.\n\nSign in to Claude: https://igor.example.org/settings/brains')
})

test("the owner's own turn that fails: the same words in the chat, its log and on Matrix", async () => {
  for (const brain of [{ failOpen: SIGNED_OUT }, { script: () => [{ error: SIGNED_OUT }] }]) {
    const k = makeServices({ brain })
    try {
      const { mainThreadId: t } = await newAgent(k.s)
      await k.s.conversation.post(t, { text: 'hi', source: 'matrix' })
      await waitFor(() => !k.s.conversation.isRunning(t))
      const m = k.s.threads.messages(t).messages.at(-1)!
      assert.deepEqual([m.role, m.parts], ['system', [{ type: 'text', text: SIGNED_OUT, problem: true, retry: t }, signIn]])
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
        [[{ type: 'text', text: 'igor restarted, so this didn’t finish.', problem: true, retry: agent.mainThreadId }], null],
        [[{ type: 'text', text: '“Pay rent” didn’t finish: igor restarted.', problem: true, retry: cut.id }], cut.id],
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
