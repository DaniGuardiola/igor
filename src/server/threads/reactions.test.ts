import { makeServices, newAgent, sleep, waitFor } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Message } from '@shared/types'
import { bus } from '../bus'
import { getDb, kvGet } from '../db'
import { ReactionError } from '../services'
import type { FakeStep, FakeTurn } from './fake-brain'

type Kit = ReturnType<typeof makeServices>

const runs = (threadId: string) => getDb().prepare('SELECT * FROM run WHERE thread_id = ? ORDER BY started_at, rowid').all(threadId) as any[]
const says = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
const emojis = (m: Message) => m.parts.flatMap((p) => (p.type === 'reaction' ? [p.emoji] : []))
const short = (m: Message) => `#${m.id.slice(0, 6)}`
const pending = (threadId: string) => kvGet<{ waiting: unknown[]; telling: unknown[] }>(`reactions.${threadId}`)

/** a chat where the assistant said something, with what its next turns do */
async function chat(next: (t: FakeTurn) => FakeStep[] = () => [{ say: 'Booked!' }], o: Parameters<typeof makeServices>[0] = {}) {
  const k = makeServices({ ...o, brain: { ...o.brain, script: (t) => (t.input.text.endsWith('\nhi') ? [{ say: 'Want me to **book** it?' }] : next(t)) } })
  const agent = await newAgent(k.s)
  const id = agent.mainThreadId
  await k.s.conversation.post(id, { text: 'hi', source: 'web' })
  await idle(k, id)
  return { k, agent, id, asked: last(k, id), react: (m: Message, emoji: string, on = true) => k.s.conversation.react(m.id, emoji, on, 'web'), input: () => k.brain.stats.inputs.at(-1)!.text }
}
const idle = (k: Kit, id: string) => waitFor(() => !k.s.conversation.isRunning(id), 3000, 'the turn')
const messages = (k: Kit, id: string) => k.s.threads.messages(id).messages.filter((m) => m.parts.length)
/** the last one they see: a turn's own message has only its steps and notes */
const last = (k: Kit, id: string) => messages(k, id).findLast((m) => m.parts.some((p) => (p.type === 'text' && !p.private) || p.type === 'file'))!

function runEvents(threadId: string) {
  const seen: any[] = []
  const off = bus.onThread(threadId, (e) => void (e.data.name === 'igor.run' && seen.push(e.data.value)))
  return { seen, off }
}

test('👍 on what it just asked is the answer: a turn of the owner’s, quiet until it says something', async () => {
  const { k, id, asked, react, input } = await chat()
  const { seen, off } = runEvents(id)
  try {
    const after = react(asked, '👍')
    assert.equal(k.s.threads.get(id)!.quiet, true)
    assert.deepEqual(emojis(after), ['👍'])
    await idle(k, id)
    assert.match(input(), new RegExp(`^\\[web · [^#]*\\]\\nreacted 👍 to your message ${short(asked)}: "Want me to book it\\?"$`))
    assert.deepEqual(
      seen.map((v) => [v.status, v.quiet, v.private]),
      [
        ['running', true, undefined],
        ['running', undefined, undefined],
        ['done', undefined, undefined],
      ],
    )
    assert.equal(k.s.threads.get(id)!.quiet, false)
    assert.equal(runs(id).at(-1).trigger, 'web')
    assert.deepEqual(
      k.outbound.map((o) => [o.kind, says(o.message)]),
      [
        ['reply', 'Want me to **book** it?'],
        ['reply', 'Booked!'],
      ],
      'it reaches them like any answer',
    )
    assert.equal(says(last(k, id)), 'Booked!')
    assert.equal(pending(id), null, 'it was told')
  } finally {
    off()
    await k.dispose()
  }
})

test('approvals count as in a turn of the owner’s, also from Matrix', async () => {
  const seen: unknown[] = []
  const { k, id, asked } = await chat((t) => (seen.push([t.ctx.trigger, t.ctx.userInitiated]), []))
  try {
    const before = messages(k, id).length
    k.s.conversation.react(asked.id, '✔', true, 'matrix')
    await idle(k, id)
    assert.deepEqual(seen, [['matrix', true]])
    assert.deepEqual(emojis(k.s.threads.findMessage(asked.id)!), ['✔️'])
    assert.equal(k.outbound.length, 1, 'it had nothing to say, and that’s that')
    assert.equal(messages(k, id).length, before)
    assert.equal(last(k, id).id, asked.id)
  } finally {
    await k.dispose()
  }
})

test('what isn’t an answer waits for the next turn, whoever starts it', async () => {
  const { k, id, asked, react, input } = await chat((t) => [t.ctx.userInitiated ? { say: 'Booked!' } : { text: 'Nothing to tell.' }])
  try {
    react(asked, '❤')
    await sleep(40)
    assert.equal(k.brain.stats.inputs.length, 1)
    await k.s.conversation.post(id, { text: '', context: 'Helper finished.', source: 'system' })
    await idle(k, id)
    assert.match(
      k.brain.stats.inputs[1].text,
      new RegExp(`^\\[igor · the user's reactions since your last turn\\]\\nreacted ❤️ to your message ${short(asked)}: ".*"\\n\\n\\[igor · [^\\]]*\\]\\nHelper finished\\.$`),
    )
    assert.equal(k.outbound.length, 1, 'it’s still not a turn of theirs')
    await k.s.conversation.post(id, { text: 'and now?', source: 'web' })
    await idle(k, id)
    assert.doesNotMatch(input(), /reacted/, 'told once')
  } finally {
    await k.dispose()
  }
})

test('an answer to something from before they wrote again waits, too', async () => {
  const { k, id, asked, react, input } = await chat((t) => [{ say: t.input.text.includes('never mind') ? 'Fine.' : 'Hm.' }])
  try {
    await k.s.conversation.post(id, { text: 'never mind', source: 'web' })
    await idle(k, id)
    react(asked, '👎')
    await sleep(40)
    assert.equal(k.brain.stats.inputs.length, 2)
    await k.s.conversation.post(id, { text: 'so', source: 'web' })
    await idle(k, id)
    assert.match(input(), /^\[web · [^\]]*\]\nreacted 👎 to [^\n]*\n\n\[web · [^\]]*\]\nso$/)
  } finally {
    await k.dispose()
  }
})

test('taken back before it was told: nothing to tell. After: that', async () => {
  const { k, id, asked, react, input } = await chat()
  try {
    react(asked, '😂')
    react(asked, '😂')
    assert.deepEqual(emojis(react(asked, '😂', false)), [])
    react(asked, '😂', false)
    await k.s.conversation.post(id, { text: 'one', source: 'web' })
    await idle(k, id)
    assert.doesNotMatch(input(), /react|took back/)

    react(asked, '🎉')
    await k.s.conversation.post(id, { text: 'two', source: 'web' })
    await idle(k, id)
    assert.match(input(), /reacted 🎉/)
    react(asked, '🎉', false)
    await k.s.conversation.post(id, { text: 'three', source: 'web' })
    await idle(k, id)
    assert.match(input(), new RegExp(`took back their 🎉 on your message ${short(asked)}: `))
  } finally {
    await k.dispose()
  }
})

test('👍, taken back, and 👍 again: one turn while it opens, none when it knew already', async () => {
  const { k, id, asked, react, input } = await chat(undefined, { brain: { openDelayMs: 60 }, conversation: { idleCloseMs: 1 } })
  try {
    await waitFor(() => k.conversation.openSessions() === 0)
    react(asked, '👍')
    react(asked, '👍', false)
    react(asked, '👍')
    await idle(k, id)
    assert.equal(k.brain.stats.inputs.length, 2)
    assert.equal(input().match(/reacted 👍/g)?.length, 1)

    // it knows of the 👍: off and on again is no news, and the undone one started nothing
    const now = last(k, id)
    react(asked, '👍', false)
    react(asked, '👍')
    await sleep(40)
    assert.equal(k.brain.stats.inputs.length, 2)
    assert.equal(pending(id), null)

    // taken back while its turn opens: there's nothing to say, and nothing is asked
    const before = runs(id).length
    await waitFor(() => k.conversation.openSessions() === 0)
    react(now, '✅')
    react(now, '✅', false)
    await idle(k, id)
    assert.equal(k.brain.stats.inputs.length, 2)
    assert.equal(runs(id).length, before + 1)
    assert.equal(runs(id).at(-1).status, 'done')
    assert.equal(k.s.threads.messages(id).messages.at(-1)!.parts.length, 0)
  } finally {
    await k.dispose()
  }
})

test('two quick answers on two messages', async () => {
  const { k, id, asked, react } = await chat(() => [{ wait: 60 }, { say: 'ok' }])
  try {
    const also = k.s.conversation.deliver(id, { role: 'assistant', parts: [{ type: 'text', text: 'And the train?' }], source: 'schedule' })
    react(asked, '👍')
    react(also, '❌')
    await idle(k, id)
    const told = k.brain.stats.inputs
      .slice(1)
      .map((i) => i.text)
      .join('\n')
    assert.equal(told.match(/reacted 👍/g)?.length, 1)
    assert.equal(told.match(/reacted ❌ to your message #\S+: "And the train\?"/g)?.length, 1)
    assert.ok(runs(id).every((r) => r.status === 'done'))
  } finally {
    await k.dispose()
  }
})

test('a reaction and a message that wait together: the message’s turn, and not a quiet one', async () => {
  const { k, id, asked, react, input } = await chat(() => [{ say: 'ok' }], { brain: { openDelayMs: 60 }, conversation: { idleCloseMs: 1 } })
  const { seen, off } = runEvents(id)
  try {
    await waitFor(() => k.conversation.openSessions() === 0)
    react(asked, '👍')
    await k.s.conversation.post(id, { text: 'for two', source: 'web' })
    await idle(k, id)
    assert.equal(k.brain.stats.inputs.length, 2)
    assert.match(input(), /^\[web · [^#]*\]\nreacted 👍 to [^\n]*\n\n\[web · [^\]]*#[^\]]*\]\nfor two$/)
    assert.deepEqual(
      seen.map((v) => [v.status, !!v.quiet]),
      [
        ['running', true],
        ['running', false],
        ['done', false],
      ],
    )
  } finally {
    off()
    await k.dispose()
  }
})

/** a turn that asks something on the way, and what the owner's 👍 on that comes to */
async function asks() {
  const c = await chat((t) => (t.input.text.endsWith('go') ? [{ say: 'Window seat?' }, { wait: 150 }, { say: 'Looking.' }] : [{ say: 'Window it is.' }]), {
    brain: { answerSteers: false },
  })
  await c.k.s.conversation.post(c.id, { text: 'go', source: 'web' })
  await waitFor(() => says(last(c.k, c.id)) === 'Window seat?')
  c.react(last(c.k, c.id), '👍')
  return c
}
const YES = /reacted 👍 to your message #\S+: "Window seat\?"/g

test('an answer to what it sent while it goes on: its own turn, right after', async () => {
  const { k, id, input } = await asks()
  try {
    await waitFor(() => says(last(k, id)) === 'Window it is.')
    assert.equal(input().match(YES)?.length, 1)
  } finally {
    await k.dispose()
  }
})

test('… and when they write something after it, both go into the turn, in that order', async () => {
  const { k, id } = await asks()
  try {
    await k.s.conversation.post(id, { text: 'and an aisle for Ana', source: 'web' })
    await idle(k, id)
    assert.match(k.brain.stats.steerInputs[0]!.text, /^\[web · [^#]*\]\nreacted 👍 to [^\n]*\n\n\[web · [^\]]*\]\nand an aisle for Ana$/)
    assert.equal(k.brain.stats.inputs.length, 2, 'no turn of its own any more')
    assert.equal(pending(id), null)
  } finally {
    await k.dispose()
  }
})

test('… and when the turn doesn’t take that: the next one does, once', async () => {
  const { k, id, input } = await asks()
  try {
    k.brain.o.rejectSteer = true
    await k.s.conversation.post(id, { text: 'and an aisle for Ana', source: 'web' })
    await waitFor(() => k.brain.stats.inputs.length === 3)
    await idle(k, id)
    assert.equal(input().match(YES)?.length, 1)
    assert.match(input(), /and an aisle for Ana$/)
    assert.equal(pending(id), null)
  } finally {
    await k.dispose()
  }
})

test('… and when they stop the turn: nothing starts, and the next one hears of it', async () => {
  const { k, id, input } = await asks()
  try {
    await k.s.conversation.interrupt(id)
    await idle(k, id)
    await sleep(40)
    assert.equal(k.brain.stats.inputs.length, 2)
    await k.s.conversation.post(id, { text: 'so', source: 'web' })
    await idle(k, id)
    assert.equal(input().match(YES)?.length, 1)
  } finally {
    await k.dispose()
  }
})

const TWO_THINGS = (t: FakeTurn): FakeStep[] => (t.input.text.endsWith('go') ? [{ say: 'Done.' }, { tool: 'get_time' }, { say: 'The other?' }] : [])

test('a turn that says several things: each is a message, and gets its own', async () => {
  const { k, id, react, input } = await chat(TWO_THINGS)
  try {
    await k.s.conversation.post(id, { text: 'go', source: 'web' })
    await idle(k, id)
    const [done, other] = ['Done.', 'The other?'].map((text) => messages(k, id).find((m) => says(m) === text)!)
    react(done, '❤️')
    react(other, '👍')
    assert.deepEqual(
      [done, other].map((m) => emojis(k.s.threads.findMessage(m.id)!)),
      [['❤️'], ['👍']],
    )
    await idle(k, id)
    assert.match(input(), new RegExp(`reacted ❤️ to your message ${short(done)}: "Done\\."\\nreacted 👍 to your message ${short(other)}: "The other\\?"$`))
    await k.s.conversation.post(id, { text: 'this', source: 'web', replyTo: { id: done.id } })
    await idle(k, id)
    assert.match(input(), new RegExp(`\\[answers your message ${short(done)}: "Done\\."\\]\\nthis$`))
  } finally {
    await k.dispose()
  }
})

test('a message with several texts, as in a task’s chat: the one that’s meant gets it, or else the last', async () => {
  const { k, agent, react, input } = await chat(TWO_THINGS)
  try {
    const id = await k.s.conversation.startTask(agent.id, { title: 'Tickets', task: 'Get the tickets', from: { kind: 'schedule', id: null } })
    await idle(k, id)
    await k.s.conversation.post(id, { text: 'go', source: 'web' })
    await idle(k, id)
    const said = last(k, id)
    k.s.conversation.react(said.id, '❤️', true, 'web', 0)
    assert.deepEqual(
      react(said, '👍').parts.flatMap((p) => (p.type === 'reaction' ? [[p.emoji, p.part]] : [])),
      [
        ['❤️', 0],
        ['👍', 2],
      ],
    )
    await idle(k, id)
    assert.match(input(), /reacted ❤️ to your message #\S+: "Done\."\nreacted 👍 to your message #\S+: "The other\?"$/)
    await k.s.conversation.post(id, { text: 'this', source: 'web', replyTo: { id: said.id, part: 0 } })
    assert.partialDeepStrictEqual(last(k, id).parts[0], { type: 'reply', messageId: said.id, part: 0, text: 'Done.' })
    await idle(k, id)
    assert.match(input(), /\[answers your message #\S+: "Done\."\]\nthis$/)
  } finally {
    await k.dispose()
  }
})

test('“Try again” after they gave the computer back: that, and not the 👍 from before', async () => {
  let fails = true
  const { k, id, asked, react, input } = await chat((t) => (t.input.text.includes('gave it back') ? (fails ? [{ error: 'boom' }] : [{ say: 'Booked!' }]) : []))
  try {
    react(asked, '👍')
    await idle(k, id)
    await k.s.conversation.post(id, { text: '', context: 'Sam gave it back.', source: 'takeover' })
    await idle(k, id)
    fails = false
    k.s.conversation.retry(id)
    await idle(k, id)
    assert.match(input(), /gave it back/)
    assert.equal(says(last(k, id)), 'Booked!')
  } finally {
    await k.dispose()
  }
})

test('into a turn that goes on without them and still opens: it’s theirs then, quietly', async () => {
  const { k, id, asked, react } = await chat(() => [{ say: 'All done.' }], { brain: { openDelayMs: 60 }, conversation: { idleCloseMs: 1 } })
  const { seen, off } = runEvents(id)
  try {
    await waitFor(() => k.conversation.openSessions() === 0)
    await k.s.conversation.post(id, { text: '', context: 'Helper finished.', source: 'system' })
    await waitFor(() => seen.length === 1)
    react(asked, '👍')
    await idle(k, id)
    assert.deepEqual(
      seen.map((v) => [v.status, !!v.private, !!v.quiet]),
      [
        ['running', true, false],
        ['running', false, true],
        ['running', false, false],
        ['done', false, false],
      ],
    )
    const { kind, message } = k.outbound.at(-1)!
    assert.deepEqual([kind, says(message)], ['reply', 'All done.'])
  } finally {
    off()
    await k.dispose()
  }
})

test('a turn that fails doesn’t lose it, and “Try again” works', async () => {
  let fails = true
  const { k, id, asked, react, input } = await chat(() => (fails ? [{ error: 'boom' }] : [{ say: 'Booked!' }]))
  try {
    react(asked, '👍')
    await idle(k, id)
    const problem = last(k, id)
    assert.equal(problem.role, 'system')
    assert.partialDeepStrictEqual(problem.parts[0], { problem: true, retry: id })
    assert.equal(pending(id)!.waiting.length, 1)
    fails = false
    k.s.conversation.retry(id)
    await idle(k, id)
    assert.match(input(), /reacted 👍/)
    assert.equal(says(last(k, id)), 'Booked!')
    assert.throws(() => k.s.conversation.retry(id), /nothing to try again/)
  } finally {
    await k.dispose()
  }
})

test('what waits survives a restart; so does an answer no turn had taken', async () => {
  const { k, id, asked, react } = await chat(() => [{ wait: 5000 }])
  react(asked, '🙏')
  react(asked, '👍')
  await waitFor(() => k.brain.stats.active === 1)
  react(asked, '👌')
  await k.dispose()
  const k2 = makeServices()
  try {
    await waitFor(() => k2.brain.stats.inputs.length === 1)
    await idle(k2, id)
    // the turn that was cut off had been told of the first two: it didn't finish, so they're told again
    assert.deepEqual(k2.brain.stats.inputs[0].text.match(/reacted \S+/g), ['reacted 🙏', 'reacted 👍', 'reacted 👌'])
    assert.equal(pending(id), null)
  } finally {
    await k2.dispose()
  }
})

test('stopped is heard: it isn’t told again', async () => {
  const { k, id, asked, react } = await chat(() => [{ wait: 5000 }])
  try {
    react(asked, '👍')
    await waitFor(() => k.brain.stats.active === 1)
    await k.s.conversation.interrupt(id)
    await idle(k, id)
    assert.equal(pending(id), null)
  } finally {
    await k.dispose()
  }
})

test('the hello can be answered with one, and reacting means it was read', async () => {
  const k = makeServices({ brain: { script: (t) => [{ say: t.input.text.includes('reacted') ? 'Great.' : 'Hi! Shall we start?' }] } })
  try {
    const agent = await newAgent(k.s)
    const id = agent.mainThreadId
    k.s.conversation.kickoff(id, 'Say hello.')
    await idle(k, id)
    const hello = last(k, id)
    assert.equal(k.s.threads.get(id)!.unread, 1)
    k.s.conversation.react(hello.id, '👍🏽', true, 'web')
    assert.equal(k.s.threads.get(id)!.unread, 0)
    await idle(k, id)
    assert.equal(says(last(k, id)), 'Great.')
  } finally {
    await k.dispose()
  }
})

test('only one emoji, only on what an assistant said, and not without end', async () => {
  const { k, id, asked, react } = await chat()
  try {
    const mine = k.s.threads.messages(id).messages[0]
    assert.throws(() => react(mine, '❤️'), ReactionError)
    for (const x of ['', 'a', '👍👍']) assert.throws(() => react(asked, x), ReactionError, x)
    assert.throws(() => k.s.conversation.react('nobody', '👍', true, 'web'), ReactionError)
    const many = ['❤️', '😂', '😮', '😢', '🙏', '🎉', '🔥', '🤔', '👀', '💯', '🥳', '😎']
    many.forEach((e) => react(asked, e))
    assert.throws(() => react(asked, '🤝'), /enough/)
    assert.deepEqual(emojis(react(asked, '❤')), many, 'the same one again is nothing new')
  } finally {
    await k.dispose()
  }
})

test('an assistant that goes takes it along', async () => {
  const { k, agent, id, asked, react } = await chat()
  try {
    react(asked, '❤️')
    assert.ok(pending(id))
    getDb().prepare("INSERT INTO channel_event (event_id, message_id) VALUES ('$1', ?)").run(asked.id)
    await k.s.agents.remove(agent.id)
    assert.equal(pending(id), null)
    assert.equal(getDb().prepare('SELECT 1 FROM channel_event').get(), undefined)
  } finally {
    await k.dispose()
  }
})

// ── replies ─────────────────────────────────────────────────────────────────

test('a reply names the message it answers: for the chat, and for the model with more of it', async () => {
  const long = `Want me to book it?\n\n- one\n- ${'two '.repeat(120)}`
  const { k, id, input } = await chat(() => [{ say: 'ok' }])
  try {
    const asked = k.s.conversation.deliver(id, {
      role: 'assistant',
      parts: [
        { type: 'thinking', text: 'hm' },
        { type: 'text', text: long },
      ],
      source: 'web',
    })
    const yes = await k.s.conversation.post(id, { text: 'yes please', source: 'matrix', replyTo: { id: asked.id } })
    const reply = yes.parts[0]
    assert.ok(reply.type === 'reply' && reply.text.length === 200 && reply.text.startsWith('Want me to book it? one two two') && reply.text.endsWith('…'))
    assert.deepEqual([reply.messageId, reply.mine, yes.parts.length], [asked.id, false, 2])
    await idle(k, id)
    const [head, answers, text, ...rest] = input().split('\n')
    assert.match(head, new RegExp(`^\\[matrix · .* · ${short(yes)}\\]$`))
    assert.ok(answers.startsWith(`[answers your message ${short(asked)}: "Want me to book it? one two`) && answers.endsWith('…"]') && answers.length > 480, answers)
    assert.deepEqual([text, rest], ['yes please', []])

    // one of their own
    const again = await k.s.conversation.post(id, { text: 'well?', source: 'web', replyTo: { id: yes.id } })
    assert.deepEqual(again.parts[0], { type: 'reply', messageId: yes.id, mine: true, text: 'yes please' })
    await idle(k, id)
    assert.match(input(), /\n\[answers their own message #\S+: "yes please"\]\nwell\?$/)
  } finally {
    await k.dispose()
  }
})

test('a reply to what isn’t in this chat goes without; what can’t be seen can’t be answered', async () => {
  const { k, id } = await chat()
  try {
    const other = await newAgent(k.s)
    const elsewhere = k.s.conversation.deliver(other.mainThreadId, { role: 'assistant', parts: [{ type: 'text', text: 'secret' }], source: 'web' })
    const note = k.s.conversation.deliver(id, { role: 'assistant', parts: [{ type: 'text', text: 'to myself', private: true }], source: 'web' })
    const file = k.s.conversation.deliver(id, { role: 'assistant', parts: [{ type: 'file', fileId: 'f', name: 'plan.pdf', mime: 'application/pdf', size: 1 }], source: 'web' })
    const post = async (to: string) => (await k.s.conversation.post(id, { text: 'hm', source: 'web', replyTo: { id: to } })).parts
    for (const to of [elsewhere.id, note.id, 'nobody']) assert.deepEqual(await post(to), [{ type: 'text', text: 'hm' }])
    assert.partialDeepStrictEqual((await post(file.id))[0], { type: 'reply', text: 'plan.pdf' })
    await assert.rejects(k.s.conversation.post(id, { text: ' ', source: 'web', replyTo: { id: file.id } }), /empty/)
  } finally {
    await k.dispose()
  }
})

test('several messages answered one by one: each goes out once, where it was sent, and nothing after', async () => {
  let first = ''
  const { k, id } = await chat((t) => {
    if (!t.input.text.endsWith('two?')) return [{ wait: 80 }, { tool: 'send_to_user', args: { text: 'Yes to one.', reply_to: first } }]
    return []
  })
  try {
    const one = await k.s.conversation.post(id, { text: 'one?', source: 'matrix', externalId: '$one' })
    first = short(one)
    await idle(k, id)
    await sleep(40)
    assert.deepEqual(
      k.outbound.slice(1).map((o) => [o.kind, o.message.parts[0].type, says(o.message)]),
      // it's the last they wrote: a mark of what it answers would say nothing
      [['reply', 'text', 'Yes to one.']],
    )
    assert.equal(runs(id).length, 2, 'and no reminder')
  } finally {
    await k.dispose()
  }
})
