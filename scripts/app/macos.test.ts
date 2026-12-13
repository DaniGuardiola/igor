// The Mac app's logic (macos/Logic.swift) has its tests in Swift too: macos/tests/main.swift.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const macos = path.resolve(import.meta.dirname, '../../macos')

test("the Mac app's logic", (t) => {
  if (process.platform !== 'darwin' || spawnSync('xcode-select', ['-p']).status !== 0) return t.skip('needs Swift')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-swift-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const run = (command: string, args: string[]) => {
    const r = spawnSync(command, args, { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
  }
  run('swiftc', ['-swift-version', '5', path.join(macos, 'Logic.swift'), path.join(macos, 'tests/main.swift'), '-o', path.join(dir, 'tests')])
  run(path.join(dir, 'tests'), [path.join(macos, '../src/shared/address.json')])
})
