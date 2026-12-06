import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { folderNow, watchFiles } from './replaced'

function setUp(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-replaced-')))
  const make = (at: string) => {
    fs.mkdirSync(path.join(at, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(at, 'server'))
    for (const f of ['bin/bun', 'bin/igor', 'server/main.mjs', 'version.json']) fs.writeFileSync(path.join(at, f), '')
    return at
  }
  const app = make(path.join(dir, 'igor'))
  const home = path.join(dir, 'home')
  fs.mkdirSync(home)
  const seen: string[] = []
  const stop = watchFiles(
    { updated: () => seen.push('updated'), moved: (to) => seen.push(`moved ${path.relative(dir, to)}`), gone: () => seen.push('gone') },
    { app, home, everyMs: 10, patienceMs: 150 },
  )
  t.after(() => {
    stop()
    fs.rmSync(dir, { recursive: true })
  })
  return { dir, app, home, make, seen, wait: (ms: number) => new Promise((r) => setTimeout(r, ms)) }
}

test('nothing changed, nothing happens', async (t) => {
  const { seen, wait } = setUp(t)
  await wait(60)
  assert.deepEqual(seen, [])
})

test('another version in its place: said until igor starts again, and not while it is being copied', async (t) => {
  const { app, dir, make, seen, wait } = setUp(t)
  fs.renameSync(app, path.join(dir, 'old'))
  fs.mkdirSync(app)
  fs.writeFileSync(path.join(app, 'version.json'), '')
  await wait(60)
  assert.deepEqual(seen, [], 'half a copy')
  fs.rmSync(app, { recursive: true })
  make(app)
  await wait(80)
  assert.ok(seen.length > 1)
  assert.deepEqual([...new Set(seen)], ['updated'])
})

test('moved to another folder', { skip: process.platform !== 'darwin' }, async (t) => {
  const { app, dir, seen, wait } = setUp(t)
  fs.renameSync(app, path.join(dir, 'elsewhere'))
  await wait(60)
  assert.deepEqual(seen, [], 'an update may be under way')
  await wait(200)
  assert.deepEqual([...new Set(seen)], ['moved elsewhere'])
})

test('deleted, or in the Trash', async (t) => {
  for (const to of [null, '.Trash/igor']) {
    const { app, dir, seen, wait } = setUp(t)
    if (to) fs.mkdirSync(path.join(dir, '.Trash'))
    if (to) fs.renameSync(app, path.join(dir, to))
    else fs.rmSync(app, { recursive: true })
    await wait(260)
    assert.deepEqual(seen, ['gone'], String(to))
  }
})

test("igor's home was thrown away while it runs", async (t) => {
  const { home, seen, wait } = setUp(t)
  fs.rmSync(home, { recursive: true })
  await wait(60)
  assert.deepEqual(seen, ['gone'])
})

test('a folder is found by what it is, not by its name', { skip: process.platform !== 'darwin' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-folder-')))
  const id = fs.statSync(dir)
  fs.renameSync(dir, `${dir}-2`)
  assert.equal(folderNow(id), `${dir}-2`)
  fs.rmdirSync(`${dir}-2`)
  assert.equal(folderNow(id), null)
})
