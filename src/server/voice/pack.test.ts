// The voice pack's download, with files of a few bytes from nowhere.
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getPack, isHere, removePack, SIZE, unsupported, voices } from './pack'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-pack-'))
afterEach(() => fs.rmSync(path.join(dir, 'voice'), { recursive: true, force: true }))
const pack = path.join(dir, 'voice')

const file = (name: string, bytes: number, more = {}) => ({
  name,
  from: 'nowhere',
  url: `https://example.com/${name}`,
  sha: { algorithm: 'sha256' as const, hash: Buffer.from(name.padEnd(32)).toString('hex') },
  to: name,
  bytes,
  ...more,
})
/** writes the name into the file, and notes what it was asked for */
function source(asked: string[], fails?: string) {
  return async (f: { name: string }, to: string, o?: { progress?: (part: number | null) => void }) => {
    asked.push(f.name)
    if (f.name === fails) throw new Error('No connection.')
    o?.progress?.(0.5)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    if (f.name.endsWith('.tgz')) {
      const from = fs.mkdtempSync(path.join(dir, 'tar-'))
      fs.mkdirSync(path.join(from, 'package'))
      fs.writeFileSync(path.join(from, 'package/index.js'), 'hello')
      execFileSync('/usr/bin/tar', ['-czf', to, '-C', from, 'package'])
    } else fs.writeFileSync(to, f.name)
  }
}

test('everything lands where it belongs, and a pack counts only when all of it is there', async () => {
  const files = [file('a.tgz', 100, { to: 'lib/a', unpack: true }), file('b', 300, { to: 'sub/b' })]
  const seen: number[] = []
  assert.equal(isHere(pack), false)
  await getPack({ dir: pack, files, get: source([]) as never, progress: (n) => seen.push(n) })
  assert.deepEqual(seen, [0, 50, 100, 250, 400])
  assert.equal(fs.readFileSync(path.join(pack, 'lib/a/index.js'), 'utf8'), 'hello')
  assert.equal(fs.readFileSync(path.join(pack, 'sub/b'), 'utf8'), 'b')
  assert.equal(fs.existsSync(path.join(pack, 'archives')), false)
  assert.equal(isHere(pack), true)
  removePack(pack)
  assert.equal(fs.existsSync(pack), false)
})

test('a download that was cut off goes on where it was', async () => {
  const files = [file('a', 100), file('b', 300), file('c', 50)]
  await assert.rejects(getPack({ dir: pack, files, get: source([], 'b') as never }), /No connection/)
  assert.equal(isHere(pack), false)
  const asked: string[] = []
  const seen: number[] = []
  await getPack({ dir: pack, files, get: source(asked) as never, progress: (n) => seen.push(n) })
  assert.deepEqual(asked, ['b', 'c'])
  assert.equal(seen[0], 100)
  assert.equal(isHere(pack), true)
})

test('one that was cancelled, or has no room, says so', async () => {
  await assert.rejects(getPack({ dir: pack, files: [file('a', 1)], get: source([]) as never, signal: AbortSignal.abort() }), /Stopped/)
  await assert.rejects(getPack({ dir: pack, files: [file('a', 1e18)], get: source([]) as never }), /enough free space/)
})

test('which Macs, how much, and which voices', () => {
  assert.equal(unsupported('darwin', 'arm64'), null)
  assert.match(unsupported('darwin', 'x64')!, /Apple silicon/)
  assert.match(unsupported('linux', 'arm64')!, /Mac/)
  assert.ok(SIZE > 7e8 && SIZE < 8e8)
  assert.equal(voices[0].id, 'alba')
})
