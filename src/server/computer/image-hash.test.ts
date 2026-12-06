import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { ignorePatterns, imageFiles, imageHash, imageRepo, imageTag, IMAGE_REPO, readVersionsLock } from './image-hash'

const REPO = path.resolve(import.meta.dirname, '../../..')

const tmpDirs: string[] = []
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

function fakeRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-image-hash-'))
  tmpDirs.push(dir)
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'computer', rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, 'computer', rel), body)
  }
  return dir
}

test('the hash is 12 hex characters and stable', () => {
  const h = imageHash(REPO)
  assert.match(h, /^[0-9a-f]{12}$/)
  assert.equal(imageHash(REPO), h)
  assert.equal(imageTag(REPO), `igor-computer:${h}`)
})

test('runtime/ and .DS_Store do not count; everything else does', () => {
  const base = { Dockerfile: 'FROM x\n', 'root/etc/a.sh': 'echo a\n', 'runtime/igor-run': 'v1\n' }
  const a = fakeRepo(base)
  const h = imageHash(a)
  assert.deepEqual(imageFiles(a), ['Dockerfile', 'root/etc/a.sh'])

  fs.writeFileSync(path.join(a, 'computer/runtime/igor-run'), 'v2\n')
  fs.writeFileSync(path.join(a, 'computer/runtime/guide.md'), 'new\n')
  fs.writeFileSync(path.join(a, 'computer/.DS_Store'), 'junk')
  fs.writeFileSync(path.join(a, 'computer/root/.DS_Store'), 'junk')
  assert.equal(imageHash(a), h, 'runtime edits and Finder files need no new image')

  fs.writeFileSync(path.join(a, 'computer/root/etc/a.sh'), 'echo b\n')
  assert.notEqual(imageHash(a), h, 'a content change is a new image')

  // a nested folder called runtime is part of the image; only the top-level one is mounted
  const b = fakeRepo({ ...base, 'root/opt/runtime/x': '1' })
  assert.notEqual(imageHash(b), h)
  assert.ok(imageFiles(b).includes('root/opt/runtime/x'))
})

test('what .dockerignore leaves out of the build context does not count either', () => {
  const base = { Dockerfile: 'FROM x\n', 'test.sh': 'check v1\n', 'docs/a.md': 'a', 'root/x': '1', '.dockerignore': 'runtime\ntest.sh\n# comment\n/docs/\n**/.DS_Store\n' }
  const a = fakeRepo(base)
  assert.deepEqual(imageFiles(a), ['Dockerfile', 'root/x'])
  const h = imageHash(a)
  fs.writeFileSync(path.join(a, 'computer/test.sh'), 'check v2\n')
  fs.writeFileSync(path.join(a, 'computer/.dockerignore'), 'runtime\ntest.sh\ndocs\n')
  assert.equal(imageHash(a), h, 'a test-only edit is the same image')
  // a pattern the hash can't follow is an error, not a silent mismatch
  const b = fakeRepo({ ...base, '.dockerignore': '*.md\n' })
  assert.throws(() => imageFiles(b), /unsupported pattern/)
})

test("the repo's .dockerignore is understood and leaves out runtime/ and test.sh", () => {
  const pats = ignorePatterns(REPO)
  assert.ok(pats.includes('runtime') && pats.includes('test.sh'))
  const files = imageFiles(REPO)
  assert.ok(files.includes('Dockerfile'))
  assert.ok(!files.some((f) => f === 'test.sh' || f === '.dockerignore' || f.startsWith('runtime/')))
})

test('a rename changes the hash even with the same bytes', () => {
  const a = fakeRepo({ 'a.txt': 'x', 'b.txt': 'y' })
  const b = fakeRepo({ 'a.txt': 'xy', 'b.txt': '' })
  const c = fakeRepo({ 'c.txt': 'x', 'b.txt': 'y' })
  assert.notEqual(imageHash(a), imageHash(b), 'file boundaries count')
  assert.notEqual(imageHash(a), imageHash(c), 'names count')
})

test('plain node (the GitHub Action) prints the same hash as the module', () => {
  const file = path.join(import.meta.dirname, 'image-hash.ts')
  const r = spawnSync(process.execPath, ['--no-warnings', file], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), imageHash(REPO))
  const other = fakeRepo({ Dockerfile: 'FROM y\n' })
  const r2 = spawnSync(process.execPath, ['--no-warnings', file, other], { encoding: 'utf8' })
  assert.equal(r2.stdout.trim(), imageHash(other))
})

test('image repo: ghcr.io/<owner>/igor-computer, overridable', () => {
  assert.match(IMAGE_REPO, /^ghcr\.io\/[a-z0-9-]+\/igor-computer$/)
  assert.equal(imageRepo({}), IMAGE_REPO)
  assert.equal(imageRepo({ IGOR_IMAGE_REPO: 'ghcr.io/someone/igor-computer' }), 'ghcr.io/someone/igor-computer')
  // the setting (a fork publishing its own images) wins over the environment
  assert.equal(imageRepo({ IGOR_IMAGE_REPO: 'ghcr.io/someone/igor-computer' }, ' ghcr.io/fork/igor-computer '), 'ghcr.io/fork/igor-computer')
  assert.equal(imageRepo({}, ''), IMAGE_REPO)
})

test('versions.lock agrees with the repo', () => {
  const lock = readVersionsLock(REPO)
  // the in-computer Claude Code is the CLI the Agent SDK was released with
  const sdk = JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules/@anthropic-ai/claude-agent-sdk/package.json'), 'utf8'))
  assert.equal(lock.CLAUDE_CODE_VERSION, sdk.claudeCodeVersion, 'bump CLAUDE_CODE_VERSION in computer/versions.lock with the SDK')
  // the Dockerfile's base is the pinned one
  const dockerfile = fs.readFileSync(path.join(REPO, 'computer/Dockerfile'), 'utf8')
  assert.match(lock.BASE_IMAGE, /^lscr\.io\/linuxserver\/webtop@sha256:[0-9a-f]{64}$/)
  assert.ok(dockerfile.includes(`ARG BASE_IMAGE=${lock.BASE_IMAGE}\n`), 'Dockerfile ARG BASE_IMAGE must equal versions.lock')
  // every release binary has a checksum for both architectures
  for (const [k, v] of Object.entries(lock)) {
    if (k.endsWith('_VERSION')) assert.match(v, /^\d+\.\d+(\.\d+)?$/, k)
    if (k.includes('_SHA256_')) assert.match(v, /^[0-9a-f]{64}$/, k)
  }
  for (const tool of ['NODE', 'GH', 'YQ', 'UV', 'TYPST', 'PANDOC', 'BUN']) {
    assert.ok(lock[`${tool}_SHA256_ARM64`] && lock[`${tool}_SHA256_AMD64`], `${tool} checksums`)
  }
  for (const k of ['PNPM_VERSION', 'AGENT_BROWSER_VERSION', 'CODEX_VERSION', 'CHROME_REFRESH']) assert.ok(lock[k], k)
})

test('the package lists the Dockerfile installs exist and are pinned', () => {
  for (const f of ['apt.txt', 'npm.txt', 'uv.txt', 'python.txt']) {
    const lines = fs
      .readFileSync(path.join(REPO, 'computer/packages', f), 'utf8')
      .split('\n')
      .map((l) => l.replace(/#.*/, '').trim())
      .filter(Boolean)
    assert.ok(lines.length > 0, f)
    if (f === 'npm.txt') for (const l of lines) assert.match(l, /^(@[\w.-]+\/)?[\w.-]+@\d[\w.-]*$/, `${f}: ${l}`)
    if (f === 'uv.txt' || f === 'python.txt') for (const l of lines) assert.match(l, /^[\w.-]+(\[[\w,.-]+\])?==[\w.]+$/, `${f}: ${l}`)
  }
})
