import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import {
  download,
  FIND_MY_TOOLS,
  findHubInstalled,
  findHubPlan,
  findHubRuntime,
  findPython,
  gitTree,
  installFindHub,
  installPass,
  PASS_MCP,
  passPackage,
  readMarker,
  requirementsHash,
  type FindHubLayout,
  type Runner,
  type Source,
} from './install'
import type { RunResult } from './proc'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'igor-install-'))
const touch = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
}

interface Call {
  command: string
  args: string[]
  cwd?: string
}

/**
 * A fake runner and download: record everything and do what the real ones would leave behind (the
 * project's files, tsc → dist/server.js, venv → bin/python). `fail` makes the first matching call exit 1.
 */
function fakeRunner(opts: { files: string[]; fail?: (c: Call) => boolean }) {
  const calls: Call[] = []
  let failed = false
  const download = async (src: Source, dir: string) => {
    calls.push({ command: 'download', args: [src.repo, src.commit] })
    for (const f of opts.files) touch(path.join(dir, f))
  }
  const run: Runner = async (command, args, o) => {
    const call = { command, args, cwd: o.cwd }
    calls.push(call)
    const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
    if (!failed && opts.fail?.(call)) {
      failed = true
      return { code: 1, stdout: '', stderr: 'npm ERR! network\nnpm ERR! could not reach the registry' }
    }
    if (args.some((a) => a.endsWith('tsc')) && o.cwd) touch(path.join(o.cwd, 'dist', 'server.js'))
    if (args[0] === '-m' && args[1] === 'venv') touch(path.join(args[2], 'bin', 'python'))
    return ok()
  }
  return { run, download, calls }
}

const names = (calls: Call[]) => calls.map((c) => [path.basename(c.command), ...c.args.filter((a) => !a.startsWith('/') && !a.startsWith('--'))].slice(0, 3).join(' '))

// ── the download ──

test('a project is downloaded without git, and only the pinned tree is accepted', async (t) => {
  const root = tmp()
  const project = path.join(root, 'project-abc')
  touch(path.join(project, 'a', 'empty.txt'))
  fs.writeFileSync(path.join(project, 'a.txt'), 'hello\n')
  fs.writeFileSync(path.join(project, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
  fs.symlinkSync('a.txt', path.join(project, 'link'))
  // what git says: git init; git add -A; git write-tree
  const tree = '62b579e638c146c1e82a08fa6660d0ca9a0e735d'
  assert.equal(gitTree(project), tree)

  execFileSync('/usr/bin/tar', ['-czf', path.join(root, 'p.tgz'), '-C', root, 'project-abc'])
  const asked: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url)
    return new Response(fs.readFileSync(path.join(root, 'p.tgz')))
  })
  const dir = path.join(root, 'out', 'src')
  await download({ repo: 'someone/project', commit: 'abc', tree }, dir)
  assert.deepEqual(asked, ['https://codeload.github.com/someone/project/tar.gz/abc'])
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hello\n')
  await assert.rejects(download({ repo: 'someone/project', commit: 'abc', tree: 'f'.repeat(40) }, dir), /isn't the expected version/)
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), [], 'nothing of a refused download stays')
})

// ── Proton Pass ──

test('pass: nothing installed means it needs setting up', () => {
  const root = tmp()
  assert.equal(passPackage({ runtime: path.join(root, 'runtime') }), null)
})

test('pass: set up fetches the pinned commit, installs without scripts, builds, drops the build tools', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run, download, calls } = fakeRunner({ files: ['package.json'] })
  const steps: string[] = []
  await installPass(l, { run, download, bun: '/usr/bin/bun', progress: (s) => steps.push(s) })
  assert.deepEqual(calls[0], { command: 'download', args: [PASS_MCP.repo, PASS_MCP.commit] })
  assert.deepEqual(names(calls.slice(1)), ['bun install', 'bun node_modules/typescript/bin/tsc -p', 'bun install'])
  assert.ok(calls.filter((c) => c.args[0] === 'install').every((c) => c.args.includes('--ignore-scripts') && c.args.includes('--frozen-lockfile')))
  assert.ok(calls.at(-1)!.args.includes('--production'))
  assert.equal(passPackage(l), path.join(l.runtime, 'src'))
  assert.equal(readMarker(l.runtime).source, PASS_MCP.commit)
  assert.ok(steps.length >= 3)
})

test('pass: a failed step stops there, says why, and leaves it not installed', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run, download, calls } = fakeRunner({ files: [], fail: (c) => c.args[0] === 'install' })
  await assert.rejects(installPass(l, { run, download, bun: 'bun', progress: () => {} }), /Installing its packages didn't work: .*could not reach the registry/)
  assert.ok(!calls.some((c) => c.args.some((a) => a.endsWith('tsc'))))
  assert.equal(passPackage(l), null)
})

test('pass: an install of another pinned version needs setting up again', () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  touch(path.join(l.runtime, 'src', 'dist', 'server.js'))
  fs.writeFileSync(path.join(l.runtime, 'installed.json'), JSON.stringify({ source: 'a'.repeat(40) }))
  assert.equal(passPackage(l), null)
})

// ── Find Hub ──

function fhLayout(): FindHubLayout {
  const root = tmp()
  const requirements = path.join(root, 'requirements.txt')
  fs.writeFileSync(requirements, 'gpsoauth==2.0.0\n')
  return { dir: path.join(root, 'findhub'), requirements }
}
const python = async () => '/opt/homebrew/bin/python3.14'

test('find hub: a fresh Mac needs the source and a venv', async () => {
  const l = fhLayout()
  const rt = findHubRuntime(l)
  assert.deepEqual(rt, { python: null, source: null })
  assert.equal(findHubInstalled(rt), false)
  assert.deepEqual(findHubPlan(rt), { source: true, venv: true })

  const { run, download, calls } = fakeRunner({ files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, download, python, progress: () => {} })
  assert.deepEqual(calls[0], { command: 'download', args: [FIND_MY_TOOLS.repo, FIND_MY_TOOLS.commit] })
  assert.deepEqual(names(calls.slice(1)), ['python3.14 -m venv', 'python -m pip'])
  assert.ok(calls[2].args.includes('--require-virtualenv') && calls[2].args.includes(l.requirements))
  const after = findHubRuntime(l)
  assert.equal(after.python, path.join(l.dir, 'runtime', 'venv', 'bin', 'python'))
  assert.equal(after.source, path.join(l.dir, 'runtime', 'src'))
  assert.equal(findHubInstalled(after), true)
  assert.deepEqual(findHubPlan(after), { source: false, venv: false })
})

test('find hub: a working venv with an outdated source keeps its venv; only the source is fetched', async () => {
  const l = fhLayout()
  const runtime = path.join(l.dir, 'runtime')
  touch(path.join(runtime, 'venv', 'bin', 'python'))
  touch(path.join(runtime, 'src', 'NovaApi', '__init__.py'))
  fs.writeFileSync(path.join(runtime, 'installed.json'), JSON.stringify({ venv: requirementsHash(l.requirements), source: 'a'.repeat(40) }))
  const rt = findHubRuntime(l)
  assert.equal(rt.python, path.join(runtime, 'venv', 'bin', 'python'))
  assert.equal(rt.source, null)
  assert.equal(findHubInstalled(rt), true)
  assert.deepEqual(findHubPlan(rt), { source: true, venv: false })

  const { run, download, calls } = fakeRunner({ files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, download, python, progress: () => {} })
  assert.ok(calls.every((c) => c.command === 'download'))
  assert.deepEqual(findHubPlan(findHubRuntime(l)), { source: false, venv: false })
})

test("find hub: the source-only fetch on first use doesn't build a venv", async () => {
  const l = fhLayout()
  const { run, download, calls } = fakeRunner({ files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, download, python, progress: () => {}, only: 'source' })
  assert.ok(calls.every((c) => c.command === 'download'))
  assert.equal(findHubRuntime(l).python, null)
})

test('find hub: a failed package install leaves no half-made venv counted as installed', async () => {
  const l = fhLayout()
  const { run, download } = fakeRunner({ files: ['NovaApi/__init__.py'], fail: (c) => c.args.includes('pip') })
  await assert.rejects(installFindHub(l, { run, download, python, progress: () => {} }), /Installing its Python packages didn't work/)
  const rt = findHubRuntime(l)
  assert.equal(rt.python, null) // bin/python exists, but the venv was never marked finished
  assert.ok(rt.source) // the download that did finish is kept
  assert.deepEqual(findHubPlan(rt), { source: false, venv: true })
})

test('find hub: picks the newest Python that is 3.10 or newer', async () => {
  const versions: Record<string, string> = { '/a/python3.14': '', '/a/python3.12': '3.12', '/usr/bin/python3': '3.9' }
  const resolve = (n: string) => ({ 'python3.14': '/a/python3.14', 'python3.12': '/a/python3.12', python3: '/usr/bin/python3' })[n] ?? null
  const run: Runner = async (command) => (versions[command] ? { code: 0, stdout: `${versions[command]}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'broken' })
  assert.equal(await findPython(run, resolve), '/a/python3.12')
  const old: Runner = async () => ({ code: 0, stdout: '3.9\n', stderr: '' })
  await assert.rejects(
    findPython(old, (n) => (n === 'python3' ? '/usr/bin/python3' : null)),
    /Python 3\.10 or newer/,
  )
})
