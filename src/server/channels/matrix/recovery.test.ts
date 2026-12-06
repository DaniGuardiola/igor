import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileCheckpoint, messageRecovery, type Checkpoint, type Page } from './recovery'

type Ev = { event_id: string }

/** A fake room history: events in order; tokens are positions "t<n>". */
function room(ids: string[]) {
  const events = ids.map((event_id) => ({ event_id }))
  return {
    events,
    page(from: string | null, dir: 'b' | 'f', limit = 2): Promise<Page<Ev>> {
      const head = events.length
      if (dir === 'b') {
        const pos = from ? Number(from.slice(1)) : head
        const start = Math.max(0, pos - limit)
        const chunk = events.slice(start, pos).reverse()
        return Promise.resolve({ start: `t${pos}`, end: chunk.length ? `t${start}` : undefined, chunk })
      }
      const pos = Number(from!.slice(1))
      const chunk = events.slice(pos, pos + limit)
      return Promise.resolve({ start: `t${pos}`, end: `t${pos + chunk.length}`, chunk })
    },
  }
}

function memCheckpoint(initial: string | null = null): Checkpoint & { value: string | null } {
  const c = {
    value: initial,
    load: async () => c.value,
    save: async (v: string) => {
      c.value = v
    },
  }
  return c
}

test('first start with no checkpoint and no seen ids starts at the room head (no replay)', async () => {
  const r = room(['$1', '$2', '$3'])
  const got: string[] = []
  const cp = memCheckpoint()
  const rec = messageRecovery<Ev>({ checkpoint: cp, hasSeenAny: () => false, page: r.page, seen: () => false, receive: async (e) => void got.push(e.event_id) })
  await rec.poll()
  assert.deepEqual(got, [])
  assert.equal(cp.value, 't3')
  r.events.push({ event_id: '$4' }, { event_id: '$5' }, { event_id: '$6' })
  await rec.poll()
  assert.deepEqual(got, ['$4', '$5', '$6'])
  assert.equal(cp.value, 't6')
})

test('first start with seen ids recovers the offline gap back to the last seen event, in order', async () => {
  const r = room(['$1', '$2', '$3', '$4', '$5'])
  const seen = new Set(['$1', '$2'])
  const got: string[] = []
  const rec = messageRecovery<Ev>({
    checkpoint: memCheckpoint(),
    hasSeenAny: () => true,
    page: r.page,
    seen: (e) => seen.has(e.event_id),
    receive: async (e) => void got.push(e.event_id),
  })
  await rec.poll()
  assert.deepEqual(got, ['$3', '$4', '$5'])
})

test('restart resumes from the checkpoint without replaying', async () => {
  const r = room(['$1', '$2', '$3', '$4'])
  const got: string[] = []
  const rec = messageRecovery<Ev>({ checkpoint: memCheckpoint('t2'), hasSeenAny: () => true, page: r.page, seen: () => false, receive: async (e) => void got.push(e.event_id) })
  await rec.poll()
  assert.deepEqual(got, ['$3', '$4'])
})

test('a failing event keeps the checkpoint before it and is retried on the next poll', async () => {
  const r = room(['$1', '$2', '$3'])
  const cp = memCheckpoint('t0')
  const got: string[] = []
  let fail = true
  const rec = messageRecovery<Ev>({
    checkpoint: cp,
    hasSeenAny: () => true,
    page: (f, d) => r.page(f, d, 10),
    seen: () => false,
    receive: async (e) => {
      if (e.event_id === '$2' && fail) throw new Error('boom')
      got.push(e.event_id)
    },
  })
  await assert.rejects(rec.poll(), /admission failed for \$2: boom/)
  assert.equal(cp.value, 't0')
  fail = false
  await rec.poll()
  // $1 is offered again; the caller's seen-dedupe makes that harmless
  assert.deepEqual(got, ['$1', '$1', '$2', '$3'])
  assert.equal(cp.value, 't3')
})

test('concurrent polls share one pass and trigger exactly one more', async () => {
  const r = room(['$1'])
  let pages = 0
  const rec = messageRecovery<Ev>({
    checkpoint: memCheckpoint('t0'),
    hasSeenAny: () => true,
    page: (f, d) => {
      pages++
      return r.page(f, d)
    },
    seen: () => false,
    receive: async () => {},
  })
  await Promise.all([rec.poll(), rec.poll(), rec.poll()])
  assert.ok(pages <= 4, `pages=${pages}`)
  await rec.stop()
  await rec.poll() // no-op after stop
})

test('file checkpoint keeps its format and ignores another room', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'igor-cp-'))
  try {
    const path = join(dir, 'messages-checkpoint.json')
    const cp = fileCheckpoint(path, '!room:x')
    assert.equal(await cp.load(), null)
    await cp.save('s123')
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { room: '!room:x', cursor: 's123' })
    assert.equal(await cp.load(), 's123')
    assert.equal(await fileCheckpoint(path, '!other:x').load(), null)
    assert.equal(await fileCheckpoint(path, '!other:x').sameRoom(), false)
    await writeFile(path, '{"room":"!room:x"}')
    await assert.rejects(cp.load(), /Invalid Matrix message checkpoint/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
