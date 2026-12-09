import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { endLeftovers, run } from './proc'

const dies = (child: ReturnType<typeof spawn>) => new Promise<boolean>((r) => (child.once('exit', () => r(true)), setTimeout(() => r(false), 500)))

test('what a killed igor left running is ended, and nothing that only has its number', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-pids-')), 'pids')
  const [mine, other] = [0, 1].map(() => spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' }))
  const write = (pids: [number, number][]) => fs.writeFileSync(file, JSON.stringify(pids))
  write([
    [mine.pid!, Date.now()],
    [other.pid!, Date.now() - 60_000],
    [999_999, Date.now()],
  ])
  const gone = [dies(mine), dies(other)]
  assert.deepEqual(endLeftovers(file), [mine.pid])
  assert.deepEqual(await Promise.all(gone), [true, false])
  assert.ok(!fs.existsSync(file))
  assert.deepEqual(endLeftovers(file), [])
  other.kill()
})

test('what was stopped before it started doesn’t start', async () => {
  await assert.rejects(run('/bin/sleep', ['1'], { timeoutMs: 5_000, signal: AbortSignal.abort() }), { kind: 'aborted' })
})
