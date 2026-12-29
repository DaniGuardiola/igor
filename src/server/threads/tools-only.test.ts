// In the main chat only the assistant's tools reach the owner; what it writes besides is a note.
import { makeServices, newAgent, sleep, waitFor } from './testkit'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyThread, threadReducer } from '@shared/thread-reducer'
import type { Message, ThreadEvent } from '@shared/types'
import { getDb, kvDelete } from '../db'
import type { FakeStep, FakeTurn } from './fake-brain'
import { waiting } from '../http/news'
import { selfTools } from '../tools/self-tools'
import { nudgeText, toolsOnly } from './conversation'

const isNudge = (t: FakeTurn) => t.input.text.includes(nudgeText())
const words = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' && !p.private ? [p.text] : []))

async function chat(script: (t: FakeTurn) => FakeStep[], o: { openDelayMs?: number; answerSteers?: boolean } = {}) {
  const k = makeServices({ brain: { script, ...o } })
  const agent = await newAgent(k.s)
  const id = agent.mainThreadId
  const messages = () => k.s.threads.messages(id, { limit: 100 }).messages
  return {
    ...k,
    id,
    agent,
    post: (text: string) => k.conversation.post(id, { text, source: 'web' }),
    /** all that they can read of the assistant's */
    seen: () =>
      messages()
        .filter((m) => m.role === 'assistant')
        .flatMap(words),
    notes: () => messages().flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' && p.private ? [p.text] : []))),
    events: () =>
      (getDb().prepare('SELECT seq, type, run_id AS runId, data FROM event WHERE thread_id = ? ORDER BY seq').all(id) as { seq: number; type: string; runId: string; data: string }[]).map((e) => ({
        ...e,
        data: JSON.parse(e.data),
      })) as unknown as ThreadEvent[],
    quiet: async (runs: number) => {
      await waitFor(() => k.brain.stats.inputs.length >= runs && !k.conversation.isRunning(id), 3000, `${runs} runs`)
      await sleep(60)
      assert.equal(k.brain.stats.inputs.length, runs)
    },
  }
}

test('what it writes is a note, live and stored, also when the owner wrote; what it sends is the answer', async () => {
  const k = await chat(() => [{ text: 'First the shelf.' }, { tool: 'get_time' }, { text: 'Now I can say it.' }, { tool: 'send_to_user', args: { text: 'It fits.' } }, { text: 'Told them.' }])
  await k.post('Does it fit?')
  await k.quiet(1)
  assert.deepEqual(k.seen(), ['It fits.'])
  assert.deepEqual(k.notes(), ['First the shelf.', 'Now I can say it.', 'Told them.'])
  assert.deepEqual(
    k.outbound.map((o) => [o.kind, words(o.message)]),
    [['reply', ['It fits.']]],
  )
  // at no moment does an app show a word of the notes
  let state = emptyThread
  for (const event of k.events()) {
    state = threadReducer(state, { type: 'events', events: [event] })
    for (const p of [...(state.live?.parts ?? []), ...state.messages.filter((m) => m.role === 'assistant').flatMap((m) => m.parts)])
      if (p.type === 'text' && !p.private) assert.equal(p.text, 'It fits.')
  }
  // … nor does one from before notes were marked: it leaves out what isn't the assistant's
  for (const e of k.events()) if (e.type.startsWith('TEXT_MESSAGE_') && e.type !== 'TEXT_MESSAGE_END') assert.equal((e.data as { role?: string }).role, 'note')
  await k.dispose()
})

test('an answer it only wrote: it is reminded once, and what it sends then is there once', async () => {
  const k = await chat((t) => (isNudge(t) ? [{ tool: 'send_to_user', args: { text: 'At nine.' } }, { text: 'Done.' }] : [{ text: 'At nine.' }]))
  await k.post('When does it open?')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['At nine.'])
  assert.equal(k.outbound.length, 1)
  await k.dispose()
})

test('… and when it still only writes, that is the end of it, and its words stay a note', async () => {
  const k = await chat((t) => [{ text: isNudge(t) ? 'Nothing to tell.' : 'Noted.' }])
  await k.post('Just so you know: the lamp is off.')
  await k.quiet(2)
  assert.deepEqual(k.seen(), [])
  assert.equal(k.outbound.length, 0)
  await k.dispose()
})

test('it told them something early on, and what came of the rest it only wrote: it is reminded', async () => {
  const k = await chat((t) =>
    isNudge(t) ? [{ tool: 'send_to_user', args: { text: 'And it is open.' } }] : [{ tool: 'send_to_user', args: { text: 'It is near.' } }, { tool: 'get_time' }, { text: 'It is open.' }],
  )
  await k.post('Where is it, and is it open?')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['It is near.', 'And it is open.'])
  await k.dispose()
})

test('they wrote again after it had answered, and that answer it only wrote: it is reminded', async () => {
  const k = await chat((t) =>
    isNudge(t) ? [{ tool: 'send_to_user', args: { text: 'Yes, both.' } }] : [{ tool: 'send_to_user', args: { text: 'The first one.' } }, { wait: 150 }, { text: 'Both of them.' }],
  )
  k.brain.o.answerSteers = false
  await k.post('Which one?')
  await waitFor(() => k.seen().length === 1)
  await k.post('And the other?')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['The first one.', 'Yes, both.'])
  await k.dispose()
})

test('a reaction is an answer; so is a card', async () => {
  const k = await chat((t) => {
    const ref = /#[\w-]{6}/.exec(t.input.text)![0]
    return [{ tool: 'react', args: { emoji: '👍', message: ref } }]
  })
  await k.post('Thanks!')
  await k.quiet(1)
  assert.deepEqual(k.seen(), [])
  await k.dispose()
})

test('a chat from before is told once that only tools reach them; a new one never', async () => {
  const k = await chat(() => [{ say: 'Yes.' }])
  const told = () => k.brain.stats.inputs.map((i) => i.text.includes(toolsOnly()))
  await k.post('One?')
  await k.quiet(1)
  assert.deepEqual(told(), [false])
  // as it was when igor was updated
  kvDelete(`chat.tools-only.${k.id}`)
  k.brain.o.script = () => [{ error: 'It broke.' }]
  await k.post('Two?')
  await k.quiet(2)
  k.brain.o.script = () => [{ say: 'Yes.' }]
  await k.post('Three?')
  await k.quiet(3)
  await k.post('Four?')
  await k.quiet(4)
  // the turn that failed may not have been read
  assert.deepEqual(told(), [false, true, true, false])
  await k.dispose()
})

test('it wrote the answer, did one more thing and ended without a word: it is reminded', async () => {
  const k = await chat((t) => (isNudge(t) ? [{ tool: 'send_to_user', args: { text: 'At nine.' } }] : [{ text: 'At nine.' }, { tool: 'get_time' }]))
  await k.post('When does it leave?')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['At nine.'])
  await k.dispose()
})

test('what it tried to send didn’t go out: that told them nothing', async () => {
  const k = await chat((t) =>
    isNudge(t)
      ? [{ tool: 'send_to_user', args: { text: 'I can’t find the file.' } }]
      : [{ tool: 'send_to_user', args: { text: 'Here it is.' } }, { tool: 'send_to_user', args: { files: ['nothing.pdf'] } }, { text: 'The file is gone.' }],
  )
  await k.post('Send me the plan.')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['Here it is.', 'I can’t find the file.'])
  await k.dispose()
})

test('they wrote into a turn that began without them: the reminder is part of it, and its answer is theirs', async () => {
  const k = await chat((t) => (isNudge(t) ? [{ tool: 'send_to_user', args: { text: 'Two of them.' } }] : [{ wait: 120 }, { text: 'It found two.' }]))
  k.brain.o.answerSteers = false
  await k.conversation.post(k.id, { text: '', context: 'Helper finished.', source: 'system' })
  await waitFor(() => k.brain.stats.active === 1)
  await sleep(20)
  await k.post('What did it find?')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['Two of them.'])
  assert.deepEqual(
    k.outbound.map((o) => o.kind),
    ['reply'],
  )
  await k.dispose()
})

test('the reminder breaks off: they hear that something went wrong, and nothing is done a second time', async () => {
  const k = await chat((t) => (isNudge(t) ? [{ error: 'It broke.' }] : [{ wait: 100 }, { tool: 'get_time' }, { text: 'Both are done.' }]))
  k.brain.o.answerSteers = false
  await k.post('Do the first.')
  await waitFor(() => k.brain.stats.active === 1)
  await sleep(20)
  await k.post('And the second.')
  await k.quiet(2)
  assert.deepEqual(k.seen(), [])
  assert.equal(k.s.threads.messages(k.id, { limit: 10 }).messages.filter((m) => m.role === 'system').length, 1)
  assert.deepEqual(k.notes(), ['Both are done.'])
  await k.dispose()
})

test('what it writes when it is reminded is a note of its own, however its brain counts', async () => {
  // the fake one counts from the start in every turn, as Codex does
  const k = await chat((t) => [{ text: isNudge(t) ? 'They know.' : 'It is done.' }])
  await k.post('Is it done?')
  await k.quiet(2)
  assert.deepEqual(k.notes(), ['It is done.', 'They know.'])
  await k.dispose()
})

test('they ask a second thing while it answers the first, and it only writes the second answer: it is reminded', async () => {
  const k = await chat((t) =>
    isNudge(t) ? [{ tool: 'send_to_user', args: { text: 'And at nine.' } }] : [{ wait: 120 }, { tool: 'send_to_user', args: { text: 'The first one.' } }, { text: 'As for when: at nine.' }],
  )
  k.brain.o.answerSteers = false
  await k.post('Which one?')
  await waitFor(() => k.brain.stats.active === 1)
  await sleep(20)
  await k.post('And when?')
  await k.quiet(2)
  assert.deepEqual(k.seen(), ['The first one.', 'And at nine.'])
  await k.dispose()
})

const fails = { error: 'Overloaded.', code: 'overloaded' }
const problems = (k: Awaited<ReturnType<typeof chat>>) => k.s.threads.messages(k.id, { limit: 50 }).messages.filter((m) => m.role === 'system' && m.parts.length).length
const statuses = (threadId: string) => (getDb().prepare('SELECT status FROM run WHERE thread_id = ? ORDER BY started_at, rowid').all(threadId) as { status: string }[]).map((r) => r.status)

test('it had told them, and only the reminder breaks off: the turn is done, and there is nothing to try again', async () => {
  for (const last of [fails, { throw: 'It is gone.' }] as FakeStep[]) {
    const k = await chat((t) => (isNudge(t) ? [last] : [{ tool: 'send_to_user', args: { text: 'It is booked.' } }, { tool: 'get_time' }, { text: 'Ticked it off.' }]))
    await k.post('Book it.')
    await k.quiet(2)
    assert.deepEqual([k.seen(), problems(k), statuses(k.id)], [['It is booked.'], 0, ['done']])
    assert.ok(!k.events().some((e) => e.type === 'RUN_ERROR'))
    await assert.rejects(async () => k.conversation.retry(k.id))
    await k.dispose()
  }
})

test('… also when what they had was a card', async () => {
  const k = await chat((t) => (isNudge(t) ? [fails] : [{ tool: 'show_action', args: { action: 'open_settings', title: 'Open settings' } }, { text: 'It is up.' }]))
  k.s.tools.addProvider('self', (agent) => selfTools(k.s, agent))
  await k.post('Where do I change it?')
  await k.quiet(2)
  assert.deepEqual([problems(k), statuses(k.id)], [0, ['done']])
  await k.dispose()
})

test('background work that is through isn’t called unfinished because the reminder breaks off', async () => {
  const k = await chat((t) => (isNudge(t) ? [fails] : [{ text: 'All is watered.' }]))
  const task = await k.conversation.startTask(k.agent.id, { title: 'Water', task: 'water', from: { kind: 'schedule', id: null } })
  await waitFor(() => k.brain.stats.inputs.length === 2 && !k.conversation.anyRunning())
  await sleep(40)
  assert.deepEqual([statuses(task), problems(k), k.outbound.length], [['done'], 0, 0])
  await k.dispose()
})

test('what they write while it is reminded is answered, also when the reminder breaks off', async () => {
  const k = await chat((t) => (isNudge(t) ? [{ wait: 120 }, fails] : t.input.text.endsWith('lamp.') ? [{ say: 'And the lamp.' }] : [{ text: 'Did it.' }]))
  k.brain.o.answerSteers = false
  await k.post('Do it.')
  await waitFor(() => k.brain.stats.inputs.length === 2)
  await k.post('Also the lamp.')
  await k.quiet(3)
  assert.deepEqual(k.seen(), ['And the lamp.'])
  assert.ok(!k.brain.stats.inputs[2].text.includes('Do it.'), 'and only that')
  await k.dispose()
})

test('a closing text that nobody could see is none', async () => {
  const k = await chat(() => [{ tool: 'send_to_user', args: { text: 'Yes.' } }, { tool: 'get_time' }, { text: '\u200B' }])
  await k.post('Is it on?')
  await k.quiet(1)
  await k.dispose()
})

test('an answer with a card is one thing that is new, and its words are the last line; a card alone counts, too', async () => {
  const card = { tool: 'show_action', args: { action: 'open_settings', title: 'Open settings' } }
  const k = await chat((t) => (t.turn === 1 ? [card, { tool: 'send_to_user', args: { text: 'Change it on the card.' } }] : [card]))
  k.s.tools.addProvider('self', (agent) => selfTools(k.s, agent))
  await k.post('How do I change that?')
  await k.quiet(1)
  const now = () => k.s.threads.get(k.id)!
  assert.deepEqual([now().unread, now().last?.text], [1, 'Change it on the card.'])
  assert.deepEqual(
    k.outbound.map((o) => o.message.parts.map((p) => p.type)),
    [['action'], ['text']],
  )
  for (const o of k.outbound) assert.ok(k.s.threads.findMessage(o.message.id), 'what goes out is a message they can react to')
  await k.post('And that?')
  await k.quiet(2)
  assert.deepEqual([now().unread, now().last?.text], [1, 'Open settings'])
  await k.dispose()
})

test('a card after what they have read, or for a second thing they asked in the same turn, is new', async () => {
  const card = { tool: 'show_action', args: { action: 'open_settings', title: 'Open settings' } }
  const k = await chat(() => [{ tool: 'send_to_user', args: { text: 'It is ten.' } }, { wait: 200 }, card], { answerSteers: false })
  k.s.tools.addProvider('self', (agent) => selfTools(k.s, agent))
  const now = () => k.s.threads.get(k.id)!
  const news = () => waiting(k.s, { answers: true }).filter((m) => m.agent.mainThreadId === k.id).length
  for (const again of [false, true]) {
    await k.post('What time is it?')
    await waitFor(() => now().last?.text === 'It is ten.' && now().unread === 1)
    await sleep(5)
    if (again) await k.post('And open my settings')
    else k.s.threads.markRead(k.id, new Date().toISOString())
    await waitFor(() => !k.conversation.isRunning(k.id))
    // (who writes has read what is there)
    assert.deepEqual([now().unread, news(), now().last?.text], [1, 1, again ? 'Open settings' : 'It is ten.'])
    k.s.threads.markRead(k.id, new Date().toISOString())
    await sleep(5)
  }
  await k.dispose()
})

test('recall says which of it they haven’t seen', async () => {
  const k = await chat((t) => (isNudge(t) ? [] : /ferry/.test(t.input.text) ? [{ text: 'The ferry leaves at ten.' }] : [{ say: 'The museum is shut.' }]))
  await k.post('ferry?')
  await k.quiet(2)
  await k.post('museum?')
  await k.quiet(3)
  assert.deepEqual(
    k.s.threads.recall(k.agent.id, 'leaves').map((r) => r.isNote),
    [true],
  )
  assert.deepEqual(
    k.s.threads.recall(k.agent.id, 'shut').map((r) => r.isNote),
    [false],
  )
  await k.dispose()
})
