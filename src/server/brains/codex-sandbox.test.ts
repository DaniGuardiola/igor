// The "docker" sandbox provider and the loopback tool bridge for Codex in the computer, offline: the
// provider's commands run on this Mac through fixtures/local-computer.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { toolDefinition } from '@tanstack/ai'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { BRIDGE_BIND, BRIDGE_HOST, codexCommand, dockerSandbox, harnessArgv, hideBearer, loopbackBridgeProvisioner, sessionName } from './codex-sandbox'
import { localComputer } from './fixtures/local-computer'

const echo = toolDefinition({ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } }).server(async () => 'hi')

/** Can a TCP connection to host:port be opened? */
function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port })
    const done = (ok: boolean) => {
      sock.destroy()
      resolve(ok)
    }
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
    sock.setTimeout(2_000, () => done(false))
  })
}

test('the bridge provisioner always binds 127.0.0.1 and advertises the Colima host, whatever it is asked', async () => {
  const seen: { bindAddress?: string; hostForSandbox: string }[] = []
  const p = loopbackBridgeProvisioner(async (_tools, o) => {
    seen.push({ bindAddress: o.bindAddress, hostForSandbox: o.hostForSandbox })
    return { name: 'tanstack', url: '', token: '', close: async () => {} }
  })
  // even if something upstream asked for an open bind, ours wins
  await p.provision([echo], { provider: 'docker', threadId: 't', bindAddress: '0.0.0.0', hostForSandbox: 'host.docker.internal' } as never)
  assert.deepEqual(seen, [{ bindAddress: '127.0.0.1', hostForSandbox: BRIDGE_HOST }])
  assert.equal(BRIDGE_BIND, '127.0.0.1')
})

test('the real bridge listens on loopback only: reachable at 127.0.0.1, not at the LAN address', async () => {
  const bridge = await loopbackBridgeProvisioner().provision([echo], { provider: 'docker', threadId: 't' } as never)
  try {
    const url = new URL(bridge.url)
    assert.equal(url.hostname, BRIDGE_HOST)
    assert.match(bridge.token, /^[0-9a-f]{48}$/)
    const port = Number(url.port)
    assert.equal(await connects('127.0.0.1', port), true)
    // without the bearer: refused
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: '{}' })
    assert.equal(res.status, 401)
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => i!.address)
    for (const addr of lan) assert.equal(await connects(addr, port), false, `bridge must not answer on ${addr}`)
  } finally {
    await bridge.close()
  }
})

test('hideBearer moves the bridge token out of the command line into an env var', () => {
  const cmd = `'/usr/local/bin/codex' exec --config 'mcp_servers.tanstack.url="http://host.lima.internal:5000/mcp"' --config 'mcp_servers.tanstack.http_headers={ "Authorization" = "Bearer abc123def456" }' --config 'x=1'`
  const r = hideBearer(cmd)
  assert.equal(r.secretEnv.IGOR_BRIDGE_TOKEN, 'abc123def456')
  assert.ok(!r.command.includes('abc123def456'))
  assert.match(r.command, /--config 'mcp_servers\.tanstack\.bearer_token_env_var="IGOR_BRIDGE_TOKEN"'/)
  assert.match(r.command, /--config 'x=1'$/)
  assert.deepEqual(hideBearer('echo hi'), { command: 'echo hi', secretEnv: {} })
})

test('Codex is the version igor chose (the image’s when there is no igor-harness yet), or a path of its own', () => {
  const cmd = codexCommand()
  assert.equal(cmd, '"$(/opt/igor/runtime/igor-harness bin codex 2>/dev/null || echo /usr/local/bin/codex)"')
  assert.equal(codexCommand("/tmp/fake codex's"), `'/tmp/fake codex'\\''s'`)
  // what that shell says, with the runtime here and a version installed
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-codex-cmd-'))
  try {
    const root = path.join(dir, 'root')
    fs.mkdirSync(path.join(root, 'codex/0.180.0/bin'), { recursive: true })
    fs.writeFileSync(path.join(root, 'codex/0.180.0/bin/codex'), '#!/bin/sh\necho "installed $*"\n', { mode: 0o755 })
    fs.symlinkSync('0.180.0', path.join(root, 'codex/current'))
    const here = cmd.replace('/opt/igor/runtime', path.join(import.meta.dirname, '../../../computer/runtime'))
    const r = spawnSync('bash', ['-c', `${here} exec --experimental-json`], { env: { ...process.env, IGOR_HARNESS_ROOT: root }, encoding: 'utf8' })
    assert.equal(r.stdout.trim(), 'installed exec --experimental-json')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('harness argv: igor-run with the session, creating and entering the cwd first', () => {
  assert.deepEqual(harnessArgv('codex-a-1', "/config/workspace/o'k", 'codex exec'), [
    '/opt/igor/runtime/igor-run',
    'codex-a-1',
    'bash',
    '-c',
    `mkdir -p -- '/config/workspace/o'\\''k' && cd -- '/config/workspace/o'\\''k' && codex exec`,
  ])
  assert.equal(sessionName('codex', 'juni per', 'abc-123'), 'codex-juniper-abc-123')
  assert.match(sessionName('codex', 'x'.repeat(300)), /^codex-x+$/)
  assert.ok(sessionName('codex', 'x'.repeat(300)).length <= 100)
})

async function handle(dir: string, deps = localComputer().deps): Promise<SandboxHandle> {
  const provider = dockerSandbox({ session: 'codex-test', cwd: dir, env: { FOO: 'bar' }, deps })
  assert.equal(provider.name, 'docker', 'the adapter keys host routing on this name')
  return provider.create({})
}

test('provider: exec runs in the cwd with the session env; files round-trip; the git baseline costs no exec', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-docker-sb-'))
  const lc = localComputer()
  const h = await handle(path.join(dir, 'ws'), lc.deps)
  const r = await h.process.exec('pwd; echo "$FOO $EXTRA"', { env: { EXTRA: 'x' } })
  assert.equal(r.exitCode, 0, r.stderr)
  assert.equal(fs.realpathSync(r.stdout.split('\n')[0]), fs.realpathSync(path.join(dir, 'ws')))
  assert.equal(r.stdout.split('\n')[1], 'bar x')
  assert.match(lc.spawned[0].argv[1], /^codex-test-x/, 'helper commands get their own igor-run session')

  const f = path.join(dir, 'ws', 'sub', 'a.txt')
  await h.fs.write(f, 'héllo\n')
  assert.equal(await h.fs.read(f), 'héllo\n')
  assert.deepEqual([...(await h.fs.readBytes(f))], [...Buffer.from('héllo\n')])
  assert.equal(await h.fs.exists(f), true)
  assert.deepEqual(await h.fs.list(path.join(dir, 'ws')), [{ name: 'sub', path: path.join(dir, 'ws', 'sub'), type: 'dir' }])
  await h.fs.rename(f, f + '.2')
  assert.equal(await h.fs.exists(f), false)
  await h.fs.remove(path.join(dir, 'ws', 'sub'))
  assert.equal(await h.fs.exists(f + '.2'), false)

  const before = lc.spawned.length
  const g = await h.process.exec('git rev-parse HEAD', { cwd: '/workspace' })
  assert.notEqual(g.exitCode, 0)
  assert.equal(lc.spawned.length, before, 'no exec for the unused git baseline')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('provider: a spawned harness streams, takes stdin, and an abort kills it in the computer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-docker-sb-'))
  const lc = localComputer()
  const h = await handle(dir, lc.deps)
  const p = await h.process.spawn('read line; echo "got $line"; sleep 30')
  await p.stdin.write('hello\n')
  let out = ''
  for await (const c of p.stdout) {
    out += c
    if (out.includes('got hello')) break
  }
  assert.match(out, /got hello/)
  const ac = new AbortController()
  const q = await h.process.spawn('sleep 30', { signal: ac.signal })
  const t0 = Date.now()
  ac.abort()
  const code = await q.wait()
  assert.notEqual(code, 0)
  assert.ok(Date.now() - t0 < 5_000)
  assert.deepEqual(lc.killed, ['codex-test'], 'igor-run --kill <session>')
  await p.kill()
  await p.wait()
  fs.rmSync(dir, { recursive: true, force: true })
})
