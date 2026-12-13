import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MessagePart } from '@shared/types'
import { paths } from '../config'
import { getDb, openDb } from '../db'
import { getFile, saveFile } from '../files'
import { checkNewName, createFiles, FileOpError, fitName, freeName, untrashedName, looksLikeText, parseTreePath, parseWsRows, previewOf, type WorkspaceDeps } from './files'
import type { RunResult } from './docker'

const ok = (stdout = '', bytes?: Buffer): RunResult => ({ code: 0, stdout, stderr: '', bytes, timedOut: false, aborted: false })

/** a workspace that records the igor-files calls and answers from a script */
function fakeWorkspace(answer: (args: string[], input?: Buffer) => RunResult = () => ok()) {
  const calls: { args: string[]; input?: Buffer }[] = []
  const ws: WorkspaceDeps = {
    exec: async (argv, o) => {
      calls.push({ args: argv.slice(1), input: o.input })
      return answer(argv.slice(1), o.input)
    },
    spawn: () => {
      throw new Error('no spawn in tests')
    },
    isUp: async () => true,
  }
  return { ws, calls }
}

const status = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    if (e instanceof FileOpError) return e.status
    throw e
  }
  return 200
}

openDb()

function setupHome() {
  for (const d of [paths.agents, paths.shared, paths.files]) fs.mkdirSync(d, { recursive: true })
  fs.mkdirSync(path.join(paths.agents, 'helper', 'memory'), { recursive: true })
  fs.writeFileSync(path.join(paths.agents, 'helper', 'AGENTS.md'), '# Helper\n')
  fs.writeFileSync(path.join(paths.shared, 'USER.md'), '# Owner\n')
}

test('tree paths: roots, no traversal, no absolute paths, hidden things only as the trash', () => {
  assert.deepEqual(parseTreePath('shared/USER.md').parts, ['USER.md'])
  assert.equal(parseTreePath('agents//helper/./AGENTS.md').path, 'agents/helper/AGENTS.md')
  assert.equal(parseTreePath('files/.trash/x').inTrash, true)
  for (const bad of ['../etc/passwd', 'shared/../../secrets', '/etc/passwd', 'shared\\..\\x', 'shared/a\0b', '']) {
    assert.throws(() => parseTreePath(bad), FileOpError, bad)
  }
  assert.throws(() => parseTreePath('secrets/local-key'), /No such folder/)
  assert.throws(() => parseTreePath('agents/helper/.claude-cwd'), /Hidden/)
  assert.throws(() => parseTreePath('shared/memory/.trash'), /Hidden/) // only the root's own trash
})

test('new names: no separators, no dot-files, no padding', () => {
  assert.equal(checkNewName('Report (1).pdf'), 'Report (1).pdf')
  assert.equal(checkNewName('notas de café.md'), 'notas de café.md')
  for (const bad of ['.env', 'a/b', 'a\\b', '..', ' x', 'x ', 'a\nb', '']) assert.throws(() => checkNewName(bad), FileOpError, JSON.stringify(bad))
  assert.equal(
    freeName('a.txt', (n) => n === 'a.txt' || n === 'a (2).txt'),
    'a (3).txt',
  )
  assert.equal(
    freeName('folder', (n) => n === 'folder'),
    'folder (2)',
  )
})

test('kinds: markdown, text, images, pdf; sniffed text for unknown names', () => {
  assert.equal(previewOf('notes.md'), 'markdown')
  assert.equal(previewOf('app.tsx'), 'text')
  assert.equal(previewOf('Dockerfile'), 'text')
  assert.equal(previewOf('logo.svg'), 'image')
  assert.equal(previewOf('scan.PDF'), 'pdf')
  assert.equal(previewOf('archive.zip'), 'none')
  assert.equal(previewOf('mystery', true), 'text')
  assert.equal(looksLikeText(Buffer.from('héllo')), true)
  assert.equal(looksLikeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), false)
  // a multi-byte character cut at the end of the sample is still text
  assert.equal(looksLikeText(Buffer.from('abcdé').subarray(0, 5)), true)
})

test('a file of a chat is listed by the name it was sent by, with whose chat and which message', async () => {
  setupHome()
  const files = createFiles({ workspace: fakeWorkspace().ws })
  const db = getDb()
  db.prepare("INSERT INTO agent (id, slug, name, model, created_at) VALUES ('ag1', 'wren', 'Wren', 'm', '2026-01-01')").run()
  db.prepare("INSERT INTO thread (id, agent_id, kind, created_at, updated_at) VALUES ('main1', 'ag1', 'main', '', '')").run()
  const sent = saveFile({ name: 'Invoice (final) é.pdf', data: Buffer.from('%PDF-1.4'), threadId: 'main1' })
  const unsent = saveFile({ name: 'draft 1.txt', data: Buffer.from('hi') })
  const parts: MessagePart[] = [{ type: 'file', fileId: sent.id, name: sent.name, mime: sent.mime, size: sent.size }]
  db.prepare("INSERT INTO message (id, thread_id, role, parts, source, created_at) VALUES ('m1', 'main1', 'user', ?, 'web', '')").run(JSON.stringify(parts))
  const listed = (await files.list('files')).entries
  const at = (p: string) => listed.find((e) => e.path === `files/${path.basename(p)}`)
  assert.equal(at(sent.path)?.name, 'Invoice (final) é.pdf')
  assert.deepEqual(at(sent.path)?.chat, { agentId: 'ag1', messageId: 'm1' })
  assert.equal(at(unsent.path)?.name, 'draft 1.txt')
  assert.deepEqual(at(unsent.path)?.chat, { agentId: null, messageId: null })
  assert.equal((await files.stat(`files/${path.basename(sent.path)}`)).name, 'Invoice (final) é.pdf')

  // the chat still has it, wherever the owner puts it
  const here = () => fs.existsSync(getFile(sent.id)!.path)
  const trashed = await files.trash(`files/${path.basename(sent.path)}`)
  assert.equal((await files.list('files/.trash')).entries[0].name, 'Invoice (final) é.pdf')
  assert.ok(here())
  const back = await files.restore(trashed)
  assert.equal(back.name, 'Invoice (final) é.pdf')
  assert.ok(here())
  const renamed = await files.rename(back.path, 'files/Boiler.pdf')
  assert.deepEqual([renamed.name, renamed.chat?.messageId], ['Boiler.pdf', 'm1'])
  assert.ok(here())
  await files.create('files/Bills', 'dir')
  await files.rename('files/Boiler.pdf', 'files/Bills/Boiler.pdf')
  await files.rename('files/Bills', 'files/Old bills')
  assert.ok(here())
})

test('host roots: list, read, atomic write, create, rename, trash; owner changes reported', async () => {
  setupHome()
  const changed: string[][] = []
  const files = createFiles({ workspace: fakeWorkspace().ws, onOwnerChange: (p) => changed.push(p) })
  const top = await files.list(undefined)
  assert.deepEqual(
    top.entries.map((e) => e.name),
    ['agents', 'shared', 'files', 'workspace', 'home'],
  )
  const agents = await files.list('agents')
  assert.equal(agents.writable, false) // assistants' folders are igor's
  assert.ok(agents.entries.some((e) => e.name === 'helper' && e.kind === 'dir'))

  const c = await files.readText('shared/USER.md')
  assert.equal(c.content, '# Owner\n')
  assert.equal(c.entry.editable, true)

  const e = await files.writeText('shared/USER.md', '# Owner\nlikes tea\n', c.entry.modifiedAt)
  assert.equal(fs.readFileSync(path.join(paths.shared, 'USER.md'), 'utf8'), '# Owner\nlikes tea\n')
  assert.ok(!fs.readdirSync(paths.shared).some((n) => n.endsWith('.tmp')), 'no temp file left')
  assert.deepEqual(changed.pop(), ['shared/USER.md'])
  // a stale editor is refused
  fs.utimesSync(path.join(paths.shared, 'USER.md'), new Date(), new Date(Date.now() + 5000))
  assert.equal(await status(files.writeText('shared/USER.md', 'old', e.modifiedAt)), 409)

  await files.create('shared/memory', 'dir')
  await files.create('shared/memory/trips.md', 'file')
  assert.equal(await status(files.create('shared/memory/trips.md', 'file')), 409)
  const r = await files.rename('shared/memory/trips.md', 'shared/memory/travel.md')
  assert.equal(r.path, 'shared/memory/travel.md')
  assert.equal(await status(files.rename('shared/USER.md', 'files/USER.md')), 400)
  assert.equal(await status(files.rename('agents/helper', 'agents/other')), 403)

  const to = await files.trash('shared/memory/travel.md')
  assert.match(to, /^shared\/\.trash\/\d{8}-\d{6}-travel\.md$/)
  assert.ok(!fs.existsSync(path.join(paths.shared, 'memory', 'travel.md')))
  const trash = await files.list('shared/.trash')
  assert.equal(trash.writable, false)
  assert.equal(trash.entries.length, 1)
  assert.equal(trash.entries[0].editable, false)
  // in the trash, delete is for good
  assert.equal(await files.trash(trash.entries[0].path), '')
  assert.equal((await files.list('shared/.trash')).entries.length, 0)
  // a never-used trash lists as empty
  assert.equal((await files.list('files/.trash')).entries.length, 0)
})

test('trash: put back where it was, long names fit, emptying', async () => {
  setupHome()
  const files = createFiles({ workspace: fakeWorkspace().ws })
  fs.mkdirSync(path.join(paths.shared, 'notes'), { recursive: true })
  fs.writeFileSync(path.join(paths.shared, 'notes', 'a.md'), 'a')
  const to = await files.trash('shared/notes/a.md')
  // the folder it was in is gone: it's made again
  fs.rmSync(path.join(paths.shared, 'notes'), { recursive: true })
  const back = await files.restore(to)
  assert.equal(back.path, 'shared/notes/a.md')
  assert.equal(fs.readFileSync(path.join(paths.shared, 'notes', 'a.md'), 'utf8'), 'a')
  // a name taken meanwhile gets " (2)"
  const again = await files.trash('shared/notes/a.md')
  fs.writeFileSync(path.join(paths.shared, 'notes', 'a.md'), 'new')
  assert.equal((await files.restore(again)).path, 'shared/notes/a (2).md')
  assert.equal(await status(files.restore('shared/notes/a.md')), 400)

  // a name near the 255-byte limit still goes to the trash
  const longName = `${'é'.repeat(120)}.md`
  fs.writeFileSync(path.join(paths.shared, longName), 'x')
  const t2 = await files.trash(`shared/${longName}`)
  assert.ok(Buffer.byteLength(t2.split('/').pop()!) <= 255)
  assert.ok(t2.endsWith('.md'))
  assert.equal((await files.restore(t2)).path, `shared/${longName}`)

  await files.trash('shared/notes/a (2).md')
  assert.ok((await files.list('shared/.trash')).entries.length > 0)
  await files.emptyTrash('shared')
  assert.equal((await files.list('shared/.trash')).entries.length, 0)

  assert.equal(fitName('short.md', 255), 'short.md')
  assert.equal(Buffer.byteLength(fitName('ü'.repeat(200) + '.txt', 231)) <= 231, true)
  assert.ok(fitName('ü'.repeat(200) + '.txt', 231).endsWith('ü.txt'))
  assert.equal(untrashedName('20261206-150512-report.pdf'), 'report.pdf')
  assert.equal(untrashedName('20261206-150512-2-report.pdf'), 'report.pdf')
})

test('host roots: symlinks out of a root are refused, and hidden in listings', async () => {
  setupHome()
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-outside-'))
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope')
  fs.symlinkSync(outside, path.join(paths.files, 'escape'))
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(paths.files, 'secret.txt'))
  fs.writeFileSync(path.join(paths.files, 'fine.txt'), 'ok')
  fs.symlinkSync(path.join(paths.files, 'fine.txt'), path.join(paths.files, 'alias.txt'))
  const files = createFiles({ workspace: fakeWorkspace().ws })
  const names = (await files.list('files')).entries.map((e) => e.name)
  assert.ok(names.includes('alias.txt'), 'a link inside the root is fine')
  assert.ok(!names.includes('escape') && !names.includes('secret.txt'))
  assert.equal(await status(files.readText('files/secret.txt')), 403)
  assert.equal(await status(files.readText('files/escape/secret.txt')), 403)
  assert.equal(await status(files.writeText('files/escape/new.txt', 'x')), 403)
  assert.equal(await status(files.upload('files/escape', [{ name: 'x.txt', data: Buffer.from('x') }])), 403)
  assert.equal((await files.readText('files/alias.txt')).content, 'ok')
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'nope')
  // nor does where a trashed file was go through one, whoever guessed the second
  const origins = path.join(paths.files, '.trash', '.origin')
  fs.mkdirSync(origins, { recursive: true })
  fs.writeFileSync(path.join(paths.files, 'b.txt'), 'b')
  for (let s = 0; s < 5; s++) {
    const stamp = new Date(Date.now() + s * 1000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(origins, `${stamp}-b.txt`))
  }
  const trashed = await files.trash('files/b.txt')
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'nope')
  assert.equal((await files.restore(trashed)).path, 'files/b.txt', 'and not to files/nope')
  // nor is a trash that is a link one to put things in
  fs.rmSync(path.join(paths.files, '.trash'), { recursive: true, force: true })
  fs.symlinkSync(outside, path.join(paths.files, '.trash'))
  assert.equal(await status(files.trash('files/fine.txt')), 403)
  await files.emptyTrash('files')
  assert.deepEqual(fs.readdirSync(outside), ['secret.txt'])
})

test('uploads: free names, size cap, binary kept as is; text-only reads', async () => {
  setupHome()
  const files = createFiles({ workspace: fakeWorkspace().ws })
  fs.mkdirSync(path.join(paths.files, 'up'), { recursive: true })
  fs.writeFileSync(path.join(paths.files, 'up', 'photo.png'), 'old')
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
  const [a, b] = await files.upload('files/up', [
    { name: 'photo.png', data: png },
    { name: '../../evil.sh', data: Buffer.from('x') },
  ])
  assert.equal(a.name, 'photo (2).png')
  assert.equal(a.preview, 'image')
  assert.equal(b.path, 'files/up/evil.sh') // only the base name is kept
  assert.deepEqual(fs.readFileSync(path.join(paths.files, 'up', 'photo (2).png')), png)
  assert.equal(await status(files.readText('files/up/photo (2).png')), 415)
  assert.equal(await status(files.upload('files/up', [{ name: 'big.bin', data: Buffer.alloc(25 * 1024 * 1024 + 1) }])), 413)
  assert.equal(await status(files.upload('files/up', [{ name: '.hidden', data: Buffer.from('x') }])), 400)
})

test('workspace: every operation goes through igor-files with the computer path; exit codes map to errors', async () => {
  const { ws, calls } = fakeWorkspace((args) => {
    if (args[0] === 'list') return ok('d\t4096\t1700000000.5\thelper\0f\t12\t1700000001\tnotes.md\0f\t1\t1\t.hidden\0l\t3\t1\tbroken\0')
    if (args[0] === 'stat' && args[1].endsWith('/x.md')) return ok('f\t5\t1700000002\tx.md\0')
    if (args[0] === 'stat') return { code: 3, stdout: '', stderr: 'igor-files: not found', timedOut: false, aborted: false }
    if (args[0] === 'cat') return ok('', Buffer.from('hello'))
    if (args[0] === 'write') return ok('f\t5\t1700000003\tx.md\0')
    if (args[0] === 'rename') return { code: 4, stdout: '', stderr: 'igor-files: outside the workspace', timedOut: false, aborted: false }
    if (args[0] === 'trash') return ok('/config/workspace/.trash/20261206-120000-x.md\n')
    return ok()
  })
  const files = createFiles({ workspace: ws })
  const l = await files.list('workspace')
  assert.deepEqual(
    l.entries.map((e) => e.name),
    ['helper', 'notes.md'],
  )
  assert.deepEqual(calls[0].args, ['list', '/config/workspace'])
  assert.equal(l.entries[1].modifiedAt, new Date(1700000001000).toISOString())

  assert.equal((await files.readText('workspace/helper/x.md')).content, 'hello')
  assert.deepEqual(calls.at(-1)!.args, ['cat', '/config/workspace/helper/x.md', String(2 * 1024 * 1024 + 1)])

  await files.writeText('workspace/helper/x.md', 'hello')
  const w = calls.find((c) => c.args[0] === 'write')!
  assert.deepEqual(w.args, ['write', '/config/workspace/helper/x.md'])
  assert.equal(w.input!.toString(), 'hello')

  assert.equal(await status(files.rename('workspace/helper/x.md', 'workspace/helper/y.md')), 403)
  assert.equal(await files.trash('workspace/helper/x.md'), 'workspace/.trash/20261206-120000-x.md')
  assert.deepEqual(parseWsRows('f\t1\t2.5\ta\tb\0'), [{ type: 'f', size: 1, mtimeMs: 2500, name: 'a\tb' }])
})

test("home: the computer's home folder, with its own confinement, without Chrome's profile or the workspaces", async () => {
  const { ws, calls } = fakeWorkspace((args) => {
    if (args[1] === 'list') return ok('d\t1\t1\tDownloads\0d\t1\t1\tchrome\0d\t1\t1\tssl\0d\t1\t1\tworkspace\0')
    if (args[1] === 'trash') return ok('/config/.trash/20261206-120000-a.csv\n')
    return ok()
  })
  const files = createFiles({ workspace: ws })
  assert.deepEqual(
    (await files.list('home')).entries.map((e) => e.path),
    ['home/Downloads'],
  )
  assert.deepEqual(calls[0].args, ['--home', 'list', '/config'])
  assert.equal(await files.trash('home/Downloads/a.csv'), 'home/.trash/20261206-120000-a.csv')
  for (const p of ['home/chrome/Default/Cookies', 'home/ssl', 'home/workspace/x', 'home/.config/x']) assert.equal(await status(files.list(p)), 404)
})

test('a download that is cancelled stops what reads it', async () => {
  const child = spawn('yes', { detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const killed: string[] = []
  const { ws } = fakeWorkspace(() => ok('f\t100\t1\tbig.bin\0'))
  const files = createFiles({ workspace: { ...ws, spawn: () => child, kill: async (s) => killed.push(s) } })
  const reader = (await files.openRead('workspace/big.bin')).body.getReader()
  assert.ok((await reader.read()).value)
  const closed = once(child, 'close')
  await reader.cancel()
  // (data after this would be an error nobody catches, which fails the test)
  await closed
  assert.equal(killed.length, 1)
})

test('workspace: a stopped computer says so', async () => {
  const files = createFiles({ workspace: { ...fakeWorkspace().ws, isUp: async () => false } })
  assert.equal(await status(files.list('workspace')), 503)
  const roots = await files.roots()
  assert.equal(roots.find((r) => r.id === 'workspace')!.available, false)
  assert.equal(roots.find((r) => r.id === 'shared')!.trashPath, 'shared/.trash')
})
