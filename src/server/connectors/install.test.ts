import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  FIND_MY_TOOLS,
  findHubInstalled,
  findHubPlan,
  findHubRuntime,
  findPython,
  installFindHub,
  installPass,
  PASS_MCP,
  passPackage,
  readMarker,
  requirementsHash,
  type FindHubLayout,
  type Runner,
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
 * A fake runner: records every command and does what the real one would leave behind (git
 * checkout → files, tsc → dist/server.js, venv → bin/python). `fail` makes the first matching call exit 1.
 */
function fakeRunner(opts: { commit: string; files: string[]; fail?: (c: Call) => boolean }) {
  const calls: Call[] = []
  let failed = false
  const run: Runner = async (command, args, o) => {
    const call = { command, args, cwd: o.cwd }
    calls.push(call)
    const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
    if (!failed && opts.fail?.(call)) {
      failed = true
      return { code: 1, stdout: '', stderr: 'npm ERR! network\nnpm ERR! could not reach the registry' }
    }
    const dir = args[0] === '-C' ? args[1] : undefined
    if (args.includes('checkout') && dir) for (const f of opts.files) touch(path.join(dir, f))
    if (args.includes('rev-parse')) return ok(`${opts.commit}\n`)
    if (args[0]?.endsWith('tsc') && o.cwd) touch(path.join(o.cwd, 'dist', 'server.js'))
    if (args[0] === '-m' && args[1] === 'venv') touch(path.join(args[2], 'bin', 'python'))
    return ok()
  }
  return { run, calls }
}

const names = (calls: Call[]) => calls.map((c) => [path.basename(c.command), ...c.args.filter((a) => !a.startsWith('/'))].slice(0, 3).join(' '))

// ── Proton Pass ──

test('pass: nothing installed means it needs setting up', () => {
  const root = tmp()
  assert.equal(passPackage({ runtime: path.join(root, 'runtime') }), null)
})

test('pass: set up fetches the pinned commit, installs without scripts, builds, prunes', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run, calls } = fakeRunner({ commit: PASS_MCP.commit, files: ['package.json'] })
  const steps: string[] = []
  await installPass(l, { run, git: '/usr/bin/git', node: '/usr/bin/node', npm: '/usr/bin/npm', progress: (s) => steps.push(s) })
  assert.deepEqual(names(calls), ['git init -q', 'git -C fetch', 'git -C -c', 'git -C rev-parse', 'npm ci --ignore-scripts', 'node node_modules/typescript/bin/tsc -p', 'npm prune --omit=dev'])
  const fetch = calls[1].args
  assert.ok(fetch.includes(PASS_MCP.repo) && fetch.includes(PASS_MCP.commit))
  assert.ok(calls.filter((c) => path.basename(c.command) === 'npm').every((c) => c.args.includes('--ignore-scripts')))
  assert.equal(passPackage(l), path.join(l.runtime, 'src'))
  assert.equal(readMarker(l.runtime).source, PASS_MCP.commit)
  assert.ok(steps.length >= 3)
})

test('pass: a failed step stops there, says why, and leaves it not installed', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run, calls } = fakeRunner({ commit: PASS_MCP.commit, files: [], fail: (c) => c.args[0] === 'ci' })
  await assert.rejects(installPass(l, { run, git: 'git', node: 'node', npm: 'npm', progress: () => {} }), /Installing its packages didn't work: .*could not reach the registry/)
  assert.ok(!calls.some((c) => c.args[0]?.endsWith('tsc')))
  assert.equal(passPackage(l), null)
})

test('pass: a download of the wrong commit is refused', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run } = fakeRunner({ commit: 'f'.repeat(40), files: [] })
  await assert.rejects(installPass(l, { run, git: 'git', node: 'node', npm: 'npm', progress: () => {} }), /isn't the expected version/)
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

  const { run, calls } = fakeRunner({ commit: FIND_MY_TOOLS.commit, files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, git: 'git', python, progress: () => {} })
  assert.deepEqual(names(calls), ['git init -q', 'git -C fetch', 'git -C -c', 'git -C rev-parse', 'python3.14 -m venv', 'python -m pip'])
  assert.ok(calls[1].args.includes(FIND_MY_TOOLS.repo) && calls[1].args.includes(FIND_MY_TOOLS.commit))
  assert.ok(calls[5].args.includes('--require-virtualenv') && calls[5].args.includes(l.requirements))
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

  const { run, calls } = fakeRunner({ commit: FIND_MY_TOOLS.commit, files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, git: 'git', python, progress: () => {} })
  assert.ok(calls.every((c) => path.basename(c.command) === 'git'))
  assert.deepEqual(findHubPlan(findHubRuntime(l)), { source: false, venv: false })
})

test("find hub: the source-only fetch on first use doesn't build a venv", async () => {
  const l = fhLayout()
  const { run, calls } = fakeRunner({ commit: FIND_MY_TOOLS.commit, files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, git: 'git', python, progress: () => {}, only: 'source' })
  assert.ok(calls.every((c) => path.basename(c.command) === 'git'))
  assert.equal(findHubRuntime(l).python, null)
})

test('find hub: a failed package install leaves no half-made venv counted as installed', async () => {
  const l = fhLayout()
  const { run } = fakeRunner({ commit: FIND_MY_TOOLS.commit, files: ['NovaApi/__init__.py'], fail: (c) => c.args.includes('pip') })
  await assert.rejects(installFindHub(l, { run, git: 'git', python, progress: () => {} }), /Installing its Python packages didn't work/)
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
  await assert.rejects(findPython(old, (n) => (n === 'python3' ? '/usr/bin/python3' : null)), /Python 3\.10 or newer/)
})
