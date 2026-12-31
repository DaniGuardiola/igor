import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { CallToServer } from '@shared/voice'
import { call, currentCall, hangUp, hold, mute, setCallLine, setHands, setLoud, type CallLine, type LineEvents } from './call'
import { host, setHost } from './host'

const kept = new Map<string, string>()
const errors: string[] = []
setHost({ ...host, error: (m) => errors.push(m), store: { get: (k) => kept.get(k) ?? null, set: (k, v) => void (v === null ? kept.delete(k) : kept.set(k, v)) } })

/** a line that notes what goes through it */
function pretendLine() {
  const sent: CallToServer[] = []
  const it = { sent, closed: [] as boolean[], isOpen: true, isMuted: false, isLoud: true, on: null as unknown as LineEvents }
  const line: CallLine = {
    send: (m) => void sent.push(m),
    mute: (on) => void (it.isMuted = on),
    loud: (on) => void (it.isLoud = on),
    loudness: () => 0,
    close(connected) {
      it.closed.push(connected)
      it.isOpen = false
    },
  }
  return { it, line }
}
let lines: ReturnType<typeof pretendLine>['it'][] = []
beforeEach(() => {
  hangUp()
  kept.clear()
  errors.length = 0
  lines = []
  setCallLine(async (on, isLoud) => {
    const { it, line } = pretendLine()
    Object.assign(it, { on, isLoud })
    lines.push(it)
    return line
  })
})

test('from calling to hanging up', async () => {
  const calling = call('t1')
  assert.equal(currentCall()!.state, 'starting')
  await calling
  const hello = lines[0].on.hello() as { call: string }
  assert.deepEqual(hello, { type: 'start', call: hello.call, threadId: 't1', hands: 'free' })
  assert.deepEqual(lines[0].on.hello(true), { ...hello, again: true }, 'the same call')
  lines[0].on.onMessage({ type: 'state', state: 'starting', doing: null })
  assert.equal(currentCall()!.since, null)
  lines[0].on.onMessage({ type: 'state', state: 'listening', doing: null })
  assert.ok(currentCall()!.since)
  assert.equal(currentCall()!.said, null)
  lines[0].on.onMessage({ type: 'thread', threadId: 'c1' })
  assert.equal(currentCall()!.said, 'c1')
  mute(true)
  assert.equal(lines[0].isMuted, true)
  hangUp()
  assert.equal(currentCall(), null)
  assert.deepEqual(lines[0].sent.at(-1), { type: 'end' })
  assert.equal(lines[0].isOpen, false)
})

test('picking up says which one it was, also when the line broke', async () => {
  await call('t1', 'r1')
  const hello = lines[0].on.hello() as { ring?: string }
  assert.equal(hello.ring, 'r1')
  assert.equal((lines[0].on.hello(true) as { ring?: string }).ring, 'r1')
})

test('hanging up before the microphone was there leaves nothing open', async () => {
  const calling = call('t1')
  hangUp()
  await calling
  assert.equal(currentCall(), null)
  assert.equal(lines[0].isOpen, false)
})

test('what an older call still says changes nothing in this one', async () => {
  await call('t1')
  await call('t2')
  assert.equal(lines[0].isOpen, false)
  lines[0].on.onLost('gone')
  lines[0].on.onMessage({ type: 'ended', reason: 'moved', why: 'elsewhere' })
  assert.equal(currentCall()!.threadId, 't2')
  assert.deepEqual(errors, [])
})

test('why it ended is said, and only when it wasn’t them', async () => {
  await call('t1')
  lines[0].on.onMessage({ type: 'ended', reason: 'failed', why: 'The voice stopped.' })
  assert.deepEqual([currentCall(), errors], [null, ['The voice stopped.']])
  setCallLine(async () => {
    throw new Error('The microphone is blocked.')
  })
  await call('t1')
  assert.deepEqual([currentCall(), errors.at(-1)], [null, 'The microphone is blocked.'])
})

test('holding a button to talk is remembered, also by a line that comes back', async () => {
  await call('t1')
  hold(true)
  assert.deepEqual(lines[0].sent, [], 'not in this mode')
  setHands('held')
  hold(true)
  assert.equal(currentCall()!.isHeld, false, 'nobody hears it yet')
  lines[0].on.onMessage({ type: 'state', state: 'listening', doing: null })
  hold(true)
  hold(true)
  assert.deepEqual(lines[0].sent.at(-1), { type: 'talk', down: true })
  assert.equal(lines[0].sent.length, 2)
  lines[0].on.onBroken()
  assert.deepEqual([currentCall()!.state, currentCall()!.isHeld], ['back', false])
  assert.equal((lines[0].on.hello(true) as { hands: string }).hands, 'held')
  hangUp()
  await call('t2')
  assert.equal(currentCall()!.hands, 'held')
})

test('what was pressed before the microphone was there counts', async () => {
  const calling = call('t1')
  mute(true)
  setHands('held')
  mute(true)
  await calling
  assert.deepEqual(lines[0].sent, [
    { type: 'hands', hands: 'held' },
    { type: 'mute', on: true },
  ])
  assert.equal(lines[0].isMuted, true)
})

test('the speaker or their ear: what they chose holds for the next calls, too', async () => {
  await call('t1')
  assert.deepEqual([lines[0].isLoud, currentCall()!.sound], [true, null], 'a browser says nothing of it')
  lines[0].on.onSound('speaker')
  assert.equal(currentCall()!.sound, 'speaker')
  setLoud(false)
  assert.deepEqual([lines[0].isLoud, currentCall()!.sound], [false, 'speaker'], 'the phone says when it is')
  lines[0].on.onSound('ear')
  assert.equal(currentCall()!.sound, 'ear')
  hangUp()
  await call('t2')
  assert.deepEqual([lines[1].isLoud, currentCall()!.sound], [false, null])
  lines[0].on.onSound('speaker')
  assert.equal(currentCall()!.sound, null, 'an older call')
  lines[1].on.onSound('ear')
  setLoud(true)
  assert.equal(lines[1].isLoud, true)
  hangUp()
  await call('t3')
  assert.equal(lines[2].isLoud, true)
})

test('the ear, chosen before the line was there', async () => {
  const calling = call('t1')
  // the phone's sound is there a moment before the call's line is
  lines[0].on.onSound('speaker')
  setLoud(false)
  await calling
  assert.equal(lines[0].isLoud, false)
})

test('at their ear there is no button to hold: choosing one ends the other', async () => {
  await call('t1')
  setHands('held')
  setLoud(false)
  assert.deepEqual([currentCall()!.hands, lines[0].isLoud], ['free', false])
  assert.deepEqual(lines[0].sent.at(-1), { type: 'hands', hands: 'free' })
  setHands('held')
  assert.deepEqual([currentCall()!.hands, lines[0].isLoud], ['held', true])
  hangUp()
  await call('t2')
  assert.deepEqual([currentCall()!.hands, lines[1].isLoud], ['held', true])
})

for (const end of ['local', 'assistant', 'lost']) {
  test(`only a connected call signals hang-up once when ended by ${end}`, async () => {
    for (const connected of [false, true]) {
      await call('t1')
      const line = lines.at(-1)!
      line.on.onMessage({ type: 'state', state: 'starting', doing: null })
      if (connected) line.on.onMessage({ type: 'state', state: 'listening', doing: null })
      if (end === 'lost') {
        line.on.onBroken()
        assert.deepEqual(line.closed, [])
        line.on.onLost('gone')
      } else if (end === 'assistant') line.on.onMessage({ type: 'ended', reason: 'hung-up', why: null })
      else hangUp()
      line.on.onLost('late')
      hangUp()
      assert.deepEqual(line.closed, [connected])
    }
  })
}
