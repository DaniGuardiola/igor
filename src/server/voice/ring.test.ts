import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sleep, waitFor } from '../threads/testkit'
import { createRings } from './ring'

const who = { chat: 'main', from: 'Juniper', avatar: null, folder: 'juniper', path: '/a/juniper', ringtone: 'ripple' as const }
const reason = { topic: 'Rain on Saturday', opening: 'Hi, it’s me.', brief: 'The forecast changed.' }
const setUp = (times = {}) => {
  let changes = 0
  const rings = createRings(() => changes++, { phoneMs: 60, ringMs: 150, unlockMs: 100, ...times })
  return { rings, changes: () => changes }
}

test('a phone that rings keeps the computers quiet, and nobody there is a missed call', async () => {
  const { rings } = setUp()
  const over = rings.begin(who, reason, true)
  const { id } = rings.now!
  assert.deepEqual([rings.now!.isLoud, rings.now!.topic], [false, 'Rain on Saturday'])
  const ms = rings.said(id, 'rings')!
  assert.ok(ms > 100 && ms <= 150)
  await sleep(90)
  assert.equal(rings.now!.isLoud, false)
  assert.equal(await over, 'missed')
  assert.deepEqual([rings.now, rings.isOn, rings.said(id, 'rings'), rings.said(id, 'decline')], [null, false, null, null])
})

test('no phone says that it rings: the computers do, for as long, until one gets through after all', async () => {
  const { rings, changes } = setUp()
  const from = Date.now()
  const over = rings.begin(who, reason, true)
  await waitFor(() => rings.now!.isLoud)
  assert.equal(changes(), 2)
  assert.ok(rings.said(rings.now!.id, 'rings'))
  assert.equal(rings.now!.isLoud, false)
  assert.equal(await over, 'missed')
  assert.ok(Date.now() - from >= 200)
})

test('without a phone to try, the computers ring at once', async () => {
  const { rings } = setUp()
  const over = rings.begin(who, reason, false)
  assert.equal(rings.now!.isLoud, true)
  assert.throws(() => void rings.begin(who, reason, false), /rings already/)
  assert.equal(rings.said(rings.now!.id, 'decline'), 0)
  assert.equal(await over, 'declined')
})

test('who picks up on a locked phone has a while to unlock it, and nothing rings meanwhile', async () => {
  const { rings } = setUp()
  const over = rings.begin(who, reason, true)
  const { id } = rings.now!
  rings.said(id, 'rings')
  assert.equal(rings.said(id, 'answer'), 100)
  assert.deepEqual([rings.now, rings.isOn], [null, true])
  assert.equal(rings.said(id, 'answer'), null, 'another device is too late')
  assert.equal(rings.said(id, 'rings'), null)
  await sleep(70)
  assert.equal(rings.pickUp('main', id), reason)
  assert.equal(await over, 'answered')
  assert.equal(rings.pickUp('main', id), null, 'only once')

  const again = rings.begin(who, reason, true)
  rings.said(rings.now!.id, 'answer')
  assert.equal(await again, 'missed', 'they didn’t unlock it')
})

test('they call the assistant that calls them; and who is a moment too late still hears why it rang', async () => {
  const { rings } = setUp()
  const over = rings.begin(who, reason, true)
  assert.equal(rings.pickUp('another', undefined), null)
  assert.equal(rings.pickUp('main', undefined), reason)
  assert.equal(await over, 'answered')

  const missed = rings.begin(who, reason, true)
  const { id } = rings.now!
  rings.stop('missed')
  assert.equal(await missed, 'missed')
  assert.equal(rings.pickUp('main', undefined), null, 'any call after that is one like all')
  assert.equal(rings.pickUp('main', id), reason)

  const stopped = rings.begin(who, reason, true)
  rings.stop()
  assert.equal(await stopped, 'stopped')

  const declined = rings.begin(who, reason, true)
  const no = rings.now!.id
  rings.said(no, 'decline')
  await declined
  assert.equal(rings.pickUp('main', no), null)
})
