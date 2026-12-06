// What igor on this machine is doing, as the command and the Mac app see it: with a stand-in for the server.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-user-'))
const { announce, runningServer, thisMachine, unannounce } = await import('./local')
const { lockHome } = await import('./lock')
const { logTail, state } = await import('./service')
const { ensureHome, paths } = await import('../server/config')
ensureHome()
fs.writeFileSync(path.join(paths.secrets, 'local-key'), 'the-key\n')

let key: string | undefined
const server = createServer((req, res) => {
  key = req.headers['x-igor-key'] as string
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ version: '1.2.3', pid: process.pid, background: true }))
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const port = (server.address() as AddressInfo).port
after(() => server.close())

test('nothing runs', async () => {
  assert.equal(thisMachine(), null)
  assert.deepEqual(await state(), { state: 'stopped', detail: null, service: null })
})

test('a running server is found by what it left in the home, and asked with the key', async () => {
  announce(port)
  assert.deepEqual(thisMachine(), { name: process.platform === 'darwin' ? 'This Mac' : 'This computer', address: `http://127.0.0.1:${port}`, key: 'the-key' })
  const s = await state()
  assert.equal(s.state, 'running')
  assert.equal(s.service?.version, '1.2.3')
  assert.equal(key, 'the-key')
})

test("one that waits for its port says why, and whoever has the port doesn't get the key", async () => {
  key = undefined
  announce(port, 'Another program uses port 7420.')
  assert.deepEqual(await state(), { state: 'failing', detail: 'Another program uses port 7420.', service: null })
  assert.equal(key, undefined)
})

test('a server that is up but does not answer yet is starting', async () => {
  announce(1)
  assert.equal((await state()).state, 'starting')
  unannounce()
  assert.equal(runningServer(), null)
})

test('what a dead server left behind counts for nothing', async () => {
  const gone = spawn('/usr/bin/true')
  await new Promise((r) => gone.on('close', r))
  fs.writeFileSync(path.join(paths.home, 'server.json'), JSON.stringify({ pid: gone.pid, address: `http://localhost:${port}`, api: `http://127.0.0.1:${port}`, problem: null }))
  assert.equal(thisMachine(), null)
  assert.equal((await state()).state, 'stopped')
  // nor is it taken away by a server that isn't that one
  unannounce()
  assert.equal(runningServer()?.pid, gone.pid)
})

test('one server per home; the lock goes with its process, however that ends', async () => {
  const other = spawn(process.execPath, ['--import', 'tsx', '-e', `import('${path.join(import.meta.dirname, 'lock.ts')}').then((m) => { console.log(m.lockHome()); setInterval(() => {}, 1000) })`], { env: { ...process.env, IGOR_HOME: paths.home }, stdio: ['ignore', 'pipe', 'inherit'] })
  const said = await new Promise<string>((r) => other.stdout.once('data', (d) => r(String(d).trim())))
  assert.equal(said, 'true')
  assert.equal(lockHome(), false)
  other.kill('SIGKILL')
  await new Promise((r) => other.on('close', r))
  assert.equal(lockHome(), true)
  assert.equal(lockHome(), true)
})

test('the end of the log', () => {
  fs.writeFileSync(paths.log, 'a\nb\nc\n')
  assert.equal(logTail(2), 'b\nc')
  fs.rmSync(paths.log)
  assert.equal(logTail(2), '')
})
