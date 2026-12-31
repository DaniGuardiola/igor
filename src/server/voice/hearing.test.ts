import { test } from 'node:test'
import assert from 'node:assert/strict'
import { afterEcho, isBye, isEcho, isHush, isNod, isSound, isStop, isWait, Listener, patience } from './hearing'

const all = (fn: (t: string) => boolean, yes: string[], no: string[]) => {
  for (const t of yes) assert.equal(fn(t), true, t)
  for (const t of no) assert.equal(fn(t), false, t)
}

test('a word that ends something, and one that is part of a sentence', () => {
  all(
    isStop,
    ['Stop.', 'stop it', 'Okay, stop now please', 'No, stop!', 'stop stop', 'Cancel that.', 'Never mind.', "That's enough"],
    ['Stop the music at nine', 'Cancel my meeting', 'No.', '', "Don't stop", 'What stops there?'],
  )
  all(isHush, ['Stop.', 'okay, stop now please', 'be quiet'], ['Cancel that.', 'No, cancel it.', 'never mind', 'stop everything'])
  all(isWait, ['Wait.', 'hold on', 'Hang on a second', 'One moment, please.', 'just a second'], ['Wait for Ana', 'the second one', '', 'Hold on to it'])
})

test('a goodbye, and one that has more to it', () => {
  all(
    isBye,
    [
      'Bye!',
      'Okay, bye bye.',
      'Thanks, talk to you later',
      'Good night, igor',
      'You too, take care',
      'bye for now',
      'That’s all, bye',
      'bye Ada',
      'have a nice day',
      'okay thanks, see you on Friday then',
      'thanks for everything and bye',
      'yes, thank you',
      'You have a good day too',
      'see you tomorrow evening',
      'Later!',
      'night night',
      'great talk, bye',
      'Good night to you too',
    ],
    [
      'Bye, and book the table',
      'See if there is a later one',
      'wait',
      '',
      'okay',
      'bye wait',
      'thanks, one for tomorrow',
      'say bye to Ana',
      'Thank you, Friday',
      'Thanks, tomorrow then.',
      'Thanks, both',
      'Thanks. And for tomorrow.',
      'okay thanks, and then',
      'thanks and',
    ],
  )
})

test('sounds and nods', () => {
  all(isSound, ['Mm-hmm.', 'uh', 'Hmm…', 'um, uh'], ['no', 'yeah', 'um, the blue one'])
  all(isNod, ['Yeah.', 'okay', 'right, right', 'mm, okay', 'I see'], ['no', 'okay but not today', 'yes do it', 'wait'])
})

test('how long to wait for more', () => {
  assert.equal(patience('Book it.'), 450)
  assert.equal(patience('Is that what it is?'), 450)
  assert.equal(patience('book the second one'), 800)
  for (const t of ['I want to', 'Milk, eggs,', 'So, um', 'It is the.', 'and then…']) assert.equal(patience(t), 1_400, t)
})

test('its own voice, and somebody who uses the same words', () => {
  const saying = 'The first train leaves at nine from the main station.'
  all((t) => isEcho(t, saying), ['train leaves at nine from', 'the main station', 'station'], ['the first one please', 'at ten from the airport', 'no', ''])
})

test('their words after its own are only theirs', () => {
  const saying = 'The first train leaves at nine. The second one is an hour later.'
  assert.equal(afterEcho('The second one is an hour later. Is there anything after that?', saying), 'Is there anything after that?')
  assert.equal(afterEcho('The second one please', saying), 'The second one please')
  assert.equal(afterEcho('No, the first train leaves at nine?', saying), 'No, the first train leaves at nine?')
})

test('beginnings and pauses: with what came just before, and never what was already taken', () => {
  const seen: unknown[] = []
  const l = new Listener({ begin: () => seen.push('begin'), pause: (from, to) => seen.push([from / 512, to / 512]) }, 0)
  let n = 0
  const frames = (count: number, p: number) => {
    for (let i = 0; i < count; i++) l.frame(p, ++n * 512)
  }
  frames(40, 0)
  frames(2, 0.9) // a click
  frames(20, 0)
  assert.deepEqual(seen, [])
  frames(30, 0.9)
  frames(10, 0) // a breath
  frames(10, 0.9)
  frames(20, 0)
  assert.deepEqual(seen, ['begin', [37, 130]])
  frames(5, 0.9) // they go on: from the same beginning
  frames(20, 0)
  assert.deepEqual(seen.slice(2), ['begin', [37, 155]])
  l.taken()
  frames(5, 0.9)
  frames(20, 0)
  assert.equal((seen.at(-1) as unknown as number[])[0], 157, 'nothing from before')
})

test('connection filter suppresses the three cue frequencies and preserves speech bands', async () => {
  const { connectionFilter } = await import('./connect-sound')
  for (const hz of [440, 480, 660, 1100]) {
    const filter = connectionFilter()
    const pcm = Buffer.alloc(32000)
    for (let i = 0; i < 16000; i++) pcm.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * hz * i) / 16000)), 2 * i)
    const tail = Buffer.from(pcm.subarray(19200))
    for (let i = 0; i < pcm.length; i += 1280) filter(pcm.subarray(i, i + 1280))
    const peak = Math.max(...new Int16Array(pcm.buffer, pcm.byteOffset + 3000, 4000))
    assert.ok(hz === 1100 ? peak > 8000 : peak < 10, String(hz))
    assert.deepEqual(pcm.subarray(19200), tail)
  }
})

test('when the assistant is quiet, three frames still start a short answer', () => {
  let starts = 0
  const listener = new Listener({
    begin() {
      starts++
    },
    pause() {},
  })
  for (let i = 1; i <= 3; i++) listener.frame(0.9, i * 512, false)
  assert.equal(starts, 1)
})
