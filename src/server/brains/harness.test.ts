// The updates of Claude Code and Codex: what is offered, installed by itself, when, and going back. The computer is this
// Mac running computer/runtime/igor-harness (with fixtures/fake-npm.sh), npm and Anthropic are stand-ins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { updateSettings } from '../config'
import { run, type RunResult } from '../computer/docker'
import { bus } from '../bus'
import { openDb } from '../db'
import type { Services } from '../services'
import manifest from './fixtures/claude-code-manifest.json' with { type: 'json' }
import { createHarness } from './harness'
import { SOAK_MS, type Cli } from './harness-plan'
import { createRegistry, type Registry } from './harness-registry'

openDb()
const SCRIPT = path.join(import.meta.dirname, '../../../computer/runtime/igor-harness')
const HOUR = 3_600_000
const SDK = { version: '0.3.337', claudeCodeVersion: '2.1.337' }

function computer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-harness-svc-'))
  const fakeBin = path.join(dir, 'fake-bin')
  const img = path.join(dir, 'image-bin')
  fs.mkdirSync(fakeBin)
  fs.mkdirSync(img)
  fs.symlinkSync(path.join(import.meta.dirname, 'fixtures/fake-npm.sh'), path.join(fakeBin, 'npm'))
  fs.writeFileSync(path.join(dir, 'versions.lock'), 'CLAUDE_CODE_VERSION=2.1.337\nCODEX_VERSION=0.172.0\n')
  const env = {
    PATH: `${fakeBin}:${process.env.PATH}`,
    IGOR_HARNESS_ROOT: path.join(dir, 'root'),
    IGOR_HARNESS_IMAGE_BIN: img,
    IGOR_VERSIONS_LOCK: path.join(dir, 'versions.lock'),
    IGOR_HARNESS_PROC: path.join(dir, 'proc'),
    FAKE_NPM_GO: path.join(dir, 'go'),
  }
  const calls: string[][] = []
  const c = {
    dir,
    calls,
    npm: '' as '' | 'fail' | 'wrong' | 'slow',
    down: false,
    go: () => fs.writeFileSync(env.FAKE_NPM_GO, ''),
    run: async (args: string[], o: { timeoutMs: number; onData?: (chunk: string, stream: 'stdout' | 'stderr') => void }): Promise<RunResult> => {
      calls.push(args)
      if (c.down) return { code: 1, stdout: '', stderr: 'Error response from daemon: No such container: igor-computer', timedOut: false, aborted: false }
      return run('bash', [SCRIPT, ...args], { timeoutMs: o.timeoutMs, onData: o.onData, env: { ...env, FAKE_NPM: c.npm } })
    },
  }
  return c
}

interface Npm {
  latest: Record<Cli, string>
  deprecated: Set<string>
  down: boolean
  asked: string[]
  registry: Registry
}

function npm(): Npm {
  const r: Npm = {
    latest: { claude: '2.1.357', codex: '0.180.0' } as Record<Cli, string>,
    deprecated: new Set<string>(),
    down: false,
    asked: [] as string[],
    registry: createRegistry(async (url: string): Promise<Response> => {
      r.asked.push(url)
      if (r.down) throw new TypeError('fetch failed')
      if (url.includes('downloads.claude.ai')) {
        const v = url.split('/').at(-2)!
        return v === manifest.version ? Response.json(manifest) : new Response('Not found', { status: 404 })
      }
      const [, pkg, tag] = url.match(/registry\.npmjs\.org\/(.+)\/([^/]+)$/)!
      const cli: Cli = pkg.includes('claude') ? 'claude' : 'codex'
      const version: string = tag === 'latest' ? r.latest[cli] : tag
      return Response.json({ name: decodeURIComponent(pkg), version, ...(r.deprecated.has(version) && { deprecated: 'use another' }) })
    }) as Registry,
  }
  return r
}

function setup() {
  const c = computer()
  const n = npm()
  const clock = { now: Date.parse('2026-12-24T12:00:00Z') }
  const services = { busy: null as string | null, ensured: 0 }
  const s = { computer: { busy: () => services.busy, ensureUp: async () => void services.ensured++ } } as unknown as Services
  const h = createHarness(s, { run: c.run, registry: n.registry, now: () => clock.now, sdk: SDK })
  const switched: Cli[] = []
  h.onSwitch('claude', () => switched.push('claude'))
  h.onSwitch('codex', () => switched.push('codex'))
  return { c, n, clock, services, h, switched, done: () => fs.rmSync(c.dir, { recursive: true, force: true }) }
}

// one file, one database: every test starts with nothing remembered
const fresh = async () => {
  const { kvDelete } = await import('../db')
  for (const k of ['harness.installed', 'harness.seen', 'harness.failed', 'harness.auto']) kvDelete(k)
  updateSettings({ updates: { agents: 'daily' } })
}

test('a look: what runs, and the newest version that works with igor (Claude Code by its manifest)', async () => {
  await fresh()
  const t = setup()
  try {
    assert.equal(t.h.software('claude').version, null)
    await t.h.check()
    const claude = t.h.software('claude')
    assert.deepEqual(
      { ...claude, checkedAt: !!claude.checkedAt },
      {
        name: 'Claude Code',
        version: '2.1.337',
        update: '2.1.357',
        phase: 'idle',
        progress: null,
        error: null,
        previous: null,
        checkedAt: true,
      },
    )
    assert.equal(t.h.software('codex').update, '0.180.0')
    assert.ok(t.n.asked.includes('https://downloads.claude.ai/claude-code-releases/2.1.357/manifest.json'))
    assert.ok(t.n.asked.includes('https://registry.npmjs.org/@anthropic-ai%2fclaude-code/latest'))
    // a manifest that doesn't list igor's SDK: not offered
    t.n.latest.claude = '2.1.358'
    await t.h.check()
    assert.equal(t.h.software('claude').update, '2.1.357')
  } finally {
    t.done()
  }
})

test('npm can’t be asked: what was offered stays', async () => {
  await fresh()
  const t = setup()
  try {
    await t.h.check()
    t.n.down = true
    await t.h.check()
    assert.equal(t.h.software('claude').update, '2.1.357')
    assert.equal(t.h.software('codex').update, '0.180.0')
    assert.equal(t.h.software('codex').phase, 'idle')
  } finally {
    t.done()
  }
})

test('Update: installs, switches, says so; the one before is there to go back to', async () => {
  await fresh()
  const t = setup()
  const events: string[] = []
  const off = bus.on((e) => events.push(e.type))
  try {
    await t.h.check()
    t.c.npm = 'slow'
    await t.h.update('claude')
    assert.equal(t.services.ensured, 1)
    assert.equal(t.h.software('claude').phase, 'installing')
    for (let i = 0; i < 100 && t.h.software('claude').progress !== 'Downloading'; i++) await new Promise((r) => setTimeout(r, 20))
    assert.equal(t.h.software('claude').progress, 'Downloading')
    await assert.rejects(t.h.update('codex'), /An update is running/)
    t.c.go()
    await t.h.settled()
    assert.deepEqual(
      { ...t.h.software('claude'), checkedAt: null },
      { name: 'Claude Code', version: '2.1.357', update: null, phase: 'idle', progress: null, error: null, previous: '2.1.337', checkedAt: null },
    )
    assert.deepEqual(t.switched, ['claude'])
    assert.ok(events.includes('brains.changed'))
    assert.deepEqual(
      t.c.calls.map((a) => a[0]).filter((a) => a !== 'status'),
      ['install', 'use', 'prune'],
    )
    // and back
    await t.h.rollback('claude')
    assert.deepEqual([t.h.software('claude').version, t.h.software('claude').previous, t.h.software('claude').update], ['2.1.337', '2.1.357', '2.1.357'])
    assert.deepEqual(t.switched, ['claude', 'claude'])
  } finally {
    off()
    t.done()
  }
})

test('an update that doesn’t run: never switched, said in plain words, and counted', async () => {
  await fresh()
  const t = setup()
  try {
    await t.h.check()
    t.c.npm = 'wrong'
    await t.h.update('codex')
    await t.h.settled()
    const codex = t.h.software('codex')
    assert.deepEqual([codex.phase, codex.error, codex.version, codex.update], ['failed', 'The new version didn’t start.', '0.172.0', '0.180.0'])
    assert.deepEqual(t.switched, [])
    t.c.npm = 'fail'
    await t.h.update('codex')
    await t.h.settled()
    assert.equal(t.h.software('codex').error, 'The download didn’t work.')
    // two failures: igor doesn't try it by itself again; asked, it still does
    t.c.npm = ''
    t.clock.now += 3 * SOAK_MS
    t.n.latest.claude = '2.1.337'
    await t.h.tick()
    assert.equal(t.h.software('codex').version, '0.172.0')
    await t.h.update('codex')
    await t.h.settled()
    assert.equal(t.h.software('codex').version, '0.180.0')
  } finally {
    t.done()
  }
})

test('by itself: a version out for a day, when nobody is busy, once a day; never when manual', async () => {
  await fresh()
  const t = setup()
  try {
    await t.h.tick()
    // just seen
    assert.equal(t.h.software('claude').version, '2.1.337')
    t.clock.now += SOAK_MS + HOUR
    t.services.busy = 'an assistant is working'
    await t.h.tick()
    assert.equal(t.h.software('claude').version, '2.1.337')
    updateSettings({ updates: { agents: 'manual' } })
    t.services.busy = null
    await t.h.tick()
    assert.equal(t.h.software('claude').version, '2.1.337')
    updateSettings({ updates: { agents: 'daily' } })
    await t.h.tick()
    await t.h.settled()
    assert.equal(t.h.software('claude').version, '2.1.357')
    // Codex waits for the next round
    for (let i = 0; i < 3 && t.h.software('codex').version !== '0.180.0'; i++) {
      await t.h.tick()
      await t.h.settled()
    }
    assert.equal(t.h.software('codex').version, '0.180.0')
    // a newer one a day later, but it was only a few hours since the last
    t.n.latest.codex = '0.181.0'
    t.clock.now += 2 * HOUR
    await t.h.tick()
    t.clock.now += SOAK_MS - HOUR
    await t.h.tick()
    await t.h.settled()
    assert.equal(t.h.software('codex').version, '0.180.0')
    t.clock.now += 2 * HOUR
    await t.h.tick()
    await t.h.settled()
    assert.equal(t.h.software('codex').version, '0.181.0')
  } finally {
    t.done()
  }
})

test('by itself: withdrawn meanwhile, or the computer isn’t up: nothing, and no failure', async () => {
  await fresh()
  const t = setup()
  try {
    await t.h.tick()
    t.clock.now += SOAK_MS + HOUR
    t.n.deprecated.add('0.180.0')
    t.c.down = true
    await t.h.tick()
    await t.h.settled()
    assert.equal(t.h.software('claude').phase, 'idle')
    assert.equal(t.h.software('codex').update, null)
    t.c.down = false
    await t.h.tick()
    await t.h.settled()
    assert.equal(t.h.software('claude').version, '2.1.357')
  } finally {
    t.done()
  }
})

test('what the owner went back from isn’t installed by itself again', async () => {
  await fresh()
  const t = setup()
  try {
    await t.h.check()
    await t.h.update('claude')
    await t.h.settled()
    await t.h.rollback('claude')
    t.clock.now += 3 * SOAK_MS
    await t.h.tick()
    await t.h.settled()
    assert.equal(t.h.software('claude').version, '2.1.337')
    assert.equal(t.h.software('claude').update, '2.1.357')
    await assert.rejects(setup().h.rollback('codex'), /no previous version/)
  } finally {
    t.done()
  }
})

test('the schedule is a setting', async () => {
  await fresh()
  const t = setup()
  try {
    assert.equal(t.h.schedule(), 'daily')
    t.h.setSchedule('weekly')
    assert.equal(t.h.schedule(), 'weekly')
  } finally {
    t.done()
  }
})
