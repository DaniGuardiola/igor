// A call, moment by moment: who may speak, what is passed on, and what is said. No models, no audio.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pretendCall } from './testkit'

const STORY = 'The first train leaves at nine from the main station. The second one is an hour later and costs less. After that there is nothing until the evening. Shall I book the first one?'

/** asked something, and the answer is being read aloud */
async function answering(text = STORY) {
  const k = pretendCall()
  await k.say('when is the train?')
  await k.pass(1_500)
  k.chat.begin()
  k.chat.write('m1', text)
  k.chat.over()
  await k.pass(1_000)
  assert.equal(k.state(), 'speaking')
  k.got.length = 0
  return k
}

test('what they say goes to the assistant once they are done, and its answer is read sentence by sentence', async () => {
  const k = pretendCall()
  assert.equal(k.state(), 'listening')
  await k.say('when is the train?')
  assert.equal(k.state(), 'hearing')
  await k.pass(900)
  assert.deepEqual(k.chat.said, [], 'they may go on')
  await k.pass(300)
  assert.deepEqual(k.chat.said, [{ text: 'when is the train?' }])
  k.chat.begin()
  await k.pass(500)
  assert.equal(k.state(), 'thinking')
  k.chat.write('m1', 'At **nine**. From the [main station](https://x.com/y).')
  k.chat.over()
  await k.pass(300)
  assert.deepEqual(k.engine.spoke, ['At nine.', 'From the main station.'])
  assert.equal(k.state(), 'speaking')
  await k.pass(5_000)
  assert.equal(k.state(), 'listening')
})

test('a pause in the middle of a sentence is waited out, and both halves are one message', async () => {
  const k = pretendCall()
  await k.say('remind me to')
  await k.pass(1_500)
  await k.say('call the dentist.')
  await k.pass(1_200)
  assert.deepEqual(
    k.chat.said.map((s) => s.text),
    ['remind me to call the dentist.'],
  )
})

test('a microphone that stops sending in the middle of it doesn’t keep what they said', async () => {
  const k = pretendCall()
  await k.say('when is the train?')
  k.call.mic(Buffer.alloc(1024))
  await k.pass(1_000, () => {})
  assert.equal(k.state(), 'hearing')
  await k.pass(2_000, () => {})
  assert.deepEqual(k.chat.said, [{ text: 'when is the train?' }])
})

test('going on after it was passed on ends the answer to the first half', async () => {
  const k = pretendCall()
  await k.say('book a table.')
  await k.pass(1_100)
  k.chat.begin()
  await k.say('for four people.')
  await k.pass(1_100)
  assert.equal(k.chat.cuts, 1)
  assert.deepEqual(k.chat.said, [{ text: 'book a table.' }, { text: 'for four people.' }])
})

test('talking over the answer: quieter at once, quiet at the second word, and the assistant hears how far it got', async () => {
  const k = await answering()
  await k.pass(4_000)
  await k.say('no the second one please.')
  assert.deepEqual(k.types().slice(-2), ['duck', 'hush'], 'before they were done')
  await k.pass(1_200)
  const [, said] = k.chat.said
  assert.equal(said.text, 'no the second one please.')
  assert.match(said.context!, /^\[They talked over you\. Of your last answer they heard only: "The first train leaves at nine from the main station\. The second.*"\]$/)
  assert.doesNotMatch(said.context!, /evening/)
  assert.equal(k.chat.cuts, 0, 'nothing was going: there is nothing to end')
  await k.pass(10_000)
  assert.equal(k.engine.spoke.length, k.engine.spoke.filter((t) => !t.endsWith('evening.')).length + 1, 'and the rest was not said later')
})

test('a "yeah" or a cough over the voice changes nothing', async () => {
  for (const sound of ['yeah', 'mm-hmm', 'uh', '']) {
    const k = await answering()
    await k.say(sound)
    await k.pass(1_200)
    assert.deepEqual(k.types(), ['duck', 'duck'], sound)
    await k.pass(20_000)
    assert.equal(k.chat.said.length, 1, sound)
    assert.ok(!k.types().includes('hush'), sound)
    assert.equal(k.state(), 'listening')
  }
})

test('a "yeah" after the question is an answer', async () => {
  const k = await answering('Shall I book it?')
  await k.pass(3_000)
  await k.say('yeah')
  await k.pass(1_500)
  assert.deepEqual(k.chat.said[1], { text: 'yeah' })
})

test('its own voice in the microphone is nobody', async () => {
  const k = await answering()
  await k.pass(1_000)
  await k.say('leaves at nine from the main station')
  await k.pass(1_500)
  assert.equal(k.chat.said.length, 1)
  assert.deepEqual(k.types(), ['duck', 'duck'])
})

test('"stop" ends the talking and the work; "wait" only the talking', async () => {
  const k = pretendCall()
  await k.say('find me a flight.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'Let me look at what there is for you in the morning.')
  k.chat.tool('t1', 'websearch')
  await k.pass(700)
  await k.say('wait')
  await k.pass(1_000)
  assert.ok(k.types().includes('hush'))
  assert.equal(k.chat.stops, 0)
  assert.equal(k.chat.isGoing, true)
  await k.say('stop')
  await k.pass(800)
  assert.equal(k.chat.stops, 1)
  await k.pass(1_000)
  assert.equal(k.engine.spoke.at(-1), 'Okay, I’ve stopped.')
  assert.equal(k.chat.said.length, 1, 'neither is a message')
})

test('talking while it works lets it work: what it finds is still said', async () => {
  const k = pretendCall()
  await k.say('find me a flight.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'Let me look at what there is for you in the morning.')
  k.chat.tool('t1', 'websearch')
  await k.pass(600)
  await k.say('only direct ones please.')
  await k.pass(1_100)
  assert.equal(k.chat.said[1].text, 'only direct ones please.')
  assert.equal(k.chat.cuts, 0)
  k.chat.result('t1')
  k.chat.write('m2', 'There is one at ten.')
  k.chat.over()
  await k.pass(500)
  assert.equal(k.engine.spoke.at(-1), 'There is one at ten.')
})

test('it never works in silence: a line now and then, and always an end', async () => {
  const k = pretendCall()
  await k.say('find me a flight.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.tool('t1', 'websearch')
  await k.pass(700)
  assert.deepEqual(k.engine.spoke, [], 'it may still say so itself')
  await k.pass(300)
  assert.deepEqual(k.engine.spoke, ['Searching the web.'])
  await k.pass(17_000)
  assert.deepEqual(k.engine.spoke, ['Searching the web.', 'Still working on it.'])
  k.chat.result('t1')
  k.chat.over()
  await k.pass(300)
  assert.equal(k.engine.spoke.at(-1), 'That’s done.')
})

test('one that says what it does first is left alone, and one that says nothing for long isn’t', async () => {
  const k = pretendCall()
  await k.say('find me a flight.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'Let me look.')
  k.chat.tool('t1', 'websearch')
  await k.pass(10_000)
  assert.deepEqual(k.engine.spoke, ['Let me look.'])
  k.chat.result('t1')
  k.chat.write('m2', 'There is one at ten.')
  k.chat.over()
  await k.pass(5_000)
  await k.say('and what is the weather like there?')
  await k.pass(1_100)
  k.chat.begin('r2')
  await k.pass(3_500)
  assert.equal(k.engine.spoke.at(-1), 'There is one at ten.')
  await k.pass(1_000)
  assert.equal(k.engine.spoke.at(-1), 'One moment.')
})

test('an approval is asked for aloud, and waited for', async () => {
  const k = pretendCall()
  await k.say('send it.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.tool('t1', 'mail_send')
  k.chat.igor('igor.approval', { id: 'a1', status: 'pending', title: 'Send an email to Ana' })
  await k.pass(200)
  assert.equal(k.engine.spoke.at(-1), 'I need your OK for this: Send an email to Ana. It’s on the screen.')
  await k.pass(18_000)
  assert.equal(k.engine.spoke.at(-1), 'I’m waiting for your OK, on the screen.')
})

test('what it does on its own is not said, but what it sends them then is', async () => {
  const k = pretendCall()
  k.chat.begin('r9', { private: true })
  k.chat.write('m9', 'Nothing they need to know.')
  k.chat.igor('igor.sent', { role: 'assistant', runId: 'r9', parts: [{ type: 'text', text: 'Your parcel is here.' }] })
  k.chat.over()
  await k.pass(300)
  assert.deepEqual(k.engine.spoke, ['Your parcel is here.'])
})

test('a long answer is not read to the end, and a list of steps starts over', async () => {
  const k = await answering('This is a sentence that goes on for a little while so that it adds up. '.repeat(20))
  await k.pass(90_000)
  assert.equal(k.engine.spoke.at(-1), 'The rest is in the chat.')
  assert.ok(k.engine.spoke.length < 13)
})

test('with the button: heard only while it is held, and passed on when it is let go', async () => {
  const k = pretendCall({ hands: 'held' })
  await k.say('somebody else in the room.')
  await k.pass(2_000)
  assert.equal(k.state(), 'listening')
  k.call.talk(true)
  assert.equal(k.state(), 'hearing')
  await k.say('okay')
  k.call.talk(false)
  await k.pass(64)
  assert.deepEqual(k.chat.said, [{ text: 'okay' }])
})

test('it hangs up after ten quiet minutes, but not while something is being done', async () => {
  const k = pretendCall({ before: (chat) => (chat.isGoing = true) })
  await k.pass(12 * 60_000)
  assert.equal(k.ended(), null)
  k.chat.isGoing = false
  await k.pass(9.5 * 60_000)
  assert.equal(k.ended(), null)
  await k.pass(60_000)
  assert.equal(k.ended(), 'silence')
})
