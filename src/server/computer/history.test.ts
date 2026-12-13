import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { run } from './docker'
import { cleanWho, commitMessage, computerGitArgs, createHistory, findGit, type GitRunner, ignoredPath, parseLog, parseStatus } from './history'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('what history keeps: agents/ and shared/ minus avatars, Codex instructions, deleted assistants, trash, caches and temp files', () => {
  assert.equal(ignoredPath('shared/USER.md'), false)
  assert.equal(ignoredPath('agents/helper/memory/a.md'), false)
  for (const p of [
    'secrets/local-key',
    'igor.db',
    'files/x.pdf',
    'agents/helper/avatars/a.png',
    'agents/helper/.codex/thread-1.md',
    'agents/.deleted/old/AGENTS.md',
    'shared/.trash/x',
    'shared/a.md.123.tmp',
    'agents/h/node_modules/x',
    'shared/proj/.venv/bin/python',
    'shared/x/__pycache__/a.pyc',
  ])
    assert.equal(ignoredPath(p), true, p)
  assert.equal(ignoredPath('shared/dist'), false) // a file named dist is kept
  assert.equal(commitMessage('you', ['a', 'b', 'c', 'd', 'e']), 'you: a, b, c +2 more')
  assert.equal(cleanWho('Juni <x>\n'), 'Juni x')
  assert.equal(cleanWho(''), 'auto')
})

test('git output parsing', () => {
  assert.deepEqual(parseStatus(' M shared/USER.md\0?? agents/h/memory/n.md\0R  shared/b.md\0shared/a.md\0'), ['shared/USER.md', 'agents/h/memory/n.md', 'shared/b.md', 'shared/a.md'])
  const sha = 'a'.repeat(40)
  const log = `\x1e${sha}\x1fyou\x1f2026-12-06T10:00:00+00:00\x1fyou: shared/USER.md\n\nM\tshared/USER.md\n\x1e${'b'.repeat(40)}\x1fauto\x1f2026-12-05T10:00:00+00:00\x1fauto: shared/USER.md\n\nD\tshared/USER.md\n`
  const v = parseLog(log, 'shared/USER.md')
  assert.equal(v.length, 2)
  assert.deepEqual([v[0].who, v[0].deleted, v[1].deleted], ['you', false, true])
})

test('history: commits by author after a quiet moment, per-file versions, diff, content of a version', async (t) => {
  const git = await findGit()
  if (!git) return t.skip('git is not installed')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-hist-'))
  fs.mkdirSync(path.join(home, 'shared'), { recursive: true })
  fs.mkdirSync(path.join(home, 'agents', 'juni', 'memory'), { recursive: true })
  fs.mkdirSync(path.join(home, 'agents', 'juni', 'avatars'), { recursive: true })
  fs.mkdirSync(path.join(home, 'secrets'), { recursive: true })
  fs.writeFileSync(path.join(home, 'shared', 'USER.md'), '# Owner\n')
  fs.writeFileSync(path.join(home, 'secrets', 'local-key'), 'TOP-SECRET')
  fs.writeFileSync(path.join(home, 'agents', 'juni', 'avatars', 'a.png'), 'png')
  let working: string | null = null
  const h = createHistory({ home, git, debounceMs: 150, maxWaitMs: 1000, guessWho: (rel) => (rel.startsWith('agents/juni/') ? working : null) })
  t.after(() => h.stop())
  await h.start()
  assert.equal(h.available(), true)
  assert.ok(!fs.existsSync(path.join(home, '.git')), 'no .git in igor home: the git dir is history.git')

  // the first commit holds the existing files, never secrets or avatars
  const tracked = (await (await import('./docker')).run(git, ['--git-dir', path.join(home, 'history.git'), 'ls-files'], { timeoutMs: 10_000 })).stdout
  assert.match(tracked, /shared\/USER\.md/)
  assert.doesNotMatch(tracked, /secrets|avatars|history\.git/)

  // the owner edits USER.md in the web app; an assistant writes its memory meanwhile
  h.note(['shared/USER.md'], 'you')
  fs.writeFileSync(path.join(home, 'shared', 'USER.md'), '# Owner\nlikes tea\n')
  working = 'Juni'
  fs.writeFileSync(path.join(home, 'agents', 'juni', 'memory', 'trips.md'), '# Trips\n')
  for (let i = 0; i < 40 && (await h.versions('agents/juni/memory/trips.md')).length === 0; i++) await sleep(100)
  working = null

  const userVersions = await h.versions('shared/USER.md')
  assert.equal(userVersions.length, 2)
  assert.equal(userVersions[0].who, 'you')
  assert.equal(userVersions[0].message, 'you: shared/USER.md')
  const trips = await h.versions('agents/juni/memory/trips.md')
  assert.equal(trips[0].who, 'Juni')

  const diff = await h.diff('shared/USER.md', userVersions[0].commit)
  assert.match(diff, /^\+likes tea$/m)
  assert.equal((await h.contentAt('shared/USER.md', userVersions[1].commit))?.toString(), '# Owner\n')

  // a change nobody claimed is "auto"; deleting is a version too, and its content is the one before
  fs.rmSync(path.join(home, 'agents', 'juni', 'memory', 'trips.md'))
  await h.flush()
  const after = await h.versions('agents/juni/memory/trips.md')
  assert.equal(after[0].deleted, true)
  assert.equal(after[0].who, 'auto')
  assert.equal((await h.contentAt('agents/juni/memory/trips.md', after[0].commit))?.toString(), '# Trips\n')

  // the watcher commits by itself after the quiet moment (no flush)
  const { run } = await import('./docker')
  const count = async () => Number((await run(git, ['--git-dir', path.join(home, 'history.git'), 'rev-list', '--count', 'HEAD'], { timeoutMs: 10_000 })).stdout.trim())
  const before = await count()
  fs.writeFileSync(path.join(home, 'shared', 'watched.md'), 'w\n')
  for (let i = 0; i < 30 && (await count()) === before; i++) await sleep(100)
  assert.equal(await count(), before + 1)

  // a revert is a new version with its own message, also when a commit that was under way takes it
  void h.flush()
  fs.writeFileSync(path.join(home, 'shared', 'USER.md'), '# Owner\n')
  await h.commitNow(['shared/USER.md'], 'you', 'you: shared/USER.md (back to the version of abc1234)')
  assert.equal((await h.versions('shared/USER.md'))[0].message, 'you: shared/USER.md (back to the version of abc1234)')

  // big files stay out
  fs.writeFileSync(path.join(home, 'shared', 'big.bin'), Buffer.alloc(6 * 1024 * 1024))
  await h.flush()
  assert.equal((await h.versions('shared/big.bin')).length, 0)
})

test('history: a repository inside a folder is left alone, also one an older igor recorded', async (t) => {
  const bin = await findGit()
  if (!bin) return t.skip('git is not installed')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-hist-'))
  const trace = path.join(home, 'trace')
  process.env.GIT_TRACE = trace
  t.after(() => void delete process.env.GIT_TRACE)
  const gitDir = path.join(home, 'history.git')
  const git = async (...args: string[]) => {
    const r = await run(bin, ['-c', 'user.name=x', '-c', 'user.email=x@localhost', ...args], { timeoutMs: 10_000 })
    assert.equal(r.code, 0, r.stderr)
    return r.stdout
  }
  const ofHistory = (...args: string[]) => git('--git-dir', gitDir, '--work-tree', home, ...args)
  const note = path.join(home, 'agents', 'juni', 'note.md')
  const repo = path.join(home, 'agents', 'juni', 'project')
  fs.mkdirSync(repo, { recursive: true })
  fs.writeFileSync(note, 'one\n')
  await git('init', '-q', repo)
  // without a commit yet: adding one like that would fail, and the note with it
  const h = createHistory({ home, git: bin, debounceMs: 60_000 })
  t.after(() => h.stop())
  await h.start()
  assert.equal((await h.versions('agents/juni/note.md')).length, 1)

  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  await git('-C', repo, 'add', 'a.txt')
  await git('-C', repo, 'commit', '-q', '-m', 'x')
  await ofHistory('add', 'agents/juni/project')
  assert.match(await ofHistory('ls-files', '--stage'), /^160000 .*project$/m, 'as older versions did')
  await ofHistory('commit', '-q', '-m', 'old')
  h.stop()

  const again = createHistory({ home, git: bin, debounceMs: 60_000 })
  t.after(() => again.stop())
  fs.rmSync(trace)
  fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n')
  await again.start()
  for (const text of ['two\n', 'three\n']) {
    fs.writeFileSync(note, text)
    fs.writeFileSync(path.join(repo, 'a.txt'), text)
    await again.flush()
  }
  assert.equal((await again.versions('agents/juni/note.md')).length, 3)
  assert.match(fs.readFileSync(trace, 'utf8'), /git .*status/)
  assert.doesNotMatch(fs.readFileSync(trace, 'utf8'), /cd \S*project/, 'git never went into it')
  assert.doesNotMatch(await ofHistory('ls-files', '--stage'), /160000/)
  assert.deepEqual((await ofHistory('ls-tree', '-r', '--name-only', 'HEAD')).trim().split('\n'), ['agents/juni/note.md'])
})

test('history: big trees, glob-like names, a stale lock, a broken repository, folder notes', async (t) => {
  const git = await findGit()
  if (!git) return t.skip('git is not installed')
  const { run } = await import('./docker')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-hist-'))
  const gitDir = path.join(home, 'history.git')
  fs.mkdirSync(path.join(home, 'shared', 'many'), { recursive: true })
  fs.mkdirSync(path.join(home, 'agents', 'juni', 'memory'), { recursive: true })
  // more paths than fit in argv (each name is long): they go to git on stdin
  const long = 'x'.repeat(180)
  for (let i = 0; i < 7000; i++) fs.writeFileSync(path.join(home, 'shared', 'many', `${long}-${i}.md`), '')
  fs.writeFileSync(path.join(home, 'agents', 'juni', 'memory', '[draft].md'), 'draft\n')
  fs.writeFileSync(path.join(home, 'agents', 'juni', 'memory', 'd.md'), 'd\n')
  const h = createHistory({ home, git, debounceMs: 60_000 })
  t.after(() => h.stop())
  await h.start()
  const count = async () => Number((await run(git, ['--git-dir', gitDir, 'rev-list', '--count', 'HEAD'], { timeoutMs: 10_000 })).stdout.trim())
  assert.equal(await count(), 1)
  const files = (await run(git, ['--git-dir', gitDir, 'ls-files'], { timeoutMs: 30_000, head: 10_000_000 })).stdout.split('\n').filter(Boolean)
  assert.equal(files.length, 7002)

  // [draft].md is a literal name, not a pattern matching d.md
  fs.writeFileSync(path.join(home, 'agents', 'juni', 'memory', 'd.md'), 'd2\n')
  await h.flush()
  assert.equal((await h.versions('agents/juni/memory/[draft].md')).length, 1)

  // a lock left by a git that died is taken away once it's old
  const lock = path.join(gitDir, 'index.lock')
  fs.writeFileSync(lock, '')
  const old = new Date(Date.now() - 10 * 60_000)
  fs.utimesSync(lock, old, old)
  fs.writeFileSync(path.join(home, 'shared', 'after-lock.md'), 'a\n')
  await h.flush()
  assert.equal((await h.versions('shared/after-lock.md')).length, 1)

  // a folder renamed from the web: the files under it are "you"
  h.note(['shared/many', 'shared/moved'], 'you')
  fs.renameSync(path.join(home, 'shared', 'many'), path.join(home, 'shared', 'moved'))
  await h.flush()
  assert.equal((await h.versions(`shared/moved/${long}-1.md`))[0]?.who, 'you')
  h.stop()

  // a broken repository is moved aside and a new one started
  const head = (await run(git, ['--git-dir', gitDir, 'symbolic-ref', 'HEAD'], { timeoutMs: 10_000 })).stdout.trim()
  fs.writeFileSync(path.join(gitDir, head), `${'d'.repeat(40)}\n`)
  const h2 = createHistory({ home, git, debounceMs: 60_000 })
  t.after(() => h2.stop())
  await h2.start()
  assert.equal(h2.available(), true)
  assert.ok(fs.readdirSync(home).some((n) => n.startsWith('history.git.broken-')))
  assert.equal(await count(), 1)
})

test('history is simply off without git', async () => {
  const h = createHistory({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'igor-hist-')), git: null })
  await h.start()
  assert.equal(h.available(), false)
  assert.deepEqual(await h.versions('shared/USER.md'), [])
})

test("history turns on with another git once there is one, and a git that can't run never harms the repository", async (t) => {
  const real = await findGit()
  if (!real) return t.skip('no git')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-hist-'))
  // the VM shares this very folder
  fs.mkdirSync(path.join(home, 'history.git'))
  const inode = fs.statSync(path.join(home, 'history.git')).ino
  let other: GitRunner | null = null
  const make = () => createHistory({ home, git: null, otherGit: () => other })
  const h = make()
  await h.start()
  assert.equal(h.available(), false)
  other = (args, o) => run(real, args, o)
  await h.start()
  assert.equal(h.available(), true)
  fs.writeFileSync(path.join(home, 'shared', 'USER.md'), 'one')
  await h.flush()
  assert.equal((await h.versions('shared/USER.md')).length, 1)
  h.stop()

  // the VM is off: docker says 125
  other = async () => ({ code: 125, stdout: '', stderr: 'Cannot connect to the Docker daemon', timedOut: false, aborted: false })
  const off = make()
  await off.start()
  assert.equal(off.available(), false)
  off.stop()
  assert.deepEqual(
    fs.readdirSync(home).filter((n) => n.includes('broken')),
    [],
  )
  assert.equal(fs.statSync(path.join(home, 'history.git')).ino, inode)
  fs.rmSync(home, { recursive: true, force: true })
})

test("the computer's git sees the history and its folders, nothing else, and no network", () => {
  const a = computerGitArgs('/h/igor', 'igor-computer:abc', { LC_ALL: 'C' }, ['status'])
  assert.deepEqual(
    a.filter((_, i) => a[i - 1] === '--mount'),
    ['history.git', 'agents', 'shared'].map((d) => `type=bind,source=/h/igor/${d},target=/h/igor/${d}`),
  )
  assert.equal(a[a.indexOf('--network') + 1], 'none')
  assert.deepEqual(a.slice(-2), ['igor-computer:abc', 'status'])
})
