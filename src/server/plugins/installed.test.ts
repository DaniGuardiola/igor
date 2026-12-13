import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import { paths } from '../config'
import { installed } from './installed'
import { entry, pack } from './testkit'

const one = pack()
const two = pack({ version: '2.0.0' }, { 'more.ts': 'export {}\n' })
const at = (...p: string[]) => path.join(paths.plugins, ...p)

afterEach(() => fs.rmSync(paths.plugins, { recursive: true, force: true }))

test('a prepared one is beside the one in use until it takes over', () => {
  assert.deepEqual(installed.all(), [])
  const ready = installed.prepare(entry(one), one)
  assert.equal(installed.get('tides'), null)
  assert.equal(ready.dir, at('.new-tides'))

  installed.use('tides')
  const is = installed.get('tides')!
  assert.deepEqual(is, { manifest: one.manifest, dir: at('tides'), sha256: one.sha256, by: 'acme', source: entry(one).source })
  assert.equal(fs.statSync(at('tides', 'installed.json')).mode & 0o777, 0o600)

  installed.prepare(entry(two), two)
  assert.equal(installed.get('tides')!.sha256, one.sha256)
  installed.discard('tides')
  assert.throws(() => installed.use('tides'), /no tides to use/)
  assert.deepEqual(installed.all(), [is])

  installed.prepare(entry(two), two)
  installed.use('tides')
  assert.equal(installed.get('tides')!.manifest.version, '2.0.0')
  // and back: the other way round is the same
  installed.prepare(entry(one), one)
  installed.use('tides')
  assert.deepEqual(installed.all(), [is])
  assert.equal(fs.existsSync(at('tides', 'more.ts')), false, 'nothing of the one before is left')
  assert.deepEqual(fs.readdirSync(paths.plugins), ['tides'])

  installed.remove('tides')
  assert.deepEqual(fs.readdirSync(paths.plugins), [])
})

test('an update that did not start is remembered, until another one takes over', () => {
  installed.prepare(entry(one), one)
  installed.use('tides')
  installed.skip('tides', two.sha256)
  assert.equal(installed.get('tides')!.skipped, two.sha256)
  installed.prepare(entry(two), two)
  installed.use('tides')
  assert.equal('skipped' in installed.get('tides')!, false)
})

test('a folder igor did not finish is never used', () => {
  installed.prepare(entry(one), one)
  // stopped while writing: installed.json is the last file
  fs.rmSync(at('.new-tides', 'installed.json'))
  assert.throws(() => installed.use('tides'), /no tides to use/)
  fs.renameSync(at('.new-tides'), at('tides'))
  assert.deepEqual([installed.get('tides'), installed.all()], [null, []])
  fs.rmSync(at('tides'), { recursive: true })

  // stopped between the renames
  installed.prepare(entry(one), one)
  installed.use('tides')
  installed.prepare(entry(two), two)
  fs.renameSync(at('tides'), at('.old-tides'))
  assert.equal(installed.all()[0].sha256, one.sha256)
  assert.equal(installed.get('tides')!.dir, at('tides'))
  installed.use('tides')
  assert.equal(installed.get('tides')!.sha256, two.sha256)
})

test('an id is never a way to another folder', () => {
  for (const id of ['../plugins', '.new-tides', '', 'a/b']) assert.equal(installed.get(id), null)
})
