// The whole way round: a home with something in it, a backup of it, and another home that takes it in. A home belongs to a
// process, so the second one is in processes of its own.
import { makeServices, newAgent, testHome, waitFor } from '../threads/testkit'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Writable } from 'node:stream'
import { after, before, mock, test } from 'node:test'
import { actionPath, type ActionPart, type FoundBackup } from '@shared/types'
import { HOME, paths, readSecret, settings, updateSettings, writeSecret } from '../config'
import { getDb, kvGet, kvSet } from '../db'
import { saveFile } from '../files'
import { newKey, nameFor, openBackup, parseName, readKey, tagOf, tooOld, WORKSPACE } from './archive'
import { isDue } from './backups'
import { FOLDER } from './places'

const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `igor-${name}-`))
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const read = (...file: string[]) => fs.readFileSync(path.join(...file), 'utf8')
const DAY = 86_400_000

let k: ReturnType<typeof makeServices>
let key: string
const disk = tmp('disk')
const folder = path.join(disk, FOLDER)
/** oldest first: another minute, another file */
const backups = () => fs.readdirSync(folder).sort()
const done = () => waitFor(() => !k.s.backups.status().running, 20_000, 'the backup')

before(async () => {
  k = makeServices()
  await newAgent(k.s, 'Juniper')
  write(path.join(paths.shared, 'memory/garden.md'), 'The roses are by the gate.\n')
  write(path.join(paths.connectors, 'mail/config.json'), '{"values":{"password":"hush"}}')
  saveFile({ name: 'plan.txt', data: Buffer.from('a plan') })
  getDb()
    .prepare(`INSERT INTO channel (id, kind, config) VALUES ('matrix-1', 'matrix', ?)`)
    .run(JSON.stringify({ dataDir: path.join(paths.channels, 'matrix-1') }))
  updateSettings({ owner: { name: 'Sam', timezone: 'Europe/London' }, port: 7777, computer: { image: 'igor-computer:mine', vm: { cpus: 12 }, viewOrigin: 'https://screen.example' } })
  // this machine's own, and what can be fetched again
  writeSecret('local-key', 'mine')
  write(path.join(paths.channels, 'matrix-1/token'), 'a session')
  write(path.join(paths.connectors, 'drive/runtime/program'), 'big')
  write(path.join(paths.vm, 'disk'), 'very big')
  write(path.join(paths.home, 'server.lock-journal'), 'the lock')
  // an assistant's own, that are only called the same
  write(path.join(paths.agents, 'juniper/secrets/local-key'), 'a story')
  write(path.join(paths.shared, 'connectors/ideas/runtime/plan.md'), 'plans')
})
after(() => k.dispose())

/** something in another igor's home; the last line it prints */
function elsewhere(home: string, script: string): string {
  const code = `const { paths } = await import(${JSON.stringify(path.resolve(import.meta.dirname, '../config.ts'))})
    const { prepareRestore, finishRestore } = await import(${JSON.stringify(path.resolve(import.meta.dirname, './restore.ts'))})
    ${script}`
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, IGOR_HOME: home } })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout.trim().split('\n').at(-1)!
}
const restoreInto = (home: string, file: string, withKey = key) =>
  JSON.parse(
    elsewhere(home, `const error = await prepareRestore(${JSON.stringify(file)}, ${JSON.stringify(withKey)}).then(() => null, (e) => e.message); finishRestore(); console.log(JSON.stringify(error))`),
  ) as string | null

test('setting it up makes a folder, a key that is told once, and a first backup', async () => {
  const set = await k.s.backups.setUp(disk)
  key = set.key!
  assert.match(key, /^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/)
  assert.equal(set.status.running, true)
  await done()
  const s = k.s.backups.status()
  assert.equal(s.error, null)
  assert.equal(s.folder?.path, folder)
  assert.equal(backups().length, 1, 'and nothing unfinished')
  assert.equal(s.last!.sizeBytes, fs.statSync(path.join(folder, backups()[0]!)).size)
  assert.ok(!fs.existsSync(path.join(paths.backups, 'now')))
  assert.equal((await k.s.backups.setUp(folder)).key, null, 'the same folder again, not one in it, and the same key')
  await done()
  assert.equal(k.s.backups.status().folder?.path, folder)
})

test('what is in it: everything but what is this machine’s own', async () => {
  const into = tmp('open')
  await openBackup(path.join(folder, backups()[0]!), key, into)
  assert.equal(read(into, 'shared/memory/garden.md'), 'The roses are by the gate.\n')
  assert.equal(read(into, 'secrets/backup-key'), key)
  for (const left of ['secrets/local-key', 'channels', 'connectors/drive/runtime', 'vm', 'logs', 'igor.db-wal', 'server.lock-journal']) assert.ok(!fs.existsSync(path.join(into, left)), left)
  assert.equal(read(into, 'agents/juniper/secrets/local-key'), 'a story')
  assert.equal(read(into, 'shared/connectors/ideas/runtime/plan.md'), 'plans')
  const raw = fs.readFileSync(path.join(folder, backups()[0]!))
  assert.ok(raw.subarray(0, 21).equals(Buffer.from('age-encryption.org/v1')), 'what the age command opens')
  assert.ok(!raw.includes('hush'))
})

test('into a fresh home, with another path', () => {
  const home = tmp('fresh')
  assert.equal(restoreInto(home, path.join(folder, backups()[0]!)), null)
  assert.equal(read(home, 'connectors/mail/config.json'), '{"values":{"password":"hush"}}')
  const db = new DatabaseSync(path.join(home, 'igor.db'))
  assert.equal((db.prepare('SELECT name FROM agent').get() as { name: string }).name, 'Juniper')
  const file = (db.prepare('SELECT path FROM file').get() as { path: string }).path
  assert.equal(path.dirname(file), path.join(home, 'files'))
  assert.equal(read(file), 'a plan')
  const { config } = db.prepare('SELECT config FROM channel').get() as { config: string }
  assert.equal(JSON.parse(config).dataDir, path.join(home, 'channels/matrix-1'))
  db.close()
  const now = JSON.parse(read(home, 'settings.json'))
  assert.equal(now.owner.name, 'Sam')
  assert.equal(now.port, undefined, 'the port is this machine’s')
  assert.ok(!fs.existsSync(path.join(home, 'restore')))
})

test('over an igor that is in use: what it had is moved aside, and what is this machine’s stays', () => {
  const home = tmp('used')
  write(path.join(home, 'igor.db'), 'another database')
  write(path.join(home, 'igor.db-wal'), 'and its log')
  write(path.join(home, 'shared/memory/new.md'), 'newer')
  write(path.join(home, 'secrets/local-key'), 'theirs')
  write(path.join(home, 'vm/disk'), 'their computer')
  write(path.join(home, 'settings.json'), JSON.stringify({ port: 7555, computer: { image: 'igor-computer:theirs', vm: { cpus: 2 }, viewOrigin: 'https://old.example' } }))
  const shared = fs.statSync(path.join(home, 'shared')).ino
  assert.equal(restoreInto(home, path.join(folder, backups()[0]!)), null)
  assert.equal(read(home, 'secrets/local-key'), 'theirs')
  assert.equal(read(home, 'vm/disk'), 'their computer')
  const now = JSON.parse(read(home, 'settings.json'))
  assert.deepEqual([now.port, now.computer.image, now.computer.vm.cpus, now.computer.viewOrigin], [7555, 'igor-computer:theirs', 2, 'https://screen.example'])
  assert.equal(fs.statSync(path.join(home, 'shared')).ino, shared, 'the VM shares this very folder')
  assert.ok(!fs.existsSync(path.join(home, 'shared/memory/new.md')))
  assert.ok(!fs.existsSync(path.join(home, 'igor.db-wal')))
  const aside = path.join(home, 'before-restore', fs.readdirSync(path.join(home, 'before-restore'))[0]!)
  assert.equal(read(aside, 'igor.db'), 'another database')
  assert.equal(read(aside, 'igor.db-wal'), 'and its log')
  assert.equal(read(aside, 'shared/memory/new.md'), 'newer')
})

test('what is back is for its owner’s account alone', () => {
  const home = tmp('open-home')
  fs.chmodSync(home, 0o755)
  const at = (...p: string[]) => path.join(home, ...p)
  elsewhere(home, `await prepareRestore(${JSON.stringify(path.join(folder, backups()[0]!))}, ${JSON.stringify(key)})`)
  for (const dir of [home, at('secrets'), at('restore/next/secrets')]) fs.chmodSync(dir, 0o755)
  elsewhere(home, 'finishRestore()')
  assert.equal(read(home, 'secrets/backup-key'), key)
  assert.deepEqual(
    [home, at('secrets')].map((dir) => fs.statSync(dir).mode & 0o777),
    [0o700, 0o700],
  )
})

test('cut short while it takes its place, it goes on at the next start', () => {
  for (const half of ['old', 'new'] as const) {
    const home = tmp(`half-${half}`)
    write(path.join(home, 'igor.db'), 'another database')
    write(path.join(home, 'shared/memory/new.md'), 'newer')
    elsewhere(home, `await prepareRestore(${JSON.stringify(path.join(folder, backups()[0]!))}, ${JSON.stringify(key)})`)
    const at = (...p: string[]) => path.join(home, ...p)
    // as far as it got
    fs.renameSync(at('igor.db'), at('restore/old/igor.db'))
    if (half === 'new') {
      fs.mkdirSync(at('restore/old/shared'))
      fs.renameSync(at('shared/memory'), at('restore/old/shared/memory'))
      fs.mkdirSync(at('before-restore'))
      fs.renameSync(at('restore/old'), at('before-restore/earlier'))
      fs.renameSync(at('restore/next/igor.db'), at('igor.db'))
    }
    elsewhere(home, 'finishRestore()')
    assert.equal(read(home, 'shared/memory/garden.md'), 'The roses are by the gate.\n')
    assert.notEqual(read(home, 'igor.db'), 'another database')
    const asides = fs.readdirSync(at('before-restore'))
    assert.equal(asides.length, 1)
    assert.equal(read(home, 'before-restore', asides[0]!, 'igor.db'), 'another database')
    assert.equal(read(home, 'before-restore', asides[0]!, 'shared/memory/new.md'), 'newer')
  }
})

test('a wrong key, a damaged file, half a file, something else: it says so, and nothing changes', () => {
  const good = path.join(folder, backups()[0]!)
  const bytes = fs.readFileSync(good)
  const dir = tmp('bad')
  const make = (name: string, data: Buffer) => {
    fs.writeFileSync(path.join(dir, name), data)
    return path.join(dir, name)
  }
  const flipped = Buffer.from(bytes)
  flipped[bytes.length >> 1]! ^= 1
  const home = tmp('untouched')
  write(path.join(home, 'igor.db'), 'as it was')
  const damaged = 'This backup is damaged, or isn’t one of igor’s.'
  assert.equal(restoreInto(home, good, newKey()), 'That recovery key doesn’t open this backup.')
  assert.equal(restoreInto(home, make('flipped', flipped)), damaged)
  assert.equal(restoreInto(home, make('half', bytes.subarray(0, bytes.length >> 1))), damaged)
  assert.equal(restoreInto(home, make('other', Buffer.from('hello'))), damaged)
  assert.equal(restoreInto(home, make('empty', Buffer.alloc(0))), damaged)
  assert.match(restoreInto(home, path.join(dir, 'gone'))!, /^Can’t reach .*gone\.$/)
  assert.equal(read(home, 'igor.db'), 'as it was')
  assert.ok(!fs.existsSync(path.join(home, 'restore')))
  assert.ok(!fs.existsSync(path.join(home, 'before-restore')))
})

test('the assistants’ working folders are in it when their computer runs, and it works without them', async () => {
  const { computer } = k.s
  const files = computer.panels.files
  let body = () => new Response('as it is there').body!
  k.s.computer = {
    ...computer,
    status: async () => ({ ...(await computer.status()), state: 'running' }),
    panels: { ...computer.panels, files: { ...files, openTar: async () => ({ name: '', body: body() }) } },
  }
  const inside = async () => {
    k.s.backups.run()
    await done()
    assert.equal(k.s.backups.status().error, null)
    const into = tmp('open')
    await openBackup(path.join(folder, backups().at(-1)!), key, into)
    return fs.existsSync(path.join(into, WORKSPACE)) ? read(into, WORKSPACE) : null
  }
  assert.equal(await inside(), 'as it is there')
  write(path.join(paths.home, WORKSPACE), 'restored, and not back there yet')
  assert.equal(await inside(), 'restored, and not back there yet')
  fs.rmSync(path.join(paths.home, WORKSPACE))
  body = () => new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('half')), c.error(new Error('the copy stopped'))) })
  assert.equal(await inside(), null)
  k.s.computer = computer
})

test('one that a newer igor made isn’t for this one', async () => {
  const older = getDb().prepare('PRAGMA user_version').get() as { user_version: number }
  getDb().exec('PRAGMA user_version = 10000')
  k.s.backups.run()
  await done()
  getDb().exec(`PRAGMA user_version = ${older.user_version}`)
  assert.match(k.s.backups.status().error!, /newer igor/)
  k.s.backups.run()
  await done()
  assert.equal(k.s.backups.status().error, null)
})

test('a folder that is gone, can’t be written to, or is full: it says why, and never makes one in its place', async () => {
  const moved = `${folder}-elsewhere`
  fs.renameSync(folder, moved)
  k.s.backups.run()
  await done()
  assert.match(k.s.backups.status().error!, /^Can’t reach .*igor backups\.$/)
  assert.ok(!fs.existsSync(folder))
  fs.renameSync(moved, folder)

  const before = backups()
  fs.chmodSync(folder, 0o500)
  k.s.backups.run()
  await done()
  fs.chmodSync(folder, 0o700)
  assert.match(k.s.backups.status().error!, /isn’t allowed into/)
  assert.ok(k.s.backups.status().last, 'the one before still counts')
  assert.deepEqual(backups(), before)
})

test('a file that can’t be read: the backup is made, says what it is without, and the last complete one stays', async () => {
  const config = path.join(paths.connectors, 'mail/config.json')
  const closed = path.join(paths.agents, 'juniper/closed')
  write(path.join(closed, 'a.txt'), 'a')
  const old = Array.from({ length: 10 }, (_, i) => path.join(folder, nameFor(key, new Date(Date.now() - (400 + i) * DAY))))
  for (const file of old) fs.writeFileSync(file, 'old')
  // the oldest is the last one that had everything
  kvSet('backups', { ...kvGet<object>('backups'), since: Date.now() - 409 * DAY })
  const make = async () => {
    k.s.backups.run()
    await done()
    return k.s.backups.status()
  }
  fs.chmodSync(config, 0)
  const one = await make()
  assert.match(one.error!, /^igor can’t read .*mail\/config\.json, so the last backup is without it\.$/)
  assert.ok(Date.now() - Date.parse(one.last!.at) < 60_000)
  fs.chmodSync(closed, 0)
  assert.match((await make()).error!, /^igor can’t read .* and \d more, so the last backup is without them\.$/)
  assert.deepEqual(
    old.slice(-2).map((file) => fs.existsSync(file)),
    [false, true],
  )
  fs.chmodSync(config, 0o600)
  fs.chmodSync(closed, 0o700)
  assert.equal((await make()).error, null)
  assert.ok(!fs.existsSync(old.at(-1)!), 'now it can go')
  for (const file of old) fs.rmSync(file, { force: true })
})

test('what a Mac’s zip leaves beside the files is neither in it nor missed', async () => {
  const photos = path.join(paths.files, 'photos')
  // the start of what macOS writes there
  const extra = Buffer.from('00051607000200004d6163204f5320582020202020202020000100000009000000320000000e', 'hex')
  for (const rel of ['photo.jpg', '._photo.jpg', '__MACOSX/in/._photo.jpg']) write(path.join(photos, rel), rel)
  for (const rel of ['._photo.jpg', '__MACOSX/in/._photo.jpg']) fs.writeFileSync(path.join(photos, rel), extra)
  k.s.backups.run()
  await done()
  assert.equal(k.s.backups.status().error, null)
  const into = tmp('photos')
  await openBackup(path.join(folder, backups().at(-1)!), key, into)
  assert.deepEqual((fs.readdirSync(path.join(into, 'files/photos'), { recursive: true }) as string[]).sort(), ['__MACOSX', '__MACOSX/in', 'photo.jpg'])
  fs.rmSync(photos, { recursive: true })
})

test('a disk that fills up: it says so, and leaves nothing behind', async () => {
  const before = backups()
  // the real thing up to what the system says once the disk is full
  const full = mock.method(fs, 'createWriteStream', (file: string) => {
    fs.writeFileSync(file, 'the part that fitted')
    return new Writable({ write: (_chunk, _enc, done) => done(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })) })
  })
  k.s.backups.run()
  await done()
  full.mock.restore()
  assert.equal(k.s.backups.status().error, 'The disk is full.')
  assert.deepEqual(backups(), before)
  k.s.backups.run()
  await done()
  assert.equal(k.s.backups.status().error, null)
})

test('where they may go', async () => {
  await assert.rejects(k.s.backups.setUp(paths.shared), /igor’s own folder/)
  await assert.rejects(k.s.backups.setUp('Backups'), /whole path/)
  await assert.rejects(k.s.backups.setUp(path.join(disk, 'nothing')), /Can’t reach/)
  assert.equal(settings().backups.folder, folder)
})

test('the places to choose from: synced folders that still are', async () => {
  const clouds = path.join(HOME, 'Library/CloudStorage')
  for (const name of ['ProtonDrive-sam@proton.me-folder', 'ProtonDrive-sam@proton.me-folder (9-13-26 10:29 PM)', 'OneDrive-Personal', 'GoogleDrive-sam@example.com/My Drive'])
    fs.mkdirSync(path.join(clouds, name), { recursive: true })
  const there = (await k.s.backups.places()).filter((p) => p.path.startsWith(HOME)).map((p) => [p.name, p.detail])
  assert.deepEqual(there.sort(), [
    ['Google Drive', 'sam@example.com'],
    ['OneDrive', null],
    ['Proton Drive', 'sam@proton.me'],
  ])
})

test('which there are to go back to', async () => {
  const other = path.join(disk, 'more')
  const name = nameFor('some other key', new Date(2026, 0, 2, 3, 4))
  write(path.join(other, name), 'x')
  write(path.join(other, 'holiday.jpg'), 'x')
  const mine = await k.s.backups.found()
  assert.deepEqual(
    mine.map((b) => [path.basename(b.file), b.needsKey]),
    backups()
      .reverse()
      .map((n) => [n, false]),
  )
  const there: FoundBackup[] = await k.s.backups.found(other)
  assert.deepEqual(there, [{ file: path.join(other, name), place: other, at: new Date(2026, 0, 2, 3, 4).toISOString(), sizeBytes: 1, needsKey: true }])
  assert.equal((await k.s.backups.found(path.join(other, name))).length, 1, 'or just that file')
  await assert.rejects(k.s.backups.found(path.join(disk, 'nothing')), /Can’t reach/)
})

test('one notice when they keep failing, in a chat', async () => {
  const now = Date.now()
  const notices = () => k.outbound.filter((o) => o.message.source === 'system').flatMap((o) => o.message.parts)
  const tick = async () => {
    kvSet('backups', { ...kvGet<object>('backups'), triedAt: 0, last: { at: new Date(now - 2 * DAY).toISOString(), sizeBytes: 1 } })
    await k.s.backups.check()
  }
  fs.renameSync(folder, `${folder}-away`)
  await tick()
  assert.deepEqual(notices(), [], 'not for one that failed')
  kvSet('backups', { ...kvGet<object>('backups'), since: now - 4 * DAY })
  await tick()
  await tick()
  assert.equal(notices().length, 1)
  const card = notices()[0] as ActionPart
  assert.equal(actionPath(card, 'x'), '/settings/backups')
  assert.match(card.title, /^No complete backup since \w+day,? \d+ \w+$/)
  assert.match(card.note!, /^Can’t reach/)
  fs.renameSync(`${folder}-away`, folder)
  await tick()
  assert.equal(k.s.backups.status().error, null)
  assert.equal(notices().length, 1)
})

test('without its key, it says so instead of making none', async () => {
  fs.rmSync(path.join(paths.secrets, 'backup-key'))
  k.s.backups.run()
  await done()
  assert.match(k.s.backups.status().error!, /recovery key is gone/)
  writeSecret('backup-key', key)
})

test('turned off, the backups stay and the key goes', async () => {
  const before = backups()
  assert.deepEqual(k.s.backups.turnOff(), { folder: null, running: false, last: null, error: null })
  assert.equal(readSecret('backup-key'), null)
  assert.deepEqual(backups(), before)
  const first = await k.s.backups.setUp(disk)
  // off and on again while that one is being made: the key comes at once, and then there is a backup for it
  k.s.backups.turnOff()
  const second = await k.s.backups.setUp(disk)
  assert.equal(second.status.running, true)
  assert.ok(first.key && second.key && first.key !== second.key)
  await done()
  assert.equal(k.s.backups.status().error, null)
  const tags = backups().map((n) => parseName(n)!.tag)
  assert.deepEqual(
    [key, first.key, second.key].map((x) => tags.includes(tagOf(x))),
    [true, true, true],
    'another key’s are left alone',
  )
  assert.ok(fs.existsSync(testHome))
})

test('which are kept: seven days and four weeks', () => {
  const names: string[] = []
  // two a day, until Sunday 13 December
  for (let d = 0; d < 60; d++) for (const h of [4, 16]) names.push(nameFor('k', new Date(2026, 11, 13 - d, h)))
  const kept = (now: Date) => {
    const gone = new Set(tooOld(names, now.getTime()))
    return names.filter((n) => !gone.has(n)).map((n) => parseName(n)!.at)
  }
  assert.deepEqual(
    // long after, so that none is of the last week
    kept(new Date(2027, 1, 1)).map((d) => [d.getMonth() + 1, d.getDate(), d.getHours()].join()),
    ['12,13,16', '12,12,16', '12,11,16', '12,10,16', '12,9,16', '12,8,16', '12,7,16', '12,6,16', '11,29,16', '11,22,16'],
  )
  const thisWeek = kept(new Date(2026, 11, 13, 17)).filter((d) => d > new Date(2026, 11, 6, 17))
  assert.equal(thisWeek.length, 14, 'every one of the last week')
  assert.deepEqual(tooOld(['something.txt'], Date.now()), [])
})

test('one a day, after three in the morning, and again an hour after one that failed', () => {
  const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime()
  assert.equal(isDue(0, 0, at(13, 12)), true)
  assert.equal(isDue(at(12, 3, 5), 0, at(13, 2, 59)), false)
  assert.equal(isDue(at(12, 23), 0, at(13, 3, 1)), true)
  assert.equal(isDue(at(12, 3), at(13, 3, 1), at(13, 3, 30)), false)
  assert.equal(isDue(at(12, 3), at(13, 3, 1), at(13, 4, 2)), true)
})

test('a recovery key as people type it', () => {
  const k1 = newKey()
  assert.equal(readKey(` ${k1.toLowerCase().replaceAll('-', ' ')} `), k1)
  assert.equal(readKey('oIl0-1111'), '0110-1111')
  assert.notEqual(tagOf(k1), tagOf(newKey()))
})
