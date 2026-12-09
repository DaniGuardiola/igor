import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  backupName,
  backupRunArgs,
  backupSpaceProblem,
  backupsToDelete,
  runBackup,
  CHORE_IDLE_MS,
  CHROME_IDLE_MS,
  emptyChores,
  imagesToPrune,
  listBackups,
  nextChore,
  parseFreed,
  parseMemorySample,
  WEEK,
} from './chores'

const now = Date.parse('2026-12-06T12:00:00Z')
const ago = (ms: number) => new Date(now - ms).toISOString()
const fresh = { ...emptyChores(), lastTidyAt: ago(1000), lastBackupAt: ago(1000) }
const base = { now, state: fresh, busy: null, takeover: false, idleMs: 2 * CHORE_IDLE_MS, chromeRssBytes: 1e9 }

test('nothing happens while busy or during a takeover', () => {
  const due = { ...base, state: emptyChores(), chromeRssBytes: 5e9 }
  assert.equal(nextChore({ ...due, busy: 'an assistant is working' }), null)
  assert.equal(nextChore({ ...due, takeover: true }), null)
  assert.equal(nextChore(base), null)
})

test('Chrome is recycled above 2 GB after 10 idle minutes, at most hourly', () => {
  const big = { ...base, chromeRssBytes: 3.5 * 1024 ** 3 }
  assert.equal(nextChore({ ...big, idleMs: CHROME_IDLE_MS - 1 }), null)
  assert.equal(nextChore({ ...big, idleMs: CHROME_IDLE_MS }), 'recycle-chrome')
  assert.equal(nextChore({ ...big, state: { ...fresh, lastChromeRecycleAt: ago(30 * 60_000) } }), null)
  assert.equal(nextChore({ ...base, chromeRssBytes: 1.9 * 1024 ** 3 }), null)
})

test('weekly tidy, then weekly backup, after 30 quiet minutes; a failure waits a day', () => {
  const due = { ...base, state: { ...emptyChores(), lastTidyAt: ago(WEEK + 1), lastBackupAt: ago(WEEK + 1) } }
  assert.equal(nextChore({ ...due, idleMs: CHORE_IDLE_MS - 1 }), null)
  assert.equal(nextChore(due), 'tidy')
  assert.equal(nextChore({ ...due, state: { ...due.state, lastTidyAt: ago(10) } }), 'backup')
  // tried an hour ago and failed: not again yet
  assert.equal(nextChore({ ...due, state: { ...due.state, tidyTriedAt: ago(3600_000), lastTidyAt: ago(10) } }), 'backup')
  assert.equal(nextChore({ ...due, state: { ...due.state, lastTidyAt: ago(10), backupTriedAt: ago(3600_000) } }), null)
  assert.equal(nextChore({ ...due, state: { ...due.state, lastTidyAt: ago(10), backupTriedAt: ago(25 * 3600_000) } }), 'backup')
})

test("images: all tags of igor's repo but the current one and :previous", () => {
  const lines = 'igor-computer:aaa\nigor-computer:bbb\nigor-computer:previous\nigor-computer:<none>\nother:aaa\n'
  assert.deepEqual(imagesToPrune(lines, ['igor-computer:bbb', 'igor-computer:previous'], 'igor-computer'), ['igor-computer:aaa'])
  assert.deepEqual(imagesToPrune(lines, ['', 'igor-computer:previous'], 'igor-computer'), ['igor-computer:aaa', 'igor-computer:bbb'])
})

test('backups: read-only volume, no network, caches and sign-ins left out; newest four kept', () => {
  const args = backupRunArgs('igor-computer-config', 'igor-computer:abc')
  assert.ok(args.includes('type=volume,source=igor-computer-config,target=/v,readonly'))
  assert.deepEqual(args.slice(args.indexOf('--network'), args.indexOf('--network') + 2), ['--network', 'none'])
  const script = args[args.length - 1]
  for (const ex of [
    "--exclude='./.claude/.credentials.json*'",
    "--exclude='./.codex/auth.json*'",
    "--exclude='./scratch'",
    "--exclude='node_modules'",
    "--exclude='./chrome/*/Cache'",
    "--exclude='./go/pkg/mod'",
    "--exclude='./.cargo/registry'",
    "--exclude='.venv'",
  ])
    assert.ok(script.includes(ex), ex)
  assert.match(script, /zstd/)
  assert.equal(backupName(new Date('2026-12-06T23:00:00Z')), 'computer-2026-12-06.tar.zst')
  const names = [
    'computer-2026-11-01.tar.zst',
    'computer-2026-11-08.tar.zst',
    'computer-2026-11-15.tar.zst',
    'computer-2026-11-22.tar.zst',
    'computer-2026-11-29.tar.zst',
    'computer-2026-12-06.tar.zst.partial',
    'notes.txt',
  ]
  assert.deepEqual(backupsToDelete(names), ['computer-2026-11-01.tar.zst', 'computer-2026-12-06.tar.zst.partial'])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-backups-'))
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x')
  assert.deepEqual(
    listBackups(dir)
      .map((b) => b.name)
      .slice(0, 2),
    ['computer-2026-11-29.tar.zst', 'computer-2026-11-22.tar.zst'],
  )
})

test('backups: skipped without room on the Mac', () => {
  assert.equal(backupSpaceProblem(null, null), null)
  assert.equal(backupSpaceProblem(100e9, 10e9), null)
  assert.match(backupSpaceProblem(15e9, 10e9) ?? '', /only 15 GB free/)
  assert.match(backupSpaceProblem(1e9, null) ?? '', /skipped/)
})

test('backups: a finished copy is kept; a failed one or a write that fails stops at once and leaves nothing', async (t) => {
  if (process.platform === 'win32') return t.skip()
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-fake-docker-'))
  const fake = (name: string, body: string) => {
    const f = path.join(bin, name)
    fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return f
  }
  const o = { context: 'x', volume: 'v', image: 'i' }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-backups-'))
  const ok = await runBackup({ ...o, docker: fake('ok', 'head -c 5000 /dev/zero'), dir, at: new Date('2026-12-06T10:00:00Z') })
  assert.equal(ok.sizeBytes, 5000)
  assert.ok(fs.existsSync(path.join(dir, 'computer-2026-12-06.tar.zst')))

  await assert.rejects(runBackup({ ...o, docker: fake('bad', 'echo boom >&2; exit 3'), dir, at: new Date('2026-12-07T10:00:00Z') }), /boom/)
  assert.ok(!fs.readdirSync(dir).some((n) => n.endsWith('.partial')))

  // the file can't be written (a full disk, here a read-only folder): the endless copy is stopped
  const ro = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-backups-ro-'))
  fs.chmodSync(ro, 0o500)
  t.after(() => fs.chmodSync(ro, 0o700))
  const started = Date.now()
  await assert.rejects(runBackup({ ...o, docker: fake('endless', 'exec yes'), dir: ro, timeoutMs: 60_000 }), /couldn't be written/)
  assert.ok(Date.now() - started < 10_000)
})

test('small parsers', () => {
  assert.equal(parseFreed('freed 12345\n'), 12345)
  assert.equal(parseFreed('nothing'), 0)
  assert.deepEqual(parseMemorySample('9000000000\n6000000000\n'), { peak: 9e9, current: 6e9 })
  assert.equal(parseMemorySample('cat: no such file'), null)
})
