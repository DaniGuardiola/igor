import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, test, type TestContext } from 'node:test'
import { paths } from '../config'
import { createCatalogue, type CatalogueOptions } from './catalogue'
import { type Pack, packFile } from './pack'
import { entry, folder, pack, publisher, tempDir } from './testkit'

const one = pack()
const two = pack({ version: '2.0.0' })
const zebra = pack({ id: 'zebra', name: 'Zebra' })
const alps = pack({ id: 'alps', name: 'Alps' })
const cache = path.join(paths.cache, 'plugins.json')

afterEach(() => fs.rmSync(cache, { force: true }))

async function setup(t: TestContext) {
  const hub = await publisher()
  t.after(hub.close)
  return { hub, look: (o: CatalogueOptions = {}) => createCatalogue({ base: hub.url, own: { app: tempDir() }, ...o }) }
}

/** plugins/ of the app, as its build writes it */
function shipped(n: number, packs: Pack[]) {
  const app = tempDir()
  fs.mkdirSync(path.join(app, 'packs'))
  fs.writeFileSync(path.join(app, 'index.json'), JSON.stringify({ n, plugins: packs.map((p) => entry(p, null)), pulled: {} }))
  for (const p of packs) fs.writeFileSync(path.join(app, packFile(p.manifest.id, p.sha256)), p.bytes)
  return { app }
}

test('ours first, then the others by name; downloads what is in the list', async (t) => {
  const { hub, look } = await setup(t)
  const c = look()
  assert.deepEqual(c.entries(), [])
  let changes = 0
  const stop = c.onChange(() => changes++)
  hub.publish(5, [
    [one, 'acme'],
    [alps, 'acme'],
    [zebra, null],
  ])
  await c.refresh()
  assert.deepEqual(
    c.entries().map((e) => [e.manifest.id, e.by]),
    [
      ['zebra', null],
      ['alps', 'acme'],
      ['tides', 'acme'],
    ],
  )
  assert.equal(changes, 1)
  assert.deepEqual(await c.fetchPack(c.find('tides')!), one)
  assert.equal(c.find('nope'), null)
  stop()
  hub.publish(6, [])
  await c.refresh(true)
  assert.equal(changes, 1)
  assert.equal(c.find('tides'), null)
})

test('looks again only after a while, and asks for what is new', async (t) => {
  const { hub, look } = await setup(t)
  hub.publish(5, [[one, 'acme']])
  const c = look()
  await Promise.all([c.refresh(), c.refresh(), c.refresh(true)])
  await c.refresh()
  assert.equal(hub.asked.length, 1)
  await c.refresh(true)
  assert.equal(hub.asked.length, 2)
  assert.match(hub.asked[1].etag!, /^"/)
  assert.equal(c.entries().length, 1, 'a 304 changes nothing')
})

test('without internet, or with nonsense, the last good one stays, also after a restart', async (t) => {
  const { hub, look } = await setup(t)
  hub.publish(5, [[one, 'acme']])
  await look().refresh()
  const c = look()
  assert.equal(c.find('tides')!.sha256, one.sha256)
  for (const index of ['<html>', '{}', '{"n":6,"plugins":{},"pulled":{}}']) {
    hub.index = index
    await c.refresh(true)
    assert.equal(c.entries().length, 1, index)
  }
  hub.close()
  await c.refresh(true)
  assert.equal(c.entries().length, 1)
  assert.deepEqual(createCatalogue({ base: 'http://127.0.0.1:1', own: { app: tempDir() } }).entries(), [], 'what came from elsewhere is not from here')
})

test('the same failure to look is told once', async (t) => {
  const { hub, look } = await setup(t)
  const lines: string[] = []
  const print = console.log
  t.after(() => (console.log = print))
  console.log = (line: string) => void lines.push(line)
  const c = look({ base: `${hub.url}/nowhere` })
  await c.refresh(true)
  await c.refresh(true)
  assert.equal(lines.filter((l) => l.includes('GitHub answered 404')).length, 1)
})

test('one that is broken, from a later igor, or in the way of a built-in is left out; the others stay', async (t) => {
  const { hub, look } = await setup(t)
  const good = entry(one)
  const manifest = (m: object) => ({ ...good, manifest: { ...one.manifest, ...m } })
  hub.index = JSON.stringify({
    n: 5,
    pulled: {},
    plugins: [
      null,
      {},
      manifest({ id: 'future', api: 2 }),
      manifest({ id: 'get' }),
      manifest({ id: 'inside', hosts: undefined, builtin: true }),
      manifest({ id: 'mail' }),
      { ...manifest({ id: 'elsewhere' }), source: 'javascript:alert(1)' },
      { ...good, later: 'a field this igor does not know' },
    ],
  })
  const c = look()
  await c.refresh()
  assert.deepEqual(c.entries(), [good])
})

test('of ours, the newer list counts; the others are only in the fetched one', async (t) => {
  const { hub, look } = await setup(t)
  const ids = (c: ReturnType<typeof look>) => c.entries().map((e) => `${e.manifest.id} ${e.manifest.version}`)
  const c = look({ own: shipped(10, [two]) })
  assert.deepEqual(ids(c), ['tides 2.0.0'], 'before the first look')
  const before = hub.asked.length
  assert.deepEqual(await c.fetchPack(c.find('tides')!), two)
  assert.equal(hub.asked.length, before, 'it came with igor')

  hub.publish(9, [
    [one, null],
    [alps, 'acme'],
  ])
  await c.refresh()
  assert.deepEqual(ids(c), ['tides 2.0.0', 'alps 1.0.0'], 'an older list takes nothing back')
  hub.publish(11, [
    [one, null],
    [alps, 'acme'],
  ])
  await c.refresh(true)
  assert.deepEqual(ids(c), ['tides 1.0.0', 'alps 1.0.0'], 'a newer one does')
  hub.publish(12, [
    [one, null],
    [two, 'acme'],
  ])
  await c.refresh(true)
  assert.deepEqual(ids(c), ['tides 1.0.0'], 'nobody takes the id of one of ours')
})

test('pulled: not offered any more, and why', async (t) => {
  const { hub, look } = await setup(t)
  hub.publish(5, [[one, 'acme']], { tides: 'It sent your places elsewhere.' })
  const c = look()
  await c.refresh()
  assert.deepEqual([c.find('tides'), c.pulled('tides'), c.pulled('alps'), c.pulled('constructor')], [null, 'It sent your places elsewhere.', null, null])
  hub.publish(6, [[one, 'acme']])
  await c.refresh(true)
  assert.ok(c.find('tides'))
  assert.equal(c.pulled('tides'), null)
})

test('a pack is what was approved, and what the list said about it', async (t) => {
  const { hub, look } = await setup(t)
  hub.publish(5, [[one, 'acme']])
  const c = look()
  await c.refresh()
  const e = c.find('tides')!
  const file = packFile('tides', one.sha256)
  hub.packs.set(file, two.bytes)
  await assert.rejects(c.fetchPack(e), /isn’t what was approved/)
  hub.packs.delete(file)
  await assert.rejects(c.fetchPack(e), /GitHub answered 404/)
  hub.packs.set(file, 'x'.repeat(1_000_000))
  await assert.rejects(c.fetchPack(e), /too big/)
  // a list that says less than the plugin does
  hub.packs.set(file, one.bytes)
  await assert.rejects(c.fetchPack({ ...e, manifest: { ...e.manifest, hosts: ['api.example.org'] } }), /isn’t what the list said/)
})

test('in a checkout the folders are ours, whatever is published, and saving one is a new version', async (t) => {
  const { hub, look } = await setup(t)
  const checkout = tempDir()
  folder({}, {}, path.join(checkout, 'tides'))
  folder({ id: 'inside', hosts: undefined, builtin: true }, {}, path.join(checkout, 'inside'))
  folder({ id: 'other' }, {}, path.join(checkout, 'wrongname'))
  folder({ tools: 1 }, {}, path.join(checkout, 'broken'))
  hub.publish(
    1e9,
    [
      [two, null],
      [alps, 'acme'],
      [zebra, null],
    ],
    { alps: 'No.' },
  )
  const c = look({ own: { checkout }, watch: true })
  await c.refresh()
  assert.deepEqual(
    c.entries().map((e) => e.sha256),
    [one.sha256],
  )
  assert.equal(c.pulled('alps'), 'No.')

  const changed = new Promise<void>((ok) => c.onChange(ok))
  // macOS tells about changes from the moment it started watching, which is a little later
  const saving = setInterval(() => folder({ version: '2.0.0' }, {}, path.join(checkout, 'tides')), 400)
  await changed
  clearInterval(saving)
  assert.deepEqual(await c.fetchPack(c.find('tides')!), two)
})
