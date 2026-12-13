// Seen-id dedupe, outbox ordering/retries, typing sender, and the channel store (temp dirs + db).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { seenStore } from './seen'
import { createOutbox } from './outbox'
import { typingSender } from './typing'

const home = mkdtempSync(join(tmpdir(), 'igor-home-'))
process.env.IGOR_HOME = home
const { openDb } = await import('../../db')
const { listChannels, setChannelAgent, upsertChannel, configProblem } = await import('./store')
test.after(() => rmSync(home, { recursive: true, force: true }))

test('seen ids dedupe per channel', () => {
  const db = new DatabaseSync(':memory:')
  const a = seenStore(db, 'matrix-a')
  const b = seenStore(db, 'matrix-b')
  assert.equal(a.any(), false)
  a.add('$event1')
  assert.equal(a.has('$event1'), true)
  assert.equal(b.has('$event1'), false)
  a.add('$event1') // idempotent
  assert.equal(b.any(), false)
  b.add('$other')
  assert.equal(b.has('$other'), true)
  assert.equal(b.any(), true)
  a.prune() // keeps recent rows
  assert.equal(a.has('$event1'), true)
})

test('outbox: in order, waits while disconnected, retries, drops permanent failures', async () => {
  let ready = false
  const sent: string[] = []
  const dropped: string[] = []
  let flaky = 2
  const ob = createOutbox({
    ready: () => ready,
    isPermanent: (e) => (e as Error).message === 'forbidden',
    onDrop: (i, why) => dropped.push(`${i.label}:${why}`),
    backoff: () => 5,
  })
  ob.push({ label: 'a', send: async () => void sent.push('a') })
  ob.push({
    label: 'b',
    send: async () => {
      if (flaky-- > 0) throw new Error('network')
      sent.push('b')
    },
  })
  ob.push({
    label: 'c',
    send: async () => {
      throw new Error('forbidden')
    },
  })
  ob.push({ label: 'd', send: async () => void sent.push('d') })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(sent.length, 0) // not connected yet
  ready = true
  await ob.drain(5_000)
  assert.deepEqual(sent, ['a', 'b', 'd'])
  assert.deepEqual(dropped, ['c:forbidden'])
  await ob.stop()
  ob.push({ label: 'late', send: async () => void sent.push('late') })
  assert.equal(ob.size(), 0)
})

test('outbox: bounded size and max age', async () => {
  let t = 0
  const dropped: string[] = []
  const ob = createOutbox({ ready: () => false, onDrop: (i, why) => dropped.push(`${i.label}:${why}`), maxItems: 2, maxAgeMs: 1000, now: () => t })
  for (const l of ['1', '2', '3', '4']) ob.push({ label: l, send: async () => {} })
  assert.deepEqual(dropped, ['2:outbox full', '3:outbox full'])
  t = 5000
  await ob.drain(3000)
  await ob.stop()
  assert.ok(dropped.includes('1:gave up after waiting too long'))
})

test('outbox: one that fails for ever while connected lets the others go', async () => {
  const sent: string[] = []
  const dropped: string[] = []
  const ob = createOutbox({ ready: () => true, onDrop: (i, why) => dropped.push(`${i.label}:${why}`), backoff: () => 0 })
  ob.push({ label: 'a', keep: true, send: () => Promise.reject(new Error('500')) })
  ob.push({ label: 'b', keep: true, send: async () => void sent.push('b') })
  await ob.drain(5_000)
  await ob.stop()
  assert.deepEqual([sent, dropped], [['b'], ['a:500']])
})

test('outbox: one that is kept waits as long as it takes; done runs once sent or dropped, not on stop', async () => {
  let t = 0
  let ready = false
  const done: string[] = []
  const dropped: string[] = []
  const ob = createOutbox({ ready: () => ready, onDrop: (i) => void dropped.push(i.label), maxAgeMs: 1000, now: () => t, isPermanent: () => true })
  const item = (label: string, o: { keep?: boolean; fail?: boolean } = {}) => ({
    label,
    keep: o.keep,
    send: async () => {
      if (o.fail) throw new Error('no')
    },
    done: () => void done.push(label),
  })
  ob.push(item('kept', { keep: true }))
  ob.push(item('old'))
  ob.push(item('bad', { keep: true, fail: true }))
  t = 7 * 86400_000
  await new Promise((r) => setTimeout(r, 50))
  ready = true
  await ob.drain(3000)
  assert.deepEqual(done, ['kept', 'old', 'bad'])
  assert.deepEqual(dropped, ['old', 'bad'])
  ready = false
  ob.push(item('left'))
  await ob.stop()
  assert.deepEqual(done, ['kept', 'old', 'bad'])
})

test('typing sender keeps the newest state, refreshes after 15 s and backs off on failure', async () => {
  let now = 0
  const calls: boolean[] = []
  let fail = false
  const set = typingSender(
    async (v) => {
      calls.push(v)
      if (fail) throw new Error('x')
    },
    () => now,
  )
  await set(true)
  await set(true) // no resend within 15 s
  assert.deepEqual(calls, [true])
  now = 16_000
  await set(true)
  assert.deepEqual(calls, [true, true])
  await set(false)
  assert.deepEqual(calls, [true, true, false])
  fail = true
  await assert.rejects(set(true))
  await set(true) // within backoff: skipped
  assert.equal(calls.length, 4)
})

test('channel rows: upsert inserts once and keeps the attached agent; one bot per agent', () => {
  const db = openDb(':memory:')
  const channelsDir = join(home, 'channels')
  const config = (bot: string, room: string) => ({
    homeserver: 'https://matrix.example.org',
    botUserId: bot,
    ownerUserId: '@owner:example.org',
    roomId: room,
    dataDir: join(channelsDir, bot.slice(1, bot.indexOf(':'))),
  })
  assert.equal(upsertChannel(db, { id: 'matrix-a', config: config('@bot1:example.org', '!r1:example.org') }), true)
  assert.equal(upsertChannel(db, { id: 'matrix-b', config: config('@bot2:example.org', '!r2') }), true)
  const first = listChannels(db).find((x) => x.id === 'matrix-a')!
  assert.equal(first.agentId, null)
  assert.equal(first.enabled, true)
  assert.equal(configProblem(first.config), null)
  assert.equal(configProblem(listChannels(db).find((x) => x.id === 'matrix-b')!.config), null) // v12 room ids have no server part

  // attaching survives a later upsert, which refreshes the config
  db.prepare("INSERT INTO agent (id, slug, name, model, created_at) VALUES ('ag1', 'ada', 'Ada', 'm', 'now')").run()
  setChannelAgent(db, 'matrix-a', 'ag1')
  assert.equal(upsertChannel(db, { id: 'matrix-a', config: config('@bot1:example.org', '!r9:example.org') }), false)
  const again = listChannels(db).find((x) => x.id === 'matrix-a')!
  assert.equal(again.agentId, 'ag1')
  assert.equal(again.config.roomId, '!r9:example.org')
  // one bot per agent
  setChannelAgent(db, 'matrix-b', 'ag1')
  assert.equal(listChannels(db).find((x) => x.id === 'matrix-a')!.agentId, null)
  assert.equal(listChannels(db).find((x) => x.id === 'matrix-b')!.agentId, 'ag1')
})
