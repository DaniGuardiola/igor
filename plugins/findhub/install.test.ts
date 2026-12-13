import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Runner } from '@server/connectors/install'
import { resolveBin } from '@server/connectors/proc'
import { fakeRunner, names, tmp, touch } from '@server/connectors/test-fixtures/runner'
import { FIND_MY_TOOLS, findHubPlan, findHubRuntime, findPython, installFindHub, requirementsHash, type FindHubLayout } from './install'

function fhLayout(): FindHubLayout {
  const root = tmp()
  const requirements = path.join(root, 'requirements.txt')
  fs.writeFileSync(requirements, 'gpsoauth==2.0.0\n')
  return { dir: path.join(root, 'findhub'), requirements }
}
const python = async () => '/opt/homebrew/bin/python3.14'

test('a fresh Mac needs the source and a venv', async () => {
  const l = fhLayout()
  const rt = findHubRuntime(l)
  assert.deepEqual(rt, { python: null, source: null })
  assert.deepEqual(findHubPlan(rt), { source: true, venv: true })

  const { run, download, calls } = fakeRunner({ files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, download, python })
  assert.deepEqual(calls[0], { command: 'download', args: [FIND_MY_TOOLS.repo, FIND_MY_TOOLS.commit] })
  assert.deepEqual(names(calls.slice(1)), ['python3.14 -m venv', 'python -m pip'])
  assert.ok(calls[2].args.includes('--require-virtualenv') && calls[2].args.includes(l.requirements))
  const after = findHubRuntime(l)
  assert.equal(after.python, path.join(l.dir, 'runtime', 'venv', 'bin', 'python'))
  assert.equal(after.source, path.join(l.dir, 'runtime', 'src'))
  assert.deepEqual(findHubPlan(after), { source: false, venv: false })
})

test('a working venv with an outdated source keeps its venv; only the source is fetched', async () => {
  const l = fhLayout()
  const runtime = path.join(l.dir, 'runtime')
  touch(path.join(runtime, 'venv', 'bin', 'python'))
  touch(path.join(runtime, 'src', 'NovaApi', '__init__.py'))
  fs.writeFileSync(path.join(runtime, 'installed.json'), JSON.stringify({ venv: requirementsHash(l.requirements), source: 'a'.repeat(40) }))
  const rt = findHubRuntime(l)
  assert.equal(rt.python, path.join(runtime, 'venv', 'bin', 'python'))
  assert.equal(rt.source, null)
  assert.deepEqual(findHubPlan(rt), { source: true, venv: false })

  const { run, download, calls } = fakeRunner({ files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, download, python })
  assert.ok(calls.every((c) => c.command === 'download'))
  assert.deepEqual(findHubPlan(findHubRuntime(l)), { source: false, venv: false })
})

test("the source-only fetch on first use doesn't build a venv", async () => {
  const l = fhLayout()
  const { run, download, calls } = fakeRunner({ files: ['NovaApi/__init__.py'] })
  await installFindHub(l, { run, download, python, only: 'source' })
  assert.ok(calls.every((c) => c.command === 'download'))
  assert.equal(findHubRuntime(l).python, null)
})

test('a failed package install leaves no half-made venv counted as installed', async () => {
  const l = fhLayout()
  const { run, download } = fakeRunner({ files: ['NovaApi/__init__.py'], fail: (c) => c.args.includes('pip') })
  await assert.rejects(installFindHub(l, { run, download, python }), /Installing its Python packages didn’t work/)
  const rt = findHubRuntime(l)
  assert.equal(rt.python, null) // bin/python exists, but the venv was never marked finished
  assert.ok(rt.source) // the download that did finish is kept
  assert.deepEqual(findHubPlan(rt), { source: false, venv: true })
})

test('picks the newest Python that is 3.10 or newer', async () => {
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

test('the worker is Python that can be read', { skip: !resolveBin('python3') }, () => {
  execFileSync(resolveBin('python3')!, ['-I', '-c', 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf8").read())', path.join(import.meta.dirname, 'findhub-helper/worker.py')])
})
