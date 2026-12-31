// A call, moment by moment: who may speak, what is passed on, and what is said. No models, no audio.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { goOnAt } from './call'
import { downMs } from './engine'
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
  const [[from, to]] = Object.values(k.chat.gaps)[0]
  assert.ok(from > 'Thefirsttrainleavesatninefromthemainstation.'.length && to === Infinity, `${from}: in the second sentence, and nothing after it`)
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

test('an answer is said although its message is called what the one before was', async () => {
  const k = await answering('Fine, thanks. '.repeat(3))
  k.chat.over()
  await k.pass(3_000)
  await k.say('what day is it today?')
  await k.pass(1_100)
  k.chat.begin('r2')
  k.chat.write('m1', 'It’s Sunday.')
  k.chat.over()
  await k.pass(1_000)
  assert.equal(k.engine.spoke.at(-1), 'It’s Sunday.')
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
  const { length } = k.engine.spoke
  await k.pass(10_000)
  assert.equal(k.engine.spoke.length, length, 'once is enough for now')
  await k.pass(14_000)
  assert.equal(k.engine.spoke.at(-1), 'I’m waiting for your OK, on the screen.')
})

/** they asked for a table, and it's being seen to in the chat */
async function handedOver() {
  const k = pretendCall()
  await k.say('book me a table.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'I’m on it.')
  k.chat.tool('t1', 'hand_over')
  k.chat.works('running')
  k.chat.over()
  await k.pass(1_500)
  assert.deepEqual(k.engine.spoke, ['I’m on it.'], 'and not that it’s done')
  return k
}
const about = (k: ReturnType<typeof pretendCall>) => (k.got.findLast((m) => m.type === 'state') as { doing: string | null }).doing

test('handing something over, or stopping it, without a word: igor says which', async () => {
  for (const [args, line] of [
    ['{"title": "Book a table", "brief": "At Nopi."}', 'I’m on it.'],
    ['{"stop": true}', 'Okay, I’ve stopped.'],
  ]) {
    const k = pretendCall()
    await k.say('about that table.')
    await k.pass(1_100)
    k.chat.begin()
    k.chat.tool('t1', 'hand_over')
    for (const delta of args.match(/.{1,6}/g)!) k.chat.emit({ type: 'TOOL_CALL_ARGS', toolCallId: 't1', delta })
    k.chat.result('t1')
    k.chat.over()
    await k.pass(1_500)
    assert.deepEqual(k.engine.spoke, [line])
  }
})

test('what comes of what was handed over is said when it’s there, and they can talk about something else meanwhile', async () => {
  const k = await handedOver()
  assert.equal(k.state(), 'listening')
  assert.equal(about(k), 'Working on it')
  k.chat.work({ type: 'TOOL_CALL_START', toolCallId: 'w', toolCallName: 'mcp__igor__websearch' })
  assert.equal(about(k), 'Searching the web')
  await k.say('and how are you?')
  await k.pass(1_100)
  k.chat.begin('r2')
  // the result comes in the middle of the answer
  k.chat.tells('Your table is booked.')
  k.chat.write('m2', 'Doing well, thanks.')
  k.chat.over()
  k.chat.works('done')
  await k.pass(3_000)
  assert.deepEqual(k.engine.spoke.slice(1), ['Doing well, thanks.', 'Your table is booked.'])
  assert.equal(about(k), null)
  assert.deepEqual(k.chat.puts, [], 'they heard it')
  k.call.end('hung-up')
  assert.deepEqual([k.left().unheard, k.left().heard], [[], null])
})

test('a result that comes while they speak waits, and the assistant knows that it does', async () => {
  const k = await handedOver()
  const speaking = k.say('by the way what day is it today?')
  for (let i = 0; i < 500; i++) await Promise.resolve()
  assert.equal(k.state(), 'hearing')
  k.chat.tells('Your table is booked.')
  k.chat.works('done')
  await speaking
  await k.pass(1_100)
  assert.match(k.chat.said[1].context!, /haven't been told this yet[^]*"Your table is booked\."/)
  k.chat.begin('r2')
  k.chat.write('m2', 'It’s Sunday.')
  k.chat.over()
  await k.pass(3_000)
  assert.deepEqual(k.engine.spoke.slice(1), ['It’s Sunday.', 'Your table is booked.'])
})

test('a result they talked over, or hung up on, is left for the chat; the assistant can still tell it', async () => {
  const k = await handedOver()
  k.chat.tells('Your table is booked for four people, at eight, outside, under your own name.', 'n1')
  k.chat.works('done')
  await k.pass(600)
  k.call.end('hung-up')
  assert.deepEqual(k.left().unheard, ['n1'])
  assert.equal(k.chat.gaps.n1.length, 1, 'whoever reads it sees that')

  const over = await handedOver()
  over.chat.tells('Your table is booked for four people, at eight, outside, under your own name.', 'n1')
  over.chat.works('done')
  await over.pass(600)
  await over.say('wait hold on what about friday?')
  await over.pass(1_100)
  assert.match(over.chat.said[1].context!, /they heard only: "I’m on it\. Your table is booked"/)
  over.call.end('hung-up')
  assert.deepEqual(over.left().unheard, [], 'it was told that they didn’t hear it')
})

test('what came while the models loaded is said once, also when they talk over it', async () => {
  const early = { id: 'e1', role: 'assistant', runId: null, source: 'call', parts: [{ type: 'text', text: 'Riley says the garage on Mill Lane is the closest. It is six dollars.' }] }
  const k = pretendCall({ waiting: [early as never] })
  k.chat.stored.set('e1', early)
  await k.pass(1_500)
  await k.say('okay thanks i know that one.')
  await k.pass(1_200)
  assert.ok(k.chat.gaps.e1)
  assert.doesNotMatch(k.chat.said[0].context!, /haven't been told/)
  k.chat.begin()
  k.chat.write('m1', 'Good.')
  k.chat.over()
  await k.pass(10_000)
  assert.equal(k.engine.spoke.filter((t) => t.startsWith('Riley')).length, 1)
})

test('hung up on: what still waited, and what its turn writes after that, they didn’t hear', async () => {
  const k = pretendCall()
  await k.say('when is my meeting?')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'Let me look.')
  k.chat.tool('t1', 'calendar')
  await k.pass(5_000)
  await k.say('and')
  k.chat.tells('The flight is booked.', 'n9')
  k.call.end('hung-up')
  assert.deepEqual(k.chat.gaps.r1, [['Letmelook.'.length, Infinity]])
  assert.deepEqual(k.chat.gaps.n9, [[0, Infinity]])
})

test('a line that is broken holds results back until they’re there again', async () => {
  const k = await handedOver()
  k.call.away()
  k.drop()
  k.chat.tells('Your table is booked.', 'n1')
  k.chat.works('done')
  await k.pass(2_000)
  assert.equal(k.engine.spoke.length, 1)
  k.call.back(k.device, 'free')
  await k.pass(3_000)
  assert.equal(k.engine.spoke.at(-1), 'Your table is booked.')
  k.call.end('hung-up')
  assert.deepEqual(k.left().unheard, [])

  const gone = await handedOver()
  gone.call.away()
  gone.chat.tells('Your table is booked.', 'n2')
  await gone.pass(2_000)
  gone.call.end('hung-up')
  assert.deepEqual(gone.left().unheard, ['n2'])
})

test('work never ends in silence, and "stop" ends it', async () => {
  for (const [did, status, words] of [
    ['get_time', 'done', 'That’s done.'],
    ['send_to_user', 'done', 'That’s done. It’s in the chat.'],
    ['get_time', 'error', 'Something went wrong. What it was is in the chat.'],
  ]) {
    const k = await handedOver()
    k.chat.work({ type: 'TOOL_CALL_START', toolCallId: 'w', toolCallName: `mcp__igor__${did}` })
    await k.pass(16_000)
    assert.equal(k.engine.spoke.at(-1), 'Still working on it.')
    k.chat.works(status)
    await k.pass(500)
    assert.equal(k.engine.spoke.at(-1), words)
  }
  const k = await handedOver()
  const { length } = k.engine.spoke
  k.chat.works('interrupted')
  await k.pass(20_000)
  assert.equal(k.engine.spoke.length, length, 'who stopped it says so')
})

test('"stop" with work going on: quiet at once, the work goes on, and the assistant decides what it was about', async () => {
  const k = await handedOver()
  await k.say('okay let us stop this call.')
  await k.pass(1_100)
  k.chat.begin('r2')
  k.chat.write('m2', STORY)
  k.chat.over()
  await k.pass(1_000)
  await k.say('stop')
  await k.pass(1_500)
  assert.ok(k.types().includes('hush'))
  assert.equal(k.chat.stops, 0)
  assert.equal(k.chat.said.at(-1)!.text, 'stop')
  assert.match(k.chat.said.at(-1)!.context!, /What you handed over still goes on/)
  assert.ok(!k.engine.spoke.includes('Okay, I’ve stopped.'))
  assert.equal(about(k), 'Working on it')
  k.chat.works('done')
  await k.pass(10_000)
  assert.equal(k.engine.spoke.at(-1), 'That’s done.', 'and what comes of it is told')
})

test('the Stop button: it ends a look, and leaves alone what was handed over or is just being', async () => {
  const k = await handedOver()
  await k.say('what time is the train?')
  await k.pass(1_100)
  k.chat.begin('r2')
  k.chat.tool('t2', 'websearch')
  k.call.stop()
  await k.pass(1_000)
  assert.equal(k.chat.stops, 1)
  assert.ok(!k.engine.spoke.includes('Okay, I’ve stopped.'), 'that would sound as if all of it had')
  assert.equal(about(k), 'Working on it')

  const during = pretendCall()
  await during.say('book a table.')
  await during.pass(1_100)
  during.chat.begin()
  during.chat.write('m1', 'I’m on it.')
  during.chat.tool('t1', 'hand_over')
  during.call.stop()
  assert.equal(during.chat.stops, 0)
  during.chat.result('t1')
  during.chat.write('m2', 'I will tell you when it is there.')
  assert.equal(during.chat.stops, 1, 'only once that is through')
  during.chat.over()
  await during.pass(3_000)
  assert.ok(!during.engine.spoke.some((t) => /when it is there/.test(t)))
})

/** They asked for the end of the call, and the assistant does that. */
async function leaving(goodbye = 'Bye, talk to you soon.') {
  const k = pretendCall()
  await k.say('let us end the call.')
  await k.pass(1_100)
  k.chat.begin()
  if (goodbye) k.chat.write('m1', goodbye)
  k.chat.tool('t1', 'hang_up')
  k.chat.result('t1')
  k.chat.over()
  return k
}

test('asked to hang up, it does, once its goodbye was heard', async () => {
  const k = await leaving()
  await k.pass(1_000)
  assert.equal(k.ended(), null, 'not in the middle of it')
  await k.pass(2_000)
  assert.equal(k.ended(), 'hung-up')
  assert.deepEqual(k.engine.spoke, ['Bye, talk to you soon.'])
  assert.deepEqual([k.left().heard, k.left().unheard, k.chat.stops], [null, [], 0])

  const silent = await leaving('')
  await silent.pass(3_000)
  assert.deepEqual([silent.engine.spoke, silent.ended()], [['Bye.'], 'hung-up'])
})

test('a "bye" said back doesn’t keep the call open, or make it say goodbye again; anything else does', async () => {
  for (const words of ['bye bye', 'stop', 'okay']) {
    const k = await leaving()
    await k.pass(500)
    await k.say(words)
    await k.pass(3_000)
    assert.deepEqual([k.ended(), k.chat.said.length], ['hung-up', 1], words)
    assert.equal(k.left().heard, null)
  }
  const held = await leaving()
  await held.pass(500)
  await held.say('hold on')
  await held.pass(8_000)
  assert.deepEqual([held.ended(), held.chat.said.length], [null, 1])

  const k = await leaving()
  await k.pass(500)
  await k.say('oh wait what time is my train?')
  await k.pass(5_000)
  assert.equal(k.ended(), null)
  assert.equal(k.chat.said.length, 2)
  k.chat.begin('r2')
  k.chat.write('m2', 'At nine.')
  k.chat.over()
  await k.pass(5_000)
  assert.deepEqual([k.ended(), k.engine.spoke.at(-1)], [null, 'At nine.'])
})

/** It says goodbye, hands something over, and only then, a step later, hangs up. */
async function almostLeaving() {
  const k = pretendCall()
  await k.say('book it and let us end the call.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'I will book that. Bye, talk to you soon.')
  k.chat.tool('t1', 'hand_over')
  k.chat.result('t1')
  await k.pass(500)
  return k
}
const hangsUp = (k: ReturnType<typeof pretendCall>) => {
  k.chat.tool('t2', 'hang_up')
  k.chat.result('t2')
  k.chat.over()
}

test('what they say before the call is hung up counts, too: "hold on" and a question keep it open, a goodbye doesn’t', async () => {
  const held = await almostLeaving()
  await held.say('hold on')
  await held.pass(700)
  hangsUp(held)
  await held.pass(8_000)
  assert.equal(held.ended(), null)
  await held.say('make it four people.')
  await held.pass(1_100)
  assert.match(held.chat.said.at(-1)!.context!, /You haven’t hung up/)

  const asked = await almostLeaving()
  await asked.say('what time is my train?')
  await asked.pass(1_100)
  hangsUp(asked)
  await asked.pass(8_000)
  assert.equal(asked.ended(), null, 'it was written without knowing of the question')

  for (const wait of [600, 1_600]) {
    const bye = await almostLeaving()
    await bye.say('thanks, see you tomorrow')
    await bye.pass(wait)
    hangsUp(bye)
    await bye.pass(5_000)
    assert.equal(bye.ended(), 'hung-up', `${wait} ms after it`)
  }
})

test('the call wasn’t hung up after all: what they say next is for the assistant, who knows of it, also a goodbye or thanks for its answer', async () => {
  for (const words of ['bye then', 'yes, thank you', 'stop']) {
    const k = await almostLeaving()
    await k.say('what time is my train?')
    await k.pass(1_100)
    hangsUp(k)
    k.chat.begin('r2')
    k.chat.write('m2', 'At nine. Shall I book a taxi for it?')
    k.chat.over()
    await k.pass(4_000)
    await k.say(words)
    await k.pass(2_500)
    assert.deepEqual([k.ended(), k.chat.said.at(-1)!.text], [null, words])
    assert.match(k.chat.said.at(-1)!.context!, /You haven’t hung up/)
    k.chat.begin('r3')
    k.chat.tool('t3', 'hang_up')
    k.chat.result('t3')
    k.chat.over()
    await k.pass(4_000)
    assert.equal(k.ended(), 'hung-up')
  }
})

test('hung up without knowing of what they asked, also when that was heard but not passed on yet as its last step began', async () => {
  const k = pretendCall()
  await k.say('book it and let us end the call.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.write('m1', 'I will book that.')
  k.chat.tool('t1', 'hand_over')
  await k.pass(2_000)
  await k.say('what time is my train')
  await k.pass(100)
  k.chat.result('t1')
  k.chat.write('m2', 'Bye.')
  k.chat.tool('t2', 'hang_up')
  await k.pass(1_100)
  k.chat.result('t2')
  k.chat.over()
  await k.pass(5_000)
  assert.equal(k.ended(), null)
})

test('its own goodbye, back through the microphone, or a noise doesn’t keep the call open', async () => {
  for (const heard of ['tell you in the chat when', 'uh um uh uh']) {
    const k = await leaving('I will tell you in the chat when the table is booked. Bye.')
    await k.pass(600)
    await k.say(heard)
    await k.pass(6_000)
    assert.deepEqual([k.ended(), k.chat.said.length], ['hung-up', 1], heard)
  }
})

test('said just before it hung up: a goodbye, or as good as one, needs no answer; anything else gets one', async () => {
  for (const words of ['thanks bye', 'okay', 'no cancel it', 'never mind', 'stop']) {
    const k = await almostLeaving()
    await k.pass(3_000)
    await k.say(words)
    await k.pass(100)
    hangsUp(k)
    await k.pass(4_000)
    const isBye = ['thanks bye', 'okay', 'stop'].includes(words)
    assert.deepEqual([k.ended(), k.chat.said.length], isBye ? ['hung-up', 1] : [null, 2], words)
    if (!isBye) assert.match(k.chat.said[1].context!, /You haven’t hung up/)
  }
})

test('"no, cancel it" to its goodbye: it can ask what they mean, and they can answer', async () => {
  for (const isBefore of [true, false]) {
    const k = await almostLeaving()
    if (!isBefore) hangsUp(k)
    await k.say('no cancel it')
    await k.pass(1_600)
    if (isBefore) hangsUp(k)
    k.chat.begin('r2')
    k.chat.write('m2', 'Do you want me to stop booking the table?')
    k.chat.over()
    await k.pass(7_000)
    assert.deepEqual([k.ended(), k.chat.said.length], [null, 2])
  }
})

test('it hung up knowing all they said, or they say nothing more: the call never just stays open', async () => {
  // they ask for it while it writes, and it answers that in the same turn
  const k = pretendCall()
  await k.say('what is on my calendar tomorrow?')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.tool('t1', 'recall')
  k.chat.result('t1')
  k.chat.emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' })
  await k.say('never mind, let us end the call.')
  await k.pass(1_100)
  k.chat.emit({ type: 'TEXT_MESSAGE_END', messageId: 'm1' })
  k.chat.write('m2', 'Okay, bye.')
  hangsUp(k)
  await k.pass(4_000)
  assert.equal(k.ended(), 'hung-up')

  const quiet = await almostLeaving()
  await quiet.say('what time is my train?')
  await quiet.pass(1_100)
  hangsUp(quiet)
  quiet.chat.begin('r2')
  quiet.chat.write('m2', 'At nine.')
  quiet.chat.over()
  await quiet.pass(8_000)
  assert.equal(quiet.ended(), null)
  await quiet.pass(8_000)
  assert.equal(quiet.ended(), 'hung-up')
})

test('a goodbye that goes on as it hangs up is heard whole', async () => {
  for (let ms = 100; ms <= 1_900; ms += 200) {
    const k = await almostLeaving()
    await k.pass(3_000)
    await k.say('thanks bye')
    await k.pass(200)
    k.engine.will('thanks bye oh and move the dentist to friday please', 104)
    await k.pass(ms, () => k.engine.loud())
    hangsUp(k)
    await k.pass(3_328 - ms, () => k.engine.loud())
    await k.pass(3_000)
    assert.equal(k.ended(), null, `${ms} ms into it`)
    assert.match(k.chat.said.at(-1)!.text, /move the dentist to friday/)
  }
})

test('Stop while something is handed over, and then a question: that is answered', async () => {
  const k = pretendCall()
  await k.say('book a table.')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.tool('t1', 'hand_over')
  k.call.stop()
  await k.say('what time is my train?')
  await k.pass(1_100)
  k.chat.result('t1')
  assert.equal(k.chat.stops, 0)
  k.chat.write('m2', 'Your train is at nine.')
  k.chat.over()
  await k.pass(3_000)
  assert.ok(k.engine.spoke.includes('Your train is at nine.'))
})

test('an "um" after the goodbye may be the beginning of something', async () => {
  const k = await leaving()
  await k.pass(1_700)
  await k.say('um')
  await k.pass(700)
  await k.say('make it four people please.')
  await k.pass(3_000)
  assert.equal(k.ended(), null)
  assert.match(k.chat.said[1].text, /make it four people/)
  const only = await leaving()
  await only.pass(1_700)
  await only.say('um')
  await only.pass(3_000)
  assert.equal(only.ended(), 'hung-up')
})

test('"stop" as the answer to "should I stop?" gets through, and what the assistant stopped isn’t said to go on', async () => {
  const k = await handedOver()
  await k.say('about the table.')
  await k.pass(1_700)
  k.chat.begin('r2')
  k.chat.write('m2', 'Shall I go on with the table or should I stop?')
  k.chat.over()
  await k.pass(2_600)
  await k.say('stop')
  await k.pass(1_600)
  assert.equal(k.chat.said.at(-1)!.text, 'stop')

  k.chat.begin('r3')
  k.chat.tool('t3', 'hand_over')
  k.chat.emit({ type: 'TOOL_CALL_ARGS', toolCallId: 't3', delta: '{"stop": true}' })
  k.chat.works('interrupted')
  k.chat.result('t3')
  k.chat.write('m3', 'I have ended the search for a table for the four of you.')
  await k.pass(900)
  await k.say('stop')
  await k.pass(1_600)
  assert.equal(k.chat.said.filter((s) => s.text === 'stop').length, 1, 'nothing goes on: igor’s own rule sees to it')
})

test('hung up by the assistant while something came of the work: it’s for the chat', async () => {
  const k = await handedOver()
  await k.say('let us end the call.')
  await k.pass(1_100)
  k.chat.begin('r2')
  k.chat.write('m2', 'Bye, talk to you soon.')
  k.chat.tool('t2', 'hang_up')
  k.chat.result('t2')
  k.chat.tells('Your table is booked at nine.', 'n1')
  k.chat.over()
  await k.pass(4_000)
  assert.equal(k.ended(), 'hung-up')
  assert.deepEqual(k.left().unheard, ['n1'])
  assert.equal(k.chat.stops, 0)
})

test('how some work ended is told although they were speaking just then, and never in the middle of an answer', async () => {
  for (const [status, words] of [
    ['error', 'Something went wrong. What it was is in the chat.'],
    ['done', 'That’s done.'],
  ]) {
    const k = await handedOver()
    const speaking = k.say('by the way what day is it today?')
    for (let i = 0; i < 500; i++) await Promise.resolve()
    assert.equal(k.state(), 'hearing')
    k.chat.works(status)
    await speaking
    await k.pass(1_100)
    assert.ok(k.chat.said[1].context!.includes(words), 'the assistant knows that they’ll hear it')
    k.chat.begin('r2')
    k.chat.write('m2', 'It’s Sunday.')
    k.chat.over()
    await k.pass(3_000)
    assert.deepEqual(k.engine.spoke.slice(1), ['It’s Sunday.', words])

    const during = await handedOver()
    await during.say('what day is it today and tomorrow?')
    await during.pass(1_100)
    during.chat.begin('r2')
    during.chat.write('m2', 'It’s Sunday.')
    during.chat.works(status)
    await during.pass(500)
    during.chat.write('m3', 'And tomorrow is Monday.')
    during.chat.over()
    await during.pass(4_000)
    assert.deepEqual(during.engine.spoke.slice(1), ['It’s Sunday.', 'And tomorrow is Monday.', words])
  }
})

test('work that is with a helper now, or waits for them, isn’t called done', async () => {
  for (const [did, words] of [
    ['delegate', 'That takes a while. I’ll tell you when it’s there.'],
    ['ask_agent', 'I’ve passed that on.'],
    ['computer_request_human', 'I need your hands for that, on the computer. It’s on the screen.'],
  ]) {
    const k = await handedOver()
    k.chat.work({ type: 'TOOL_CALL_START', toolCallId: 'w', toolCallName: `mcp__igor__${did}` })
    k.chat.works('done')
    await k.pass(500)
    assert.equal(k.engine.spoke.at(-1), words)
  }
})

test('a result doesn’t begin before their words are understood: a "yes" still counts', async () => {
  for (const isWaiting of [false, true]) {
    const k = await handedOver()
    if (isWaiting) {
      const speaking = k.say('and book the train.')
      for (let i = 0; i < 500; i++) await Promise.resolve()
      k.chat.tells('The flight leaves at ten.')
      await speaking
    } else await k.say('and book the train.')
    await k.pass(1_100)
    k.chat.begin('r2')
    k.chat.write('m2', 'Shall I book it for Friday?')
    k.chat.over()
    if (!isWaiting) await k.pass(3_000)
    else await k.pass(200)
    let go!: () => void
    k.engine.slow = new Promise((ok) => (go = ok))
    const spoken = k.engine.spoke.length
    await k.say('yes')
    await k.pass(700)
    if (!isWaiting) {
      k.chat.tells('The flight leaves at ten.')
      await k.pass(1_000)
      assert.equal(k.engine.spoke.length, spoken, 'not yet')
    }
    go()
    k.engine.slow = null
    await k.pass(1_500)
    if (!isWaiting) assert.deepEqual([k.chat.said[2].text, /haven't been told this yet/.test(k.chat.said[2].context!)], ['yes', true])
    k.chat.begin('r3')
    k.chat.write('m3', 'Booked.')
    k.chat.over()
    await k.pass(4_000)
    assert.equal(k.engine.spoke.filter((t) => t === 'The flight leaves at ten.').length, 1)
  }
})

test('"hold on" over a result, and gone: it’s for the chat, and there is no answer to see to', async () => {
  const k = await handedOver()
  k.chat.tells('Your table is booked for four people, at eight, outside, under your own name.', 'n1')
  k.chat.works('done')
  await k.pass(600)
  await k.say('hold on')
  await k.pass(1_000)
  k.call.end('hung-up')
  assert.deepEqual([k.left().unheard, k.left().heard], [['n1'], null])

  const answer = await answering()
  await answer.say('hold on')
  await answer.pass(1_000)
  answer.call.end('hung-up')
  assert.notEqual(answer.left().heard, null, 'an answer to them is')
})

test('a call that begins with something to tell, or with work that still goes, knows of both', async () => {
  const waiting = [{ id: 'n1', role: 'assistant', runId: null, source: 'call', parts: [{ type: 'text', text: 'There is one at ten.' }] }] as never
  const k = pretendCall({ waiting, work: 'w1' })
  await k.pass(1_000)
  assert.deepEqual([k.engine.spoke, about(k)], [['There is one at ten.'], 'Working on it'])
  const gone = pretendCall({ waiting })
  gone.call.end('hung-up')
  assert.deepEqual(gone.left().unheard, ['n1'])
})

test('an OK for something else is told once, and isn’t what they wait for', async () => {
  const k = await handedOver()
  const ask = (status: string, id = 'a1', title = 'Pay the plumber') => k.chat.work({ type: 'CUSTOM', name: 'igor.approval', value: { id, runId: 'nightly', status, title } })
  ask('pending')
  await k.pass(5_000)
  assert.equal(k.engine.spoke.at(-1), 'I need your OK for this: Pay the plumber. It’s on the screen.')
  await k.pass(16_000)
  assert.equal(k.engine.spoke.at(-1), 'Still working on it.')
  // answered before it could be said
  const { length } = k.engine.spoke
  const speaking = k.say('hello there you')
  for (let i = 0; i < 500; i++) await Promise.resolve()
  ask('pending', 'a2', 'Feed the cat')
  ask('approved', 'a2', 'Feed the cat')
  await speaking
  await k.pass(3_000)
  assert.ok(!k.engine.spoke.slice(length).some((t) => t.includes('cat')))
})

const ask = (k: ReturnType<typeof pretendCall>, status: string, runId = 'w1', title = 'Pay the plumber') =>
  k.chat.work({ type: 'CUSTOM', name: 'igor.approval', value: { id: `a-${title}`, runId, status, title } })
const OK = 'I need your OK for this: Pay the plumber. It’s on the screen.'

test('an OK that they gave while an answer was read isn’t asked for after it', async () => {
  for (const isGiven of [true, false]) {
    const k = await handedOver()
    await k.say('when is the train?')
    await k.pass(1_100)
    k.chat.begin('r2')
    k.chat.write('m2', STORY)
    k.chat.over()
    await k.pass(1_000)
    ask(k, 'pending')
    await k.pass(3_000)
    if (isGiven) ask(k, 'approved')
    await k.pass(20_000)
    assert.equal(k.engine.spoke.filter((t) => t === OK).length, isGiven ? 0 : 1)
  }
})

test('how some work ended, or an OK, is said again when they began to speak just as it was', async () => {
  for (const [begins, words] of [
    [(k: ReturnType<typeof pretendCall>) => k.chat.works('error'), 'Something went wrong. What it was is in the chat.'],
    [(k: ReturnType<typeof pretendCall>) => ask(k, 'pending', 'nightly'), OK],
  ] as const)
    for (const ms of [32, 300, 1_000]) {
      const k = await handedOver()
      begins(k)
      await k.pass(ms)
      assert.equal(k.engine.spoke.at(-1), words)
      await k.say('by the way what day is it today?')
      await k.pass(1_100)
      assert.ok(k.chat.said[1].context?.includes(words), 'the assistant knows')
      k.chat.begin('r2')
      k.chat.write('m2', 'It’s Sunday.')
      k.chat.over()
      await k.pass(6_000)
      assert.deepEqual(k.engine.spoke.slice(-2), ['It’s Sunday.', words])
    }
})

test('after "hold on" nothing begins by itself for a moment', async () => {
  const k = await handedOver()
  k.chat.works('error')
  await k.pass(300)
  const { length } = k.engine.spoke
  await k.say('hold on')
  await k.pass(3_000)
  assert.equal(k.engine.spoke.length, length)
  await k.pass(5_000)
  assert.deepEqual(k.engine.spoke.slice(length), ['Something went wrong. What it was is in the chat.'])
})

test('a result that comes while they talk over an answer is said after the answer to that', async () => {
  for (const isMessage of [true, false]) {
    const k = await handedOver()
    await k.say('when is the train?')
    await k.pass(1_100)
    k.chat.begin('r2')
    k.chat.write('m2', STORY)
    await k.pass(1_500)
    const { cutIn } = k.chat
    // the turn is over only a moment later
    k.chat.cutIn = () => (k.chat.cuts++, true)
    const speaking = k.say('no what day is it today?')
    for (let i = 0; i < 500; i++) await Promise.resolve()
    const words = isMessage ? 'Your table is booked.' : 'Something went wrong. What it was is in the chat.'
    if (isMessage) k.chat.tells(words)
    k.chat.works(isMessage ? 'done' : 'error')
    await speaking
    await k.pass(1_100)
    assert.match(k.chat.said.at(-1)!.context!, /will be right after your answer/)
    k.chat.over()
    k.chat.cutIn = cutIn
    k.chat.begin('r3')
    await k.pass(1_000)
    k.chat.write('m3', 'It’s Sunday.')
    k.chat.over()
    await k.pass(5_000)
    assert.deepEqual(k.engine.spoke.slice(-2), ['It’s Sunday.', words])
  }
})

test('"stop" over how some work ended is no message, and it isn’t said again', async () => {
  for (const words of [['stop'], ['hold on', 'stop']]) {
    const k = await handedOver()
    k.chat.works('error')
    await k.pass(500)
    const { length } = k.engine.spoke
    for (const w of words) {
      await k.say(w)
      await k.pass(1_200)
    }
    await k.pass(15_000)
    assert.equal(k.chat.said.length, 1, words.join())
    assert.deepEqual(k.engine.spoke.slice(length), [])
  }
})

test('results are said in the order they came', async () => {
  const k = await handedOver()
  await k.say('when is the train?')
  await k.pass(1_100)
  k.chat.begin('r2')
  k.chat.write('m2', STORY)
  k.chat.tells('There is no table at eight.', 'n1')
  await k.pass(500)
  k.chat.over()
  await k.pass(500)
  k.chat.tells('So I took one at nine.', 'n2')
  await k.pass(25_000)
  assert.deepEqual(k.engine.spoke.slice(-2), ['There is no table at eight.', 'So I took one at nine.'])
})

test('hung up while a result was still being made into sound: it’s for the chat', async () => {
  const k = await handedOver()
  k.engine.speak = async function* () {
    await new Promise(() => {})
    yield Buffer.alloc(0)
  }
  k.chat.tells('Your table is booked at nine.', 'n1')
  await k.pass(100)
  k.call.end('hung-up')
  assert.deepEqual(k.left().unheard, ['n1'])
})

test('an OK they gave while the line was gone isn’t asked for when they’re back', async () => {
  for (const isBegun of [true, false]) {
    const k = await handedOver()
    if (isBegun) {
      ask(k, 'pending')
      await k.pass(500)
    }
    const before = k.engine.spoke.filter((t) => t === OK).length
    k.drop()
    k.call.away()
    if (!isBegun) ask(k, 'pending')
    await k.pass(1_000)
    ask(k, 'approved')
    k.call.back(k.device, 'free')
    await k.pass(5_000)
    assert.equal(k.engine.spoke.filter((t) => t === OK).length, before)
  }
})

test('a result that is said late doesn’t stand for what comes of the next work', async () => {
  const k = await handedOver()
  const speaking = k.say('and call me a cab.')
  for (let i = 0; i < 500; i++) await Promise.resolve()
  k.chat.tells('Your table is booked.')
  k.chat.works('done')
  await speaking
  await k.pass(1_100)
  k.chat.begin('r2')
  k.chat.write('m2', 'On it.')
  k.chat.works('running', 'w2')
  k.chat.over()
  await k.pass(4_000)
  assert.equal(k.engine.spoke.at(-1), 'Your table is booked.')
  k.chat.works('done', 'w2')
  await k.pass(2_000)
  assert.equal(k.engine.spoke.at(-1), 'That’s done.')
})

test('an OK that the call’s own turn asks for is said once', async () => {
  const k = pretendCall()
  await k.say('any new mail?')
  await k.pass(1_100)
  k.chat.begin()
  k.chat.tool('t1', 'mail_search')
  const a = { id: 'a1', runId: 'r1', status: 'pending', title: 'Pay the plumber' }
  k.chat.igor('igor.approval', a)
  k.chat.work({ type: 'CUSTOM', name: 'igor.approval', value: a })
  await k.pass(8_000)
  assert.equal(k.engine.spoke.filter((t) => t === OK).length, 1)
})

test('called back while the work waits for an OK: that is said, and not that it’s being worked on', async () => {
  const k = pretendCall({ work: 'w1', approval: { id: 'a1', runId: 'w1', status: 'pending', title: 'Pay the plumber' } as never })
  await k.pass(1_000)
  assert.deepEqual(k.engine.spoke, [OK])
  await k.pass(20_000)
  assert.equal(k.engine.spoke.at(-1), 'I’m waiting for your OK, on the screen.')
})

test('a turn that isn’t at the call’s work any more is no work: nothing is said of it, and the call can end by itself', async () => {
  const k = await handedOver()
  k.chat.work({ type: 'CUSTOM', name: 'igor.run', value: { runId: 'w1', status: 'error' } })
  const { length } = k.engine.spoke
  await k.pass(60_000)
  assert.deepEqual([k.engine.spoke.length, about(k)], [length, null])
  await k.pass(10 * 60_000)
  assert.equal(k.ended(), 'silence')
})

test('the OK that the work needs is asked for aloud', async () => {
  const k = await handedOver()
  k.chat.work({ type: 'CUSTOM', name: 'igor.approval', value: { id: 'a1', runId: 'w1', status: 'pending', title: 'Pay the plumber' } })
  await k.pass(200)
  assert.equal(k.engine.spoke.at(-1), 'I need your OK for this: Pay the plumber. It’s on the screen.')
})

test('work for what they typed isn’t the call’s; what it sends them by itself is told there, in short', async () => {
  const k = pretendCall()
  k.chat.work({ type: 'CUSTOM', name: 'igor.run', value: { runId: 'w1', status: 'running' } })
  k.chat.work({ type: 'TOOL_CALL_START', toolCallId: 'w', toolCallName: 'mcp__igor__websearch' })
  await k.pass(20_000)
  assert.deepEqual([k.engine.spoke, about(k)], [[], null])
  k.chat.tells('Your parcel is here. ' + 'It is a long story, and it goes on for a while. '.repeat(20), 'n1', 'watch')
  await k.pass(30_000)
  assert.equal(k.engine.spoke[0], 'Your parcel is here.')
  assert.equal(k.engine.spoke.at(-1), 'The rest is in the chat.')
  assert.ok(k.engine.spoke.length < 9)
  assert.deepEqual(k.chat.puts, [], 'it is there already')
})

test('a long answer is not read to the end, and a list of steps starts over', async () => {
  const k = await answering('This is a sentence that goes on for a little while so that it adds up. '.repeat(20))
  await k.pass(90_000)
  assert.equal(k.engine.spoke.at(-1), 'The rest is in the chat.')
  assert.ok(k.engine.spoke.length < 13)
})

test('talking over its last words doesn’t leave the voice quiet', async () => {
  for (const at of [1_500, 1_900, 2_100, 2_300]) {
    const k = await answering('It leaves at nine from the main station.')
    await k.pass(at - 1_000)
    await k.say('great and book me two seats on that please')
    await k.pass(1_500)
    const last = k.got.findLast((m) => m.type === 'hush' || m.type === 'duck')
    assert.notDeepEqual(last, { type: 'duck', on: true }, `${at} ms`)
  }
})

test('an answer in the question’s own words, right after it, is no echo', async () => {
  for (const [ask, answer] of [
    ['Shall I book the first one or the second one?', 'the second one'],
    ['Do you want tea or coffee?', 'coffee.'],
    ['Is that a yes or a no?', 'no.'],
  ]) {
    const k = await answering(ask)
    await k.pass(ask.split(' ').length * 300 - 1_000 + 250)
    await k.say(answer)
    await k.pass(2_500)
    assert.equal(k.chat.said.at(-1)!.text, answer)
  }
})

test('a sentence that comes just when they begin is quiet, too', async () => {
  const k = pretendCall()
  await k.say('when is the train?')
  await k.pass(1_100)
  let go!: () => void
  const { speak } = k.engine
  k.engine.speak = async function* (text: string) {
    await new Promise<void>((ok) => (go = ok))
    yield* speak(text)
  }
  k.chat.begin()
  k.chat.write('m1', 'It leaves at nine from the main station.')
  k.chat.over()
  await k.pass(100)
  const { loud } = k.engine
  let frames = 0
  k.engine.loud = () => (++frames === 6 && go(), loud())
  await k.say('no wait I mean the one tomorrow in the evening')
  assert.deepEqual(
    k.types().filter((t) => t === 'duck' || t === 'hush'),
    ['duck', 'hush'],
  )
})

test('a long answer doesn’t keep the next ones from being said', async () => {
  const k = await answering(`${STORY} `.repeat(6))
  await k.pass(60_000)
  assert.equal(k.engine.spoke.at(-1), 'The rest is in the chat.')
  k.chat.begin('r2') // they wrote something
  k.chat.write('m2', 'It is nine.')
  k.chat.over()
  await k.pass(1_000)
  assert.equal(k.engine.spoke.at(-1), 'It is nine.')
})

test('another way to talk in the middle of a sentence: what was said still goes, and the voice is loud again', async () => {
  const k = pretendCall()
  await k.say('remind me to')
  await k.pass(1_000)
  await k.say('call')
  k.call.setHands('held')
  await k.pass(2_000)
  assert.deepEqual(k.chat.said, [{ text: 'remind me to' }])
  const over = await answering()
  await over.say('hmm')
  over.call.setHands('held')
  assert.deepEqual(over.types().slice(-1), ['duck'])
  assert.deepEqual(
    over.got.findLast((m) => m.type === 'duck'),
    { type: 'duck', on: false },
  )
})

test('the line breaks: what they were saying goes, and the answer goes on where it was when they’re back', async () => {
  const k = pretendCall()
  await k.say('when is the train?')
  await k.pass(700)
  k.call.away()
  await k.pass(100)
  assert.deepEqual(k.chat.said, [{ text: 'when is the train?' }], 'without waiting for more')
  k.chat.begin()
  k.chat.write('m1', 'It leaves at nine. The second one is an hour later.')
  k.chat.over()
  await k.pass(3_000)
  assert.deepEqual(k.engine.spoke, [], 'nobody would hear it')
  k.call.back(k.device, 'free')
  await k.pass(1_000)
  assert.deepEqual(k.engine.spoke, ['It leaves at nine.', 'The second one is an hour later.'])

  const mid = pretendCall()
  await mid.say('call the dentist on')
  mid.call.away()
  await mid.pass(100)
  assert.deepEqual(mid.chat.said, [{ text: 'call the dentist on' }])
})

/** a long sentence and a short one are being read: 16 words, 4.8 s, and 2 */
const LONG = 'The first train of the day leaves at nine in the morning from the old main station.'
async function reading() {
  const k = pretendCall()
  k.chat.begin()
  k.chat.write('m1', `${LONG} Shall I?`)
  k.chat.over()
  await k.pass(100)
  /** how much of each clip the device got since */
  const given: { clip: number; ms: number }[] = []
  const { audio } = k.device
  k.device.audio = (clip, pcm) => {
    const it = given.find((g) => g.clip === clip) ?? (given.push({ clip, ms: 0 }), given.at(-1)!)
    it.ms += Math.round(downMs(pcm.length))
    audio(clip, pcm)
  }
  return { ...k, given }
}

test('the line breaks in the middle of a sentence: it goes on a second or two before that, never from the start', async () => {
  const k = await reading()
  const all = LONG.split(' ').length * 300
  await k.pass(3_000)
  const heard = 3_072 + 32
  k.drop()
  k.call.away()
  await k.pass(3_000)
  k.got.length = 0
  k.call.back(k.device, 'free')
  const [first, second] = k.given
  const again = heard - (all - first.ms)
  assert.ok(again >= 1_000 && again <= 2_000, `${again} ms again`)
  assert.equal(second.ms, 600, 'what hadn’t begun is whole')
  assert.deepEqual(k.types(), ['clip', 'clip-end', 'clip', 'clip-end'])
  assert.deepEqual(k.engine.spoke, [LONG, 'Shall I?'], 'nothing is made twice')

  // and again, before it's where it was
  k.given.length = 0
  await k.pass(500)
  k.drop()
  k.call.away()
  k.call.back(k.device, 'free')
  assert.equal(k.given[0].ms, first.ms, 'it doesn’t go back further each time')
  await k.pass(2_500)
  await k.say('no the second one please.')
  await k.pass(1_200)
  assert.match(k.chat.said[0].context!, /heard only: "The first train of the day leaves at nine in the morning.*"/, 'counted from its beginning')
  await k.pass(5_000)
  assert.equal(k.state(), 'listening')
})

test('what was still heard when the line was dead already isn’t said again', async () => {
  const k = await reading()
  await k.pass(1_000)
  const clip = k.got.find((m) => m.type === 'clip')!.clip
  k.drop()
  k.call.away()
  k.call.back(k.device, 'free', { clip, ms: 4_000, over: false })
  assert.ok(k.given[0].ms <= 1_100 + 2_000 && k.given[0].ms >= 800 + 1_000, `${k.given[0].ms} ms are left of it`)

  const next = await reading()
  await next.pass(1_000)
  const { clip: second } = next.got.findLast((m) => m.type === 'clip')!
  next.drop()
  next.call.away()
  next.call.back(next.device, 'free', { clip: second, ms: 200, over: false })
  assert.deepEqual(
    next.given.map((g) => g.ms),
    [600],
    'the first one was over',
  )
})

test('the line breaks at the very end of a sentence: it was heard', async () => {
  const k = await reading()
  k.call.away()
  const { clip } = k.got.find((m) => m.type === 'clip')!
  k.call.back(k.device, 'free', { clip, ms: LONG.split(' ').length * 300 - 100, over: false })
  assert.deepEqual(
    k.given.map((g) => g.ms),
    [600],
  )
})

test('the line breaks while a sentence is still being made: all of it comes, once', async () => {
  const k = pretendCall()
  let go!: () => void
  const more = new Promise<void>((ok) => (go = ok))
  k.engine.speak = async function* (text: string) {
    k.engine.spoke.push(text)
    yield Buffer.alloc(24_000 * 2 * 3)
    await more
    yield Buffer.alloc(24_000 * 2 * 2)
  }
  k.chat.begin()
  k.chat.write('m1', LONG)
  k.chat.over()
  await k.pass(2_600)
  k.drop()
  k.call.away()
  const sizes: number[] = []
  const { audio } = k.device
  k.device.audio = (n, pcm) => (sizes.push(Math.round(downMs(pcm.length))), audio(n, pcm))
  k.call.back(k.device, 'free')
  go()
  await k.pass(100)
  assert.equal(sizes.pop(), 2_000)
  assert.ok(sizes.length > 4 && sizes.every((ms) => ms <= 200), 'the first of it can be heard before all of it has come')
  const again = sizes.reduce((a, b) => a + b)
  assert.ok(again > 1_000 && again < 2_500, `${again} ms of what there was`)
  assert.equal(k.engine.spoke.length, 1)
  await k.pass(6_000)
  assert.equal(k.state(), 'listening')
})

test('it goes on between two words, when there is such a place', () => {
  const pcm = Buffer.alloc(24_000 * 2 * 6)
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 ? 4_000 : -4_000, i)
  // a pause of 0.1 s, 3.5 s in
  pcm.fill(0, 24_000 * 2 * 3.5, 24_000 * 2 * 3.6)
  const at = goOnAt(pcm, 5_000)
  assert.ok(at >= 3_500 && at <= 3_600, `${at}`)
  assert.equal(goOnAt(pcm, 1_500), 0)
})

test('hanging up right after saying it doesn’t take it back; half a sentence is nothing', async () => {
  const k = pretendCall()
  await k.say('remind me to call the dentist.')
  await k.pass(800)
  k.call.end('hung-up')
  assert.equal(k.chat.said.length, 1)
  const half = pretendCall()
  await half.say('remind me to')
  await half.pass(800)
  half.call.end('hung-up')
  assert.equal(half.chat.said.length, 0)
})

/** words take a moment, as they do */
function slowly(k: ReturnType<typeof pretendCall>) {
  const { words } = k.engine
  k.engine.words = async (from, to) => {
    const text = await words(from, to)
    for (let i = 0; i < 200; i++) await Promise.resolve()
    return text
  }
}

for (const hands of ['free', 'held'] as const)
  for (const how of ['the line breaks', 'another device takes over', 'they hang up'])
    test(`${hands}: said, and before it was understood ${how}: it still goes`, async () => {
      const k = pretendCall({ hands })
      slowly(k)
      if (hands === 'held') k.call.talk(true)
      await k.say('book a table for four.')
      if (hands === 'held') k.call.talk(false)
      // until the pause is noticed, and no further
      else {
        const { at } = k.engine
        const { words } = k.engine
        let asked = false
        k.engine.words = (from, to) => ((asked = true), words(from, to))
        while (!asked) await k.pass(32)
        assert.ok(k.engine.at > at)
      }
      assert.deepEqual(k.chat.said, [])
      if (how === 'they hang up') k.call.end('hung-up')
      else if (how === 'the line breaks') k.call.away()
      else k.call.back(k.device, hands)
      for (let i = 0; i < 1_000; i++) await Promise.resolve()
      assert.deepEqual(k.chat.said, [{ text: 'book a table for four.' }], 'once')
    })

test('hanging up in the middle of a sentence says nothing, at its end it does', async () => {
  for (const [text, n] of [
    ['remind me to', 0],
    ['remind me to call the dentist.', 1],
  ] as const) {
    const k = pretendCall()
    await k.say(text)
    k.call.end('hung-up')
    await k.pass(100)
    assert.equal(k.chat.said.length, n, text)
  }
})

test('a nod as the line breaks doesn’t end the answer', async () => {
  const k = pretendCall()
  k.chat.begin()
  k.chat.write('m1', 'It leaves at nine. The second one is an hour later.')
  k.chat.over()
  await k.pass(300)
  await k.say('yeah')
  k.drop()
  k.call.away()
  await k.pass(100)
  assert.deepEqual(k.chat.said, [])
  k.call.back(k.device, 'free')
  await k.pass(4_000)
  assert.equal(k.engine.spoke.at(-1), 'The second one is an hour later.')
})

test('with the button: pressing again before it was understood loses nothing', async () => {
  const k = pretendCall({ hands: 'held' })
  const { words } = k.engine
  k.engine.words = async (from, to) => {
    const text = await words(from, to)
    for (let i = 0; i < 200; i++) await Promise.resolve()
    return text
  }
  k.call.talk(true)
  await k.say('book a table for four.')
  k.call.talk(false)
  k.call.talk(true)
  k.call.talk(false)
  await k.pass(1_000)
  assert.deepEqual(k.chat.said, [{ text: 'book a table for four.' }])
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

test('only greet once, after the connected caller has had a second to speak', async () => {
  let greetings = 0
  const k = pretendCall({
    greet: async () => {
      greetings++
    },
  })
  await k.pass(2000)
  k.call.connected()
  await k.pass(1000)
  assert.equal(greetings, 0)
  await k.pass(300)
  k.call.connected()
  await k.pass(2000)
  assert.equal(greetings, 1)
  assert.deepEqual(k.chat.said, [])
})
test('speech beginning at the greeting deadline wins, even before the listener confirms it', async () => {
  for (const delay of [0, 1024, 1120, 1184]) {
    let greetings = 0
    const k = pretendCall({
      greet: async () => {
        greetings++
        k.chat.begin('greeting')
      },
    })
    k.call.connected()
    await k.pass(delay)
    await k.say('what time is it?')
    await k.pass(1600)
    assert.equal(k.chat.stops, greetings)
    assert.equal(greetings, delay < 1100 ? 0 : 1)
    assert.deepEqual(k.chat.said, [{ text: 'what time is it?' }])
    assert.deepEqual(k.engine.spoke, [])
  }
})
test('speech while the greeting synthesizes cancels the audio before delivery', async () => {
  const k = pretendCall({
    greet: async () => {
      k.chat.begin()
      k.chat.write('opening', 'Good morning!')
      k.chat.over()
    },
  })
  let ready!: () => void
  const gate = new Promise<void>((r) => (ready = r))
  k.engine.speak = async function* () {
    await gate
    yield Buffer.alloc(24000)
  }
  k.call.connected()
  await k.pass(1200)
  await k.say('can you hear me?')
  ready()
  await k.pass(1800)
  assert.equal(k.state(), 'listening')
  assert.deepEqual(k.chat.said, [{ text: 'can you hear me?' }])
  assert.equal(
    k.got.some((m) => m.type === 'hush'),
    true,
  )
})
test('a held microphone, a disconnect, a hang-up or a pending opening prevents a greeting', async () => {
  for (const action of ['hold', 'away', 'end', 'waiting']) {
    let n = 0
    const k = pretendCall({
      hands: 'held',
      greet: async () => {
        n++
      },
      waiting: action === 'waiting' ? [{ id: 'reason', role: 'assistant', source: 'call', parts: [{ type: 'text', text: 'Your train is late.' }] } as never] : [],
    })
    k.call.connected()
    if (action === 'hold') k.call.talk(true)
    if (action === 'away') k.call.away()
    if (action === 'end') k.call.end('hung-up')
    await k.pass(2500)
    assert.equal(n, 0, action)
  }
})
test('the greeting echo neither lowers playback nor becomes a caller turn', async () => {
  const k = pretendCall({
    greet: async () => {
      k.chat.begin()
      k.chat.write('hello', 'Hello, how are you doing?')
      k.chat.over()
    },
  })
  k.call.connected()
  await k.pass(1200)
  await k.say('hello how are you doing')
  await k.pass(1800)
  assert.deepEqual(k.chat.said, [])
  assert.equal(
    k.got.some((m) => m.type === 'hush' || (m.type === 'duck' && m.on)),
    false,
  )
})

test('short speech-like bursts over playback never duck, cut or become a turn', async () => {
  const k = await answering()
  for (const frames of [3, 4, 5]) {
    k.engine.will('random words', frames)
    await k.pass(frames * 32, () => k.engine.loud())
    await k.pass(1300)
    assert.deepEqual(k.types(), [])
    assert.equal(k.chat.said.length, 1)
  }
})
test('a sustained interruption ducks after six frames and cuts at the first word check', async () => {
  const k = await answering()
  k.engine.will('please change the time', 36)
  await k.pass(160, () => k.engine.loud())
  assert.deepEqual(k.types(), [])
  await k.pass(32, () => k.engine.loud())
  assert.deepEqual(k.types(), ['duck'])
  await k.pass(448, () => k.engine.loud())
  assert.deepEqual(k.types(), ['duck'])
  await k.pass(32, () => k.engine.loud())
  assert.deepEqual(k.types(), ['duck', 'hush'])
  await k.pass(15 * 32, () => k.engine.loud())
  await k.pass(1600)
  assert.equal(k.chat.said[1].text, 'please change the time')
})
test('the early check ignores a lone ordinary word but still honors stop and wait', async () => {
  for (const word of ['paper', 'stop', 'wait']) {
    const k = await answering()
    k.engine.will(word, 22)
    await k.pass(22 * 32, () => k.engine.loud())
    assert.deepEqual(k.types(), word === 'paper' ? ['duck'] : ['duck', 'hush'], word)
  }
})
