// What `igor ask` prints of a chat where other things happen, too.
import { makeServices, newAgent, sleep, waitFor } from '../server/threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessagesPage } from '@shared/api'
import { bus } from '../server/bus'
import { createTakeovers } from '../server/computer/takeover'
import { computerTools } from '../server/computer/tools'
import type { FakeStep } from '../server/threads/fake-brain'
import { createApprovals } from '../server/tools/approvals'
import { selfTools } from '../server/tools/self-tools'
import { text } from '../server/tools/types'
import { Answer, type AskEvent } from './ask'

/** real services, where every send asks first, and what is printed for one question */
function kit(script: (line: string) => FakeStep[]) {
  const k = makeServices({ brain: { script: (t) => script(t.input.text.split('\n').at(-1)!), answerSteers: false } })
  k.s.approvals = createApprovals(k.s)
  k.s.tools.addProvider('mail', (agent) => [
    ...computerTools(k.s, agent, { requestTakeover: (o) => createTakeovers(k.s).request(o) }),
    {
      name: 'mail_send',
      origin: 'mail',
      description: '',
      inputSchema: { type: 'object', properties: {} },
      effect: 'external',
      run: async (args: { to: string }, ctx) =>
        text((await k.s.approvals.request(ctx, { toolName: 'mail_send', title: `Email ${args.to}`, detail: '', effect: 'external' })) === 'approved' ? 'Sent' : 'Not approved'),
    },
  ])
  async function ask(threadId: string, question: string) {
    const page: MessagesPage = {
      ...k.s.threads.messages(threadId, { limit: 1 }),
      approvals: [],
      outcomes: {},
      running: k.s.conversation.isRunning(threadId),
      readAt: null,
      lastSeq: k.s.threads.lastSeq(threadId),
    }
    const printed: AskEvent[] = []
    const m = await k.s.conversation.post(threadId, { text: question, source: 'web' })
    const answer = new Answer(m.id, page, 'https://igor.example.org', 'ana', (e) => printed.push(e))
    for (const e of k.s.threads.eventsAfter(threadId, page.lastSeq)) answer.add(e)
    bus.onThread(threadId, (e) => answer.add(e))
    return { answer, printed }
  }
  return { ...k, ask }
}

test("a background task's OK and messages are in the chat, but not in the answer", async () => {
  const k = kit((line) =>
    line === 'task'
      ? [
          { tool: 'mail_send', args: { to: 'Wren' } },
          { tool: 'send_to_user', args: { text: 'From a task.' } },
        ]
      : [{ say: 'One.' }, { wait: 250 }, { tool: 'mail_send', args: { to: 'Juniper' } }, { say: 'Two.' }],
  )
  try {
    const agent = await newAgent(k.s)
    const main = agent.mainThreadId
    const { answer, printed } = await k.ask(main, 'question')
    const approve = (title: string) => waitFor(() => k.s.approvals.pending().some((a) => a.title === title && k.s.approvals.resolve(a.id, true, 'web')))
    const task = await k.s.conversation.startTask(agent.id, { title: 'Task', task: 'task', from: { kind: 'schedule', id: null } })
    await approve('Email Wren')
    await waitFor(() => k.s.threads.messages(main).messages.some((m) => m.taskId === task))
    await approve('Email Juniper')
    await waitFor(() => !!answer.ended)
    // the chat has both, open and closed
    const asked = k.s.threads.eventsAfter(main, 0).filter((e) => e.data.name === 'igor.approval')
    assert.equal(asked.length, 4)
    assert.deepEqual(
      printed.flatMap((e) => (e.type === 'approval' ? [[e.title, e.status]] : [])),
      [
        ['Email Juniper', 'pending'],
        ['Email Juniper', 'approved'],
      ],
    )
    assert.equal(answer.text, 'One.\n\nTwo.')
  } finally {
    await k.dispose()
  }
})

test('writing again in the middle of an answer prints nothing twice, and neither does asking for a hand', async () => {
  const k = kit(() => [{ say: 'One.' }, { tool: 'get_time' }, { wait: 150 }, { tool: 'computer_request_human', args: { reason: 'Solve the captcha' } }, { say: 'Two.' }])
  try {
    const { mainThreadId: main } = await newAgent(k.s)
    const { answer, printed } = await k.ask(main, 'question')
    await sleep(80)
    await k.s.conversation.post(main, { text: 'and hurry', source: 'web' })
    await waitFor(() => !!answer.ended)
    const stored = k.s.threads.messages(main).messages.at(-1)!
    assert.ok(stored.parts.some((p) => p.type === 'interjection'))
    assert.equal(answer.text, 'One.\n\nTwo.')
    assert.deepEqual(
      printed.map((e) => (e.type === 'text' ? e.text.trim() : e.type === 'tool' ? e.name.replace('mcp__igor__', '') : e.type === 'link' ? e.title : e.type)),
      ['One.', 'send_to_user', 'get_time', 'Needs your hands on the computer: Solve the captcha', 'computer_request_human', 'Two.', 'send_to_user'],
    )
  } finally {
    await k.dispose()
  }
})

test('a note is not printed, however long, and a card and its words are there once', async () => {
  const steps = [
    { say: 'Here it is.' },
    { tool: 'show_action', args: { action: 'open_settings', title: 'Open settings' } },
    { text: 'They have the link.\n\nNothing else to do.\n\n' },
    { tool: 'get_time' },
  ]
  const k = kit((line) => (line === 'question' ? steps : []))
  k.s.tools.addProvider('self', (agent) => selfTools(k.s, agent))
  try {
    const { mainThreadId: main } = await newAgent(k.s)
    const { answer, printed } = await k.ask(main, 'question')
    await waitFor(() => !!answer.ended)
    assert.equal(answer.text, 'Here it is.')
    assert.equal(printed.filter((e) => e.type === 'link').length, 1, JSON.stringify(printed))
    assert.equal(printed.filter((e) => e.type === 'tool' && e.name.endsWith('get_time')).length, 1)
    assert.doesNotMatch(JSON.stringify(printed), /They have the link|Nothing else to do/)
  } finally {
    await k.dispose()
  }
})

test('one that has to be reminded to tell us is waited for, and its notes are not printed', async () => {
  const k = kit((line) => (line === 'question' ? [{ tool: 'get_time' }, { text: 'It is ten.' }] : [{ wait: 50 }, { say: 'Ten.' }, { text: 'Told them.' }]))
  try {
    const { mainThreadId: main } = await newAgent(k.s)
    const { answer, printed } = await k.ask(main, 'question')
    await waitFor(() => !!answer.ended)
    assert.deepEqual([answer.ended!.status, answer.text], ['done', 'Ten.'])
    assert.deepEqual(
      printed.flatMap((e) => (e.type === 'text' ? [e.text] : [])),
      ['Ten.'],
    )
  } finally {
    await k.dispose()
  }
})

test('a turn that fails for the sign-in says so, and where that is', async () => {
  const k = kit(() => [{ error: 'Claude is signed out.' }])
  try {
    const { mainThreadId: main } = await newAgent(k.s)
    const { answer, printed } = await k.ask(main, 'question')
    await waitFor(() => !!answer.ended)
    assert.deepEqual(printed, [
      { type: 'notice', text: 'Claude is signed out.' },
      { type: 'link', title: 'Sign in to Claude', url: 'https://igor.example.org/settings/brains' },
    ])
    assert.equal(answer.ended!.status, 'error')
  } finally {
    await k.dispose()
  }
})
