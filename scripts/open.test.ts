import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const KEY = 'k'.repeat(40)
const REPO = path.resolve(import.meta.dirname, '..')

/** `pnpm open` with its own igor home and a fake `open` that writes down what it's asked to open */
function runOpen(port: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-open-'))
  fs.mkdirSync(path.join(dir, 'secrets'))
  fs.writeFileSync(path.join(dir, 'secrets', 'local-key'), KEY)
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ port }))
  fs.writeFileSync(path.join(dir, 'open'), `#!/bin/sh\nprintf '%s' "$1" > '${dir}/opened'\n`, { mode: 0o755 })
  return new Promise<{ code: number; out: string; opened: string | null }>((resolve) => {
    execFile(process.execPath, ['--import', 'tsx', path.join(REPO, 'scripts/open.ts')], { cwd: REPO, env: { ...process.env, IGOR_HOME: dir, PATH: `${dir}:${process.env.PATH}`, IGOR_OPEN_WAIT_MS: '0' } }, (e, stdout, stderr) => {
      const file = path.join(dir, 'opened')
      const opened = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
      fs.rmSync(dir, { recursive: true })
      resolve({ code: e ? Number(e.code) : 0, out: stdout + stderr, opened })
    })
  })
}

test('pnpm open opens the running igor with its key, and never prints the key', async () => {
  const server = http.createServer((req, res) => res.writeHead(req.headers['x-igor-key'] === KEY ? 200 : 401).end('null'))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  const up = await runOpen(port)
  assert.equal(up.code, 0, up.out)
  assert.equal(up.opened, `http://localhost:${port}/?key=${KEY}`)
  assert.ok(!up.out.includes(KEY))
  await new Promise((r) => server.close(r))

  const down = await runOpen(port)
  assert.equal(down.code, 1)
  assert.equal(down.opened, null)
  assert.match(down.out, /isn't running/)
})
