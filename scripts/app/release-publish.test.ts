// Runs release-publish.sh in a folder of its own against a pretend GitHub (a `gh` that keeps its state in
// a file and can fail at a given call), to see that stopping anywhere leaves nothing half public and that
// running it again finishes the job.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'

const GH = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const file = process.env.STATE, s = JSON.parse(fs.readFileSync(file)), a = process.argv.slice(2)
const save = () => fs.writeFileSync(file, JSON.stringify(s))
const opt = (name) => a[a.indexOf(name) + 1], field = (k) => a.find((x) => x.startsWith(k + '='))?.slice(k.length + 1)
const method = a.includes('--method') ? opt('--method') : 'GET'
const route = a[0] === 'release' ? 'create' : a.find((x) => x.startsWith('repos/')).replace('repos/o/r/', '').replace(/\\?.*/, '')
const call = method + ' ' + route.replace(/\\d+/, 'N')
s.calls.push(call)
save()
if (process.env.FAIL === call) { console.error('pretend failure'); process.exit(1) }
const jq = (value) => {
  const r = require('node:child_process').spawnSync('jq', ['-r', opt('--jq')], { input: JSON.stringify(value), encoding: 'utf8' })
  process.stdout.write(r.stdout); process.exitCode = r.status
}
const release = s.releases.find((r) => String(r.id) === route.split('/')[1])
if (call === 'GET releases') jq(s.releases)
else if (call === 'GET create') {
  const assets = a.filter((x) => x.startsWith('build/release/') && fs.existsSync(x)).map((f) => ({
    name: path.basename(f), digest: 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') }))
  if (process.env.LOSE) assets.pop()
  s.releases.push({ id: s.next++, tag_name: a[2], draft: a.includes('--draft'), target: opt('--target'), notes: fs.readFileSync(opt('--notes-file'), 'utf8'), assets })
  save()
} else if (call === 'GET releases/N') jq(release)
else if (call === 'DELETE releases/N') { if (!release.draft) throw new Error('deleting a public release'); s.releases.splice(s.releases.indexOf(release), 1); save() }
else if (call === 'PATCH releases/N') { release.draft = false; save() }
else if (call === 'GET contents') jq(s.feed ? [{ name: 'appcast.xml', sha: 'sha1' }] : [])
else if (call === 'PUT contents/appcast.xml') {
  if (s.feed && field('sha') !== 'sha1') throw new Error('needs the hash')
  s.feed = Buffer.from(field('content'), 'base64').toString(); save()
} else if (call === 'POST pages/builds') { s.built = true; save() }
else throw new Error('unexpected: ' + call)
`

interface State {
  calls: string[]
  next: number
  releases: { id: number; tag_name: string; draft: boolean; target?: string; notes?: string; assets?: { name: string }[] }[]
  feed: string | null
  built: boolean
}

function setup(t: TestContext, releases: State['releases'] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-publish-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  for (const sub of ['scripts/app', 'build/release', 'bin']) fs.mkdirSync(path.join(dir, sub), { recursive: true })
  for (const file of ['release-publish.sh', 'release.ts']) fs.copyFileSync(path.join(import.meta.dirname, file), path.join(dir, 'scripts/app', file))
  const write = (file: string, text: string, mode = 0o644) => fs.writeFileSync(path.join(dir, file), text, { mode })
  write('package.json', '{"version":"0.2.0","type":"module"}')
  write('CHANGELOG.md', '## 0.2.0\n\n- News\n')
  write('build/release/igor-0.2.0-arm64.dmg', 'dmg')
  write('build/release/igor.dmg', 'dmg')
  write('build/release/igor.apk', 'apk')
  write('build/release/appcast.xml', '<feed/>')
  spawnSync('sh', ['-c', 'shasum -a 256 *.dmg > SHA256SUMS'], { cwd: path.join(dir, 'build/release') })
  write('bin/gh', GH, 0o755)
  write('bin/package.json', '{"type":"commonjs"}')
  write('bin/curl', '#!/bin/sh\necho old\n', 0o755) // Pages never catches up: only a warning
  write('bin/sleep', '#!/bin/sh\n', 0o755)
  const stateFile = path.join(dir, 'state.json')
  fs.writeFileSync(stateFile, JSON.stringify({ calls: [], next: 10, releases, feed: null, built: false } satisfies State))
  return (env: Record<string, string> = {}) => {
    const r = spawnSync('bash', [path.join(dir, 'scripts/app/release-publish.sh')], {
      encoding: 'utf8',
      env: { PATH: `${dir}/bin:${process.env.PATH}`, STATE: stateFile, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'abc', VERSION: '0.2.0', UPDATE_FEED: 'https://f', ...env },
    })
    return { ok: r.status === 0, output: r.stdout + r.stderr, state: JSON.parse(fs.readFileSync(stateFile, 'utf8')) as State }
  }
}

const skip = spawnSync('jq', ['--version']).status !== 0 && 'needs jq'

test('publishes the release whole, then the feed; a second run changes nothing public', { skip }, (t) => {
  const run = setup(t, [
    { id: 1, tag_name: 'v0.1.0', draft: false },
    { id: 2, tag_name: 'v0.2.0', draft: true },
  ])
  const first = run()
  assert.ok(first.ok, first.output)
  assert.match(first.output, /::warning::/)
  assert.deepEqual(
    first.state.releases.map((r) => [r.id, r.tag_name, r.draft]),
    [
      [1, 'v0.1.0', false],
      [10, 'v0.2.0', false],
    ],
  )
  const { assets, notes, target } = first.state.releases[1]!
  assert.deepEqual(
    assets!.map((a) => a.name),
    ['igor-0.2.0-arm64.dmg', 'igor.dmg', 'igor.apk', 'SHA256SUMS'],
  )
  assert.equal(notes!.trim(), '- News')
  assert.equal(target, 'abc')
  assert.equal(first.state.feed, '<feed/>')
  assert.ok(first.state.built)
  const second = run()
  assert.ok(second.ok, second.output)
  assert.deepEqual(second.state.releases, first.state.releases)
})

for (const FAIL of ['GET releases', 'GET create', 'GET releases/N', 'PATCH releases/N', 'GET contents', 'PUT contents/appcast.xml', 'POST pages/builds'])
  test(`stopping at "${FAIL}" is harmless, and the next run finishes`, { skip }, (t) => {
    const run = setup(t)
    const stopped = run({ FAIL })
    assert.ok(!stopped.ok, stopped.output)
    // the feed never points at something that isn't public
    const isPublic = stopped.state.releases.some((r) => !r.draft)
    assert.ok(isPublic || !stopped.state.feed)
    assert.equal(/Run this workflow again to finish/.test(stopped.output), isPublic)
    const done = run()
    assert.ok(done.ok, done.output)
    assert.deepEqual(
      done.state.releases.map((r) => r.draft),
      [false],
    )
    assert.ok(done.state.feed && done.state.built)
  })

test('a release GitHub has only part of stays a draft', { skip }, (t) => {
  const { ok, output, state } = setup(t)({ LOSE: '1' })
  assert.ok(!ok)
  assert.match(output, /different files/)
  assert.deepEqual(
    state.releases.map((r) => r.draft),
    [true],
  )
  assert.equal(state.feed, null)
})
