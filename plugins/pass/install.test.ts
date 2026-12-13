import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { readMarker } from '@server/connectors/install'
import { fakeRunner, names, tmp, touch } from '@server/connectors/test-fixtures/runner'
import { installPass, PASS_MCP, passPackage } from './install'

test('nothing installed means it needs setting up', () => {
  const root = tmp()
  assert.equal(passPackage({ runtime: path.join(root, 'runtime') }), null)
})

test('set up fetches the pinned commit, installs without scripts, builds, drops the build tools', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run, download, calls } = fakeRunner({ files: ['package.json'] })
  await installPass(l, { run, download, bun: '/usr/bin/bun', progress: () => {} })
  assert.deepEqual(calls[0], { command: 'download', args: [PASS_MCP.repo, PASS_MCP.commit] })
  assert.deepEqual(names(calls.slice(1)), ['bun install', 'bun node_modules/typescript/bin/tsc -p', 'bun install'])
  assert.ok(calls.filter((c) => c.args[0] === 'install').every((c) => c.args.includes('--ignore-scripts') && c.args.includes('--frozen-lockfile')))
  assert.ok(calls.at(-1)!.args.includes('--production'))
  assert.equal(passPackage(l), path.join(l.runtime, 'src'))
  assert.equal(readMarker(l.runtime).source, PASS_MCP.commit)
})

test('a failed step stops there, says why, and leaves it not installed', async () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  const { run, download, calls } = fakeRunner({ files: [], fail: (c) => c.args[0] === 'install' })
  await assert.rejects(installPass(l, { run, download, bun: 'bun', progress: () => {} }), /Installing its packages didn’t work: .*could not reach the registry/)
  assert.ok(!calls.some((c) => c.args.some((a) => a.endsWith('tsc'))))
  assert.equal(passPackage(l), null)
})

test('an install of another pinned version needs setting up again', () => {
  const root = tmp()
  const l = { runtime: path.join(root, 'runtime') }
  touch(path.join(l.runtime, 'src', 'dist', 'server.js'))
  fs.writeFileSync(path.join(l.runtime, 'installed.json'), JSON.stringify({ source: 'a'.repeat(40) }))
  assert.equal(passPackage(l), null)
})
