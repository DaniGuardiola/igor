// Writing to an assistant while it works: where the message ends up, and that none is lost, doubled or overtaken.
import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyThread, threadReducer } from '@shared/thread-reducer'
import { IgorEvent, type Message } from '@shared/types'
import { getDb } from '../db'
import type { BrainInput, BrainSession } from '../brains/types'
import { lastUserLine, type FakeStep } from './fake-brain'
import { RunFold } from './fold'

type Kit = ReturnType<typeof makeServices>
const runs = (threadId: string) => getDb().prepare('SELECT status, trigger FROM run WHERE thread_id = ? ORDER BY started_at, rowid').all(threadId) as { status: string; trigger: string }[]
const list = (k: Kit, threadId: string) => k.s.threads.messages(threadId).messages
/** a turn's parts in short: what it told the owner, "note: x" for what it only wrote, "→ x" where somebody wrote x to it, the names of its other tools */
const shape = (k: Kit, m: Message) =>
  m.parts.flatMap((p) => {
    if (p.type === 'interjection') {
      const { role, parts } = k.s.threads.findMessage(p.messageId)!
      const { text } = parts[0] as { text: string }
      return role === 'assistant' ? text : `→ ${text}`
    }
    if (p.type === 'tool') return p.name === 'send_to_user' ? [] : `(${p.name})`
    return p.type === 'text' ? (p.private ? `note: ${p.text}` : p.text) : p.type
  })
/** the assistant's turns, without the messages they sent: those stand in one of them */
const turns = (k: Kit, threadId: string) => {
  const all = list(k, threadId).filter((m) => m.role === 'assistant')
  const sent = new Set(all.flatMap((m) => m.parts.flatMap((p) => (p.type === 'interjection' ? [p.messageId] : []))))
  return all.filter((m) => !sent.has(m.id))
}
/** a call with the assistant that is on: there it speaks, and can be talked over */
async function newCall(k: Kit) {
  const agent = await newAgent(k.s)
  const { id } = k.s.threads.createCall(agent.id, agent.mainThreadId)
  k.s.conversation.hold(id)
  return id
}
const idle = (k: Kit, threadId: string) => waitFor(() => !k.s.conversation.isRunning(threadId))

/** the brain's sessions take a steered message as `steer` says */
function steering(k: Kit, steer: (input: BrainInput, take: () => Promise<void>) => Promise<void>) {
  const open = k.brain.open.bind(k.brain)
  k.brain.open = async (o) => {
    const session: BrainSession = await open(o)
    const take = session.steer.bind(session)
    session.steer = (input) => steer(input, () => take(input))
    return session
  }
}

const said = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))
const work: FakeStep[] = [{ say: 'Looking.' }, { tool: 'get_time' }, { wait: 150 }, { say: 'All done.' }]

test('what the owner writes mid-turn is where they wrote it, and Matrix gets each thing it said, once', async () => {
  const k = makeServices({ brain: { script: () => work, answerSteers: false } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'book it', source: 'matrix' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(50)
    await k.s.conversation.post(t, { text: 'for two', source: 'web' })
    await k.s.conversation.post(t, { text: 'outside', source: 'matrix' })
    await idle(k, t)
    assert.deepEqual(shape(k, list(k, t).at(-1)!), ['Looking.', '(get_time)', '→ for two', '→ outside', 'All done.'])
    assert.deepEqual(
      k.outbound.map((o) => [o.kind, ...said(o.message)]),
      [
        ['reply', 'Looking.'],
        ['reply', 'All done.'],
      ],
    )
    assert.equal(runs(t).length, 1)
  } finally {
    await k.dispose()
  }
})

test('what it sends on the way is where it sent it, live and stored', async () => {
  const k = makeServices({ brain: { script: () => [{ text: 'Looking.' }, { tool: 'send_to_user', args: { text: 'Here it is.' } }, { text: 'All done.' }] } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'send it', source: 'web' })
    await idle(k, t)
    const [, sent, turn] = list(k, t)
    assert.deepEqual(sent.parts, [{ type: 'text', text: 'Here it is.' }])
    assert.deepEqual(
      turn.parts.map((p) => p.type),
      ['text', 'tool', 'interjection', 'text'],
    )
    assert.deepEqual(shape(k, turn), ['note: Looking.', 'Here it is.', 'note: All done.'])
    const events = k.s.threads.eventsAfter(t, 0)
    const live = threadReducer(emptyThread, { type: 'events', events: events.slice(0, -1).filter((e) => e.data.name !== IgorEvent.message) })
    assert.deepEqual(live.live!.parts, turn.parts, 'the same parts, so nothing moves when it ends')
  } finally {
    await k.dispose()
  }
})

test('a message that joins before the first words is simply before them', async () => {
  const k = makeServices({ brain: { script: () => [{ wait: 100 }, { say: 'ok' }], openDelayMs: 50, answerSteers: false } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'one', source: 'web' })
    await k.s.conversation.post(t, { text: 'two', source: 'web' }) // while it opens
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.post(t, { text: 'three', source: 'web' }) // nothing said yet
    await idle(k, t)
    assert.deepEqual(shape(k, list(k, t).at(-1)!), ['ok'])
  } finally {
    await k.dispose()
  }
})

test("the owner's words and another assistant's message leave a mark, a helper's report doesn't", async () => {
  const k = makeServices({ brain: { script: () => work, answerSteers: false } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'go', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(50)
    await k.s.conversation.post(t, { text: '', context: 'Helper finished: 3 flights', source: 'system' })
    await k.s.conversation.post(t, { text: 'any news?', context: '[message from Otto]', fromAgent: 'otto', source: 'agent' })
    await idle(k, t)
    assert.deepEqual(shape(k, list(k, t).at(-1)!), ['Looking.', '(get_time)', '→ any news?', 'All done.'])
    assert.equal(k.brain.stats.steers.length, 2)
  } finally {
    await k.dispose()
  }
})

test('a refused message stands where it was written and is answered by the next turn', async () => {
  let n = 0
  const k = makeServices({ brain: { script: () => (++n === 1 ? work : [{ say: 'For two, then.' }]), rejectSteer: true } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'book it', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(50)
    await k.s.conversation.post(t, { text: 'for two', source: 'web' })
    await waitFor(() => runs(t).length === 2)
    await idle(k, t)
    assert.deepEqual(
      turns(k, t).map((m) => shape(k, m)),
      [['Looking.', '(get_time)', '→ for two', 'All done.'], ['For two, then.']],
    )
  } finally {
    await k.dispose()
  }
})

test('refused only after the turn is over: still where it was written, still answered once', async () => {
  let n = 0
  const k = makeServices({ brain: { script: () => (++n === 1 ? work : [{ say: 'And that.' }]) } })
  // longer than the turn takes
  steering(k, () => sleep(400).then(() => Promise.reject(new Error('too late'))))
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'book it', source: 'matrix' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(50)
    await k.s.conversation.post(t, { text: 'for two', source: 'matrix' })
    await waitFor(() => runs(t).length === 2)
    await idle(k, t)
    assert.deepEqual(
      turns(k, t).map((m) => shape(k, m)),
      [['Looking.', '(get_time)', '→ for two', 'All done.'], ['And that.']],
    )
    assert.deepEqual(
      k.outbound.map((o) => said(o.message)),
      [['Looking.'], ['All done.'], ['And that.']],
    )
    assert.equal(lastUserLine(k.brain.stats.inputs[1].text), 'for two')
  } finally {
    await k.dispose()
  }
})

test('messages never overtake each other: after one is refused, the next waits with it', async () => {
  const k = makeServices({ brain: { script: (t) => (t.turn === 1 ? [{ say: 'Hm.' }, { wait: 300 }, { say: 'done' }] : [{ say: 'all three' }]), answerSteers: false } })
  const tried: string[] = []
  steering(k, async (input, take) => {
    const line = lastUserLine(input.text)
    tried.push(line)
    if (line === 'b') {
      await sleep(100)
      throw new Error('not now')
    }
    return take()
  })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'start', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(30)
    for (const text of ['a', 'b', 'c', 'd']) await k.s.conversation.post(t, { text, source: 'web' })
    await waitFor(() => runs(t).length === 2)
    await idle(k, t)
    assert.deepEqual(tried, ['a', 'b'])
    assert.deepEqual(
      k.brain.stats.inputs[1].text.split('\n').filter((l) => /^\w$/.test(l)),
      ['b', 'c', 'd'],
    )
    assert.deepEqual(
      turns(k, t).map((m) => shape(k, m)),
      [['Hm.', '→ a', '→ b', '→ c', '→ d', 'done'], ['all three']],
    )
  } finally {
    await k.dispose()
  }
})

test('a turn that fails gives back what it took, in order', async () => {
  let n = 0
  const k = makeServices({ brain: { script: () => (++n === 1 ? [{ say: 'Hm.' }, { wait: 150 }, { error: 'The network is gone.' }] : [{ say: 'both' }]), answerSteers: false } })
  steering(k, async (input, take) => {
    if (lastUserLine(input.text) === 'second') throw new Error('not now')
    return take()
  })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'start', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(30)
    await k.s.conversation.post(t, { text: 'first', source: 'web' })
    await k.s.conversation.post(t, { text: 'second', source: 'web' })
    await waitFor(() => runs(t).length === 2)
    await idle(k, t)
    assert.deepEqual(
      turns(k, t).map((m) => shape(k, m)),
      [['Hm.', '→ first', '→ second'], ['both']],
    )
    assert.deepEqual(
      k.brain.stats.inputs[1].text.split('\n').filter((l) => /^\w+$/.test(l)),
      ['first', 'second'],
    )
  } finally {
    await k.dispose()
  }
})

test('stopped mid-turn: what the owner wrote into it stays where it was, and nothing starts again', async () => {
  const k = makeServices({ brain: { script: () => [{ say: 'Looking.' }, { wait: 3000 }, { say: 'never' }], answerSteers: false } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'go', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(30)
    await k.s.conversation.post(t, { text: 'wait, stop', source: 'web' })
    await waitFor(() => k.brain.stats.steers.length === 1)
    await k.s.conversation.interrupt(t)
    await idle(k, t)
    await sleep(50)
    assert.deepEqual(shape(k, list(k, t).at(-1)!), ['Looking.', '→ wait, stop'])
    assert.deepEqual(
      runs(t).map((r) => r.status),
      ['interrupted'],
    )
  } finally {
    await k.dispose()
  }
})

test('written right before stop, behind one that is still on its way: the stopped turn doesn’t swallow it', async () => {
  let n = 0
  const k = makeServices({ brain: { script: () => (++n === 1 ? [{ say: 'Looking.' }, { wait: 250, stubborn: true }] : [{ say: 'that one' }]), answerSteers: false } })
  steering(k, async (_, take) => {
    await take()
    await sleep(80)
  })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'go', source: 'web' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(30)
    await k.s.conversation.post(t, { text: 'first', source: 'web' })
    await k.s.conversation.post(t, { text: 'second', source: 'web' })
    await sleep(20)
    await k.s.conversation.interrupt(t)
    await waitFor(() => runs(t).length === 2)
    await idle(k, t)
    assert.deepEqual(k.brain.stats.steers, ['first'])
    assert.equal(lastUserLine(k.brain.stats.inputs[1].text), 'second')
    assert.deepEqual(
      turns(k, t).map((m) => shape(k, m)),
      [['Looking.', '→ first', '→ second'], ['that one']],
    )
  } finally {
    await k.dispose()
  }
})

test('pressing stop while the turn ends doesn’t take its answer back', async () => {
  const k = makeServices({ brain: { script: () => work } })
  let refuse: (e: Error) => void = () => {}
  steering(k, () => new Promise((_, no) => (refuse = no)))
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'go', source: 'matrix' })
    await waitFor(() => k.brain.stats.active === 1)
    await sleep(50)
    await k.s.conversation.post(t, { text: 'and this', source: 'web' })
    await waitFor(() => k.brain.stats.active === 0) // it has said everything, and waits for that one
    await k.s.conversation.interrupt(t)
    refuse(new Error('too late'))
    await waitFor(() => runs(t)[0].status !== 'running')
    assert.equal(runs(t)[0].status, 'done')
    assert.deepEqual(shape(k, turns(k, t)[0]), ['Looking.', '(get_time)', '→ and this', 'All done.'])
    assert.deepEqual(
      k.outbound.slice(0, 2).map((o) => said(o.message)),
      [['Looking.'], ['All done.']],
    )
  } finally {
    await k.dispose()
  }
})

test('the fold: a sentence goes on where it was, calls keep their results, and cards and marks stay in order', () => {
  const f = new RunFold()
  f.interject('m0') // before anything: not worth a mark
  f.add({ type: 'TEXT_MESSAGE_CONTENT', messageId: 't1', delta: 'I will ' })
  f.interject('m1')
  f.interject('m2')
  f.add({ type: 'TEXT_MESSAGE_CONTENT', messageId: 't1', delta: 'look.' })
  f.add({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'mcp__igor__show_action' })
  f.add({ type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: JSON.stringify({ action: 'open_settings', title: 'Settings' }) })
  f.interject('m3')
  f.add({ type: 'TOOL_CALL_RESULT', toolCallId: 'c1', content: 'ok' })
  f.add({ type: 'TEXT_MESSAGE_CONTENT', messageId: 't2', delta: 'Done.' })
  f.interject('m4')
  assert.deepEqual(
    f.result().map((p) => (p.type === 'text' ? p.text : p.type === 'interjection' ? p.messageId : p.type === 'tool' ? p.status : p.type)),
    ['I will look.', 'm1', 'm2', 'done', 'm3', 'action', 'Done.', 'm4'],
  )
  assert.equal(f.finalText(), 'I will look.\n\nDone.')
})

test('the fold: words begin with a word. A model with nothing to say may write what nobody sees', () => {
  const f = new RunFold()
  const say = (messageId: string, delta: string) => f.add({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta })
  for (const nothing of ['\n\n', ' ', '\u200B', '\u200B\n']) say('t1', nothing)
  assert.deepEqual(f.result(), [])
  say('t1', 'Yes.')
  say('t1', '\n\n')
  say('t1', 'No.')
  assert.deepEqual(f.result(), [{ type: 'text', text: 'Yes.\n\nNo.' }])
})

test('talking over a reply ends it, and what they say is answered next', async () => {
  const k = makeServices({ brain: { chunkDelayMs: 10, script: ({ turn }) => [{ text: turn === 1 ? 'A long story. '.repeat(40) : 'Okay.' }] } })
  try {
    const t = await newCall(k)
    await k.s.conversation.post(t, { text: 'tell me', source: 'web', spoken: true })
    await waitFor(() => k.s.threads.eventsAfter(t, 0).some((e) => e.data.type === 'TEXT_MESSAGE_CONTENT'))
    k.s.conversation.cutIn(t)
    await k.s.conversation.post(t, { text: 'something else', source: 'web', spoken: true })
    await idle(k, t)
    assert.deepEqual(
      runs(t).map((r) => r.status),
      ['done', 'done'],
      'nobody pressed Stop',
    )
    const [, , first, second] = list(k, t)
    assert.ok(said(first)[0].length < 500, 'the rest was never written')
    assert.equal(shape(k, first).at(-1), '→ something else')
    assert.deepEqual(said(second), ['Okay.'])
    assert.equal(k.brain.stats.interrupts, 1)
  } finally {
    await k.dispose()
  }
})

test('talking over one that has begun to work never undoes it', async () => {
  const k = makeServices({ brain: { script: () => work } })
  try {
    const t = await newCall(k)
    await k.s.conversation.post(t, { text: 'book it', source: 'web', spoken: true })
    await waitFor(() => k.s.threads.eventsAfter(t, 0).some((e) => e.data.type === 'TOOL_CALL_START'))
    k.s.conversation.cutIn(t)
    await k.s.conversation.post(t, { text: 'for two', source: 'web', spoken: true })
    await idle(k, t)
    assert.equal(k.brain.stats.interrupts, 0)
    assert.deepEqual(k.brain.stats.steers, ['for two'])
    assert.equal(runs(t).length, 1)
    assert.ok(said(list(k, t).at(-1)!).includes('All done.'))
    // nothing goes any more: there is nothing to end, and what waits stays
    k.s.conversation.cutIn(t)
    assert.equal(k.brain.stats.interrupts, 0)
  } finally {
    await k.dispose()
  }
})

test('what they went on from before the brain saw it goes with what they say next, and only then', async () => {
  const k = makeServices({ brain: { readyDelayMs: 60 } })
  const { inputs } = k.brain.stats
  const goes = () => waitFor(() => k.s.threads.eventsAfter(t, 0).findLast((e) => String(e.data.type).startsWith('RUN_'))?.data.type === 'RUN_STARTED')
  let t = ''
  try {
    t = (await newAgent(k.s)).mainThreadId
    const says = (text: string) => k.s.conversation.post(t, { text, source: 'web', spoken: true })
    await says('the blue one')
    await goes()
    await says('no, the red one') // into the turn that isn't one yet
    await waitFor(() => k.brain.stats.steers.length === 1)
    assert.equal(k.s.conversation.cutIn(t), true)
    await idle(k, t)
    assert.equal(inputs.length, 0)
    await says('in large')
    await idle(k, t)
    assert.match(inputs[0].text, /the blue one[^]*the red one[^]*in large/)
    await says('thanks')
    await idle(k, t)
    assert.doesNotMatch(inputs[1].text, /the blue one/)

    // Stop is another thing: they don't want it
    await says('send it to Anna')
    await goes()
    await k.s.conversation.interrupt(t)
    await idle(k, t)
    await says('how is the weather')
    await idle(k, t)
    assert.equal(inputs.length, 3)
    assert.doesNotMatch(inputs[2].text, /Anna/)

    // also when they had just talked over it
    await says('send it to Bob')
    await goes()
    k.s.conversation.cutIn(t)
    await k.s.conversation.interrupt(t)
    await idle(k, t)
    await says('and tomorrow?')
    await idle(k, t)
    assert.doesNotMatch(inputs[3].text, /Bob/)
  } finally {
    await k.dispose()
  }
})

test('a turn that failed gives back what it had taken along, for the next try', async () => {
  let fails = true
  const k = makeServices({ brain: { readyDelayMs: 60, script: () => (fails ? [{ error: 'signed out', code: 'auth' }] : [{ say: 'Okay.' }]) } })
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    await k.s.conversation.post(t, { text: 'the blue one', source: 'web', spoken: true })
    await waitFor(() => k.s.conversation.cutIn(t))
    await idle(k, t)
    await k.s.conversation.post(t, { text: 'in large', source: 'web', spoken: true })
    await idle(k, t)
    fails = false
    k.s.conversation.retry(t)
    await idle(k, t)
    const { inputs } = k.brain.stats
    assert.equal(inputs.length, 2)
    for (const i of inputs) assert.match(i.text, /the blue one[^]*in large/)
  } finally {
    await k.dispose()
  }
})
