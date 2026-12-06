import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { HOME, paths, updateSettings } from '../config'
import { binds, BoundedText, configHash, containerSecrets, containerShape, dockerContext, mountArg, run, runArgs, shq, toolEnv, volumes, workspaceDir } from './docker'

test('BoundedText keeps head and tail and marks the cut', () => {
  const b = new BoundedText(5, 5)
  b.push('abc')
  assert.equal(b.toString(), 'abc')
  b.push('defghijklmnop')
  assert.ok(b.truncated)
  const s = b.toString()
  assert.ok(s.startsWith('abcde'))
  assert.ok(s.endsWith('lmnop'))
  assert.match(s, /\[6 characters cut\]/)
})

test('BoundedText does not grow with huge input', () => {
  const b = new BoundedText(100, 100)
  for (let i = 0; i < 10_000; i++) b.push('x'.repeat(1000))
  assert.ok(b.toString().length < 300)
})

test('shq quotes for bash', () => {
  assert.equal(shq("it's"), `'it'\\''s'`)
  assert.equal(shq('a b'), `'a b'`)
})

test('runArgs: loopback-only port, limits, volumes, label, image last', () => {
  updateSettings({ owner: { name: '', timezone: 'Europe/Paris' } }) // the container runs in the owner's zone
  const a = runArgs('igor-computer:abcdef123456', 12)
  const j = a.join(' ')
  assert.match(j, /-p 127\.0\.0\.1:\d+:3000/)
  assert.ok(!/-p 0\.0\.0\.0|-p \d+:/.test(j))
  assert.match(j, /--shm-size 2g/)
  // 85% of the VM's 12 GiB, no swap on top
  assert.match(j, /--memory 10444m --memory-swap 10444m/)
  assert.match(j, /--restart unless-stopped/)
  assert.match(j, /--mount type=volume,source=igor-computer-config,target=\/config/)
  assert.match(j, /--mount type=volume,source=igor-computer-cache,target=\/cache/)
  assert.match(j, /--tmpfs \/run\/igor:rw,nosuid,nodev,size=64m,mode=1777/)
  assert.match(j, /-e SUBFOLDER=\/computer\//)
  assert.match(j, /-e TZ=Europe\/Paris/)
  assert.match(j, /-e PUID=1000/)
  // only igor's proxy gets to the screen, and its password is on no command line
  assert.match(j, /-e SELKIES_ENABLE_BASIC_AUTH=true/)
  assert.match(j, /-e SELKIES_ALLOWED_ORIGINS=http:\/\/igor\.invalid/)
  assert.match(j, /-e PASSWORD --label/)
  assert.ok(containerSecrets().PASSWORD.length >= 32)
  assert.ok(!j.includes(containerSecrets().PASSWORD))
  assert.ok(!/ -v /.test(j), 'no -v: --mount fails loudly when a source is missing')
  assert.equal(a[a.length - 1], 'igor-computer:abcdef123456')
  assert.equal(a[a.length - 2], `igor.config=${configHash(containerShape(12))}`)
})

test('runArgs: same-path binds of agents, shared and files; runtime read-only; nothing secret', () => {
  const a = runArgs('img', 12)
  const mounts = a.flatMap((x, i) => (a[i - 1] === '--mount' ? [x] : []))
  const bindsOut = mounts.filter((m) => m.startsWith('type=bind'))
  assert.deepEqual(bindsOut, [
    `type=bind,source=${paths.agents},target=${paths.agents}`,
    `type=bind,source=${paths.shared},target=${paths.shared}`,
    `type=bind,source=${paths.files},target=${paths.files}`,
    `type=bind,source=${path.join(paths.repo, 'computer/runtime')},target=/opt/igor/runtime,readonly`,
  ])
  assert.deepEqual(
    binds().map((b) => b.source),
    [paths.agents, paths.shared, paths.files, path.join(paths.repo, 'computer/runtime')],
  )
  const sources = bindsOut.map((m) => m.match(/source=([^,]+)/)![1])
  const forbidden = [paths.secrets, paths.providers, paths.connectors, paths.channels, paths.logs, paths.db, paths.settings, paths.home, HOME]
  for (const src of sources) {
    for (const f of forbidden) {
      assert.notEqual(src, f, `${f} must never be mounted`)
      // nor a parent of a secret folder (mounting the home would expose them)
      assert.ok(!(f + '/').startsWith(src + '/'), `${src} would expose ${f}`)
    }
  }
  assert.ok(!a.join(' ').includes('secrets'))
})

test('runArgs: volumes and hostname derive from the container name; settings shape the hash', () => {
  const before = configHash(containerShape(12))
  updateSettings({ computer: { container: 'igor-test-computer' } })
  try {
    const j = runArgs('img', 12).join(' ')
    assert.match(j, /--name igor-test-computer --hostname igor-test-computer/)
    assert.match(j, /source=igor-test-computer-config,target=\/config/)
    assert.match(j, /source=igor-test-computer-cache,target=\/cache/)
    assert.ok(!j.includes('source=igor-computer-'))
    assert.deepEqual(volumes('x'), { config: 'x-config', cache: 'x-cache' })
    assert.notEqual(configHash(containerShape(12)), before)
  } finally {
    updateSettings({ computer: { container: 'igor-computer' } })
  }
  // a memory setting wins over 85% of the VM
  updateSettings({ computer: { memory: '6g' } })
  try {
    assert.match(runArgs('img', 12).join(' '), /--memory 6g --memory-swap 6g/)
  } finally {
    updateSettings({ computer: { memory: '' } })
  }
  assert.equal(configHash(containerShape(12)), before)
  // a bigger VM means a bigger cap, so a new shape
  assert.notEqual(configHash(containerShape(16)), before)
})

test('mountArg quotes commas', () => {
  assert.equal(mountArg(['type=bind', 'source=/a,b', 'target=/x']), 'type=bind,"source=/a,b",target=/x')
  assert.equal(mountArg(['source=/a"b']), '"source=/a""b"')
})

test("docker context: the setting, else Colima's for the profile", () => {
  assert.equal(dockerContext(), 'colima-igor')
  updateSettings({ computer: { colimaProfile: 'other' } })
  try {
    assert.equal(dockerContext(), 'colima-other')
    updateSettings({ computer: { dockerContext: 'mine' } })
    assert.equal(dockerContext(), 'mine')
  } finally {
    updateSettings({ computer: { colimaProfile: 'igor', dockerContext: '' } })
  }
})

test("docker, colima and limactl work in igor's home, whatever the person set for their own", () => {
  const mine = { COLIMA_HOME: '/x', LIMA_HOME: '/y', DOCKER_HOST: 'tcp://z', DOCKER_CONFIG: '/w' }
  Object.assign(process.env, mine)
  try {
    const env = toolEnv()
    assert.equal(env.COLIMA_HOME, paths.vm)
    assert.equal(env.DOCKER_CONFIG, paths.docker)
    assert.equal(env.LIMA_HOME, undefined)
    assert.equal(env.DOCKER_HOST, undefined)
    assert.equal(env.HOME, process.env.HOME)
    assert.ok(env.PATH!.split(':').includes('/usr/bin'))
    // a docker context the owner named is in their own docker config
    updateSettings({ computer: { dockerContext: 'mine' } })
    assert.equal(toolEnv().DOCKER_CONFIG, undefined)
  } finally {
    for (const k of Object.keys(mine)) delete process.env[k]
    updateSettings({ computer: { dockerContext: '' } })
  }
})

test('workspaceDir keeps the slug path-safe', () => {
  assert.equal(workspaceDir('juniper'), '/config/workspace/juniper')
  assert.equal(workspaceDir('../x y'), '/config/workspace/xy')
  assert.equal(workspaceDir('..'), '/config/workspace/agent')
})

test('run: extra env and live output', async () => {
  const seen: string[] = []
  const r = await run('bash', ['-c', 'echo "$IGOR_X"; echo e >&2'], { timeoutMs: 5_000, env: { IGOR_X: 'hello' }, onData: (c, s) => seen.push(`${s}:${c.trim()}`) })
  assert.equal(r.stdout.trim(), 'hello')
  assert.deepEqual(seen.sort(), ['stderr:e', 'stdout:hello'])
})

test('run: captures output and exit code', async () => {
  const r = await run('bash', ['-c', 'echo out; echo err >&2; exit 3'], { timeoutMs: 5_000 })
  assert.equal(r.code, 3)
  assert.equal(r.stdout.trim(), 'out')
  assert.equal(r.stderr.trim(), 'err')
  assert.equal(r.timedOut, false)
})

test('run: timeout kills the whole process group quickly', async () => {
  const t0 = Date.now()
  const r = await run('bash', ['-c', 'sleep 30 & sleep 30; echo never'], { timeoutMs: 300 })
  assert.equal(r.timedOut, true)
  assert.ok(Date.now() - t0 < 4_000)
  assert.ok(!r.stdout.includes('never'))
})

test('run: abort signal stops the command', async () => {
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 200)
  const r = await run('sleep', ['30'], { timeoutMs: 10_000, signal: ac.signal })
  assert.equal(r.aborted, true)
})

test('run: output is bounded', async () => {
  const r = await run('bash', ['-c', 'head -c 2000000 /dev/zero | tr "\\0" a'], { timeoutMs: 10_000, head: 1000, tail: 1000 })
  assert.equal(r.code, 0)
  assert.ok(r.stdout.length < 3_000)
})

test('run: binary output and byte cap', async () => {
  const ok = await run('bash', ['-c', 'printf "\\x89PNG"'], { timeoutMs: 5_000, binary: true })
  assert.deepEqual([...ok.bytes!], [0x89, 0x50, 0x4e, 0x47])
  const big = await run('bash', ['-c', 'head -c 5000000 /dev/zero'], { timeoutMs: 10_000, binary: true, maxBytes: 1000 })
  assert.match(big.stderr, /too large/)
})

test('run: a missing binary is a result, not a throw', async () => {
  const r = await run('/nonexistent/bin', [], { timeoutMs: 1_000 })
  assert.equal(r.code, null)
  assert.ok(r.stderr.length > 0)
})
