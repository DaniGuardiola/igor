// What the app is told about a computer that doesn't start, with a docker that only fails.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { openDb } from '../db'
import { createComputer } from './computer'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-status-'))
const hold = path.join(dir, 'hold')
fs.writeFileSync(
  path.join(dir, 'docker'),
  `#!/bin/sh
case "$*" in
  *" version "*) exit 0 ;;
  *" pull "*) while [ -f "${hold}" ]; do sleep 0.02; done; echo "error from registry: denied" >&2 ;;
  *" inspect "*) echo "Error response from daemon: No such container" >&2 ;;
  *) echo "ERROR: failed to solve: process /bin/sh did not complete" >&2 ;;
esac
exit 1
`,
  { mode: 0o755 },
)
process.env.IGOR_DOCKER_BIN = path.join(dir, 'docker')
openDb(path.join(dir, 'test.db'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const until = async (ok: () => Promise<boolean>) => {
  while (!(await ok())) await new Promise((r) => setTimeout(r, 10))
}

test('a start that failed is not a computer that is off, until the next try gets going', async () => {
  const computer = createComputer({} as never)
  const off = await computer.status()
  assert.deepEqual([off.state, off.failed, off.detail], ['stopped', false, null])

  await assert.rejects(computer.ensureRunning())
  const failed = await computer.status()
  assert.deepEqual([failed.state, failed.failed], ['stopped', true])
  assert.equal(failed.detail, 'It couldn’t be built on this Mac.', 'igor’s words, not Docker’s')

  // the health tick's try finds the image failed a moment ago: nothing new to say
  const again = computer.ensureRunning()
  assert.equal((await computer.status()).failed, true)
  await assert.rejects(again)
  assert.equal((await computer.status()).detail, failed.detail)

  // the owner's starts over
  fs.writeFileSync(hold, '')
  const retry = computer.ensureRunning({ retryImage: true })
  const st = await computer.status()
  assert.deepEqual([st.state, st.failed, st.detail], ['starting', false, null])
  await until(async () => (await computer.status()).setup?.step === 'download')
  fs.rmSync(hold)
  await assert.rejects(retry)
  assert.equal((await computer.status()).failed, true)
})
