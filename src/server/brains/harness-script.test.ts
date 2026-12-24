// computer/runtime/igor-harness, run here: a folder of its own for the versions, a stand-in for npm (fixtures/fake-npm.sh),
// for the image's binaries and for /proc.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const RUNTIME = path.join(import.meta.dirname, '../../../computer/runtime')
const SCRIPT = path.join(RUNTIME, 'igor-harness')

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-harness-'))
  const fakeBin = path.join(dir, 'fake-bin')
  const img = path.join(dir, 'image-bin')
  for (const d of [fakeBin, img, path.join(dir, 'proc')]) fs.mkdirSync(d)
  fs.symlinkSync(path.join(import.meta.dirname, 'fixtures/fake-npm.sh'), path.join(fakeBin, 'npm'))
  for (const [cli, v] of [
    ['claude', '2.1.337 (Claude Code)'],
    ['codex', 'codex-cli 0.172.0'],
  ]) {
    fs.writeFileSync(path.join(img, cli), `#!/bin/sh\necho "${v}"\n`, { mode: 0o755 })
  }
  fs.writeFileSync(path.join(dir, 'versions.lock'), 'NODE_VERSION=24.23.0\nCLAUDE_CODE_VERSION=2.1.337\nCODEX_VERSION=0.172.0\n')
  const root = path.join(dir, 'root')
  const env = {
    PATH: `${fakeBin}:${process.env.PATH}`,
    HOME: dir,
    IGOR_HARNESS_ROOT: root,
    IGOR_HARNESS_IMAGE_BIN: img,
    IGOR_VERSIONS_LOCK: path.join(dir, 'versions.lock'),
    IGOR_HARNESS_PROC: path.join(dir, 'proc'),
    FAKE_NPM_LOG: path.join(dir, 'npm.log'),
  }
  const runAsync = (args: string[], more: Record<string, string> = {}) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const p = spawn('bash', [SCRIPT, ...args], { env: { ...env, ...more } })
      let stdout = ''
      let stderr = ''
      p.stdout.on('data', (b) => (stdout += b))
      p.stderr.on('data', (b) => (stderr += b))
      p.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }))
    })
  const run = (args: string[], more: Record<string, string> = {}) => {
    const r = spawnSync('bash', [SCRIPT, ...args], { env: { ...env, ...more }, encoding: 'utf8', timeout: 60_000 })
    return { code: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() }
  }
  const status = () => JSON.parse(run(['status']).stdout)
  const npmCalls = () => (fs.existsSync(env.FAKE_NPM_LOG) ? fs.readFileSync(env.FAKE_NPM_LOG, 'utf8').trim().split('\n') : [])
  return { dir, root, img, run, runAsync, status, npmCalls, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('without an installed version: the image’s, as the lock file says', () => {
  const h = setup()
  try {
    assert.deepEqual(h.status(), {
      claude: { current: null, previous: null, image: '2.1.337', installed: [] },
      codex: { current: null, previous: null, image: '0.172.0', installed: [] },
    })
    assert.equal(h.run(['bin', 'claude']).stdout, path.join(h.img, 'claude'))
    assert.equal(h.run(['exec', 'codex', '--version']).stdout, 'codex-cli 0.172.0')
    // no lock file: the image's binary says it
    fs.rmSync(path.join(h.dir, 'versions.lock'))
    assert.equal(h.status().claude.image, '2.1.337')
    assert.equal(h.run(['bin', 'gemini']).code, 2)
  } finally {
    h.done()
  }
})

test('install: npm into a folder of its own, Claude Code’s own binary, steps on stdout', () => {
  const h = setup()
  try {
    const r = h.run(['install', 'claude', '2.1.357'])
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(r.stdout.split('\n'), ['Downloading', 'Testing', 'Installed'])
    const call = h.npmCalls()[0]
    for (const flag of ['install', '--registry=https://registry.npmjs.org/', '--include=optional', '--save-exact', '--no-audit', '--no-fund', '--ignore-scripts', '@anthropic-ai/claude-code@2.1.357'])
      assert.ok(call.includes(flag), call)
    assert.match(call, /--prefix \S+\/claude\/\.staging-2\.1\.357-/)
    const bin = path.join(h.root, 'claude/2.1.357/bin/claude')
    assert.equal(fs.readlinkSync(bin), '../node_modules/@anthropic-ai/claude-code-linux-arm64/claude')
    assert.deepEqual(fs.readdirSync(path.join(h.root, 'claude')), ['2.1.357'])
    // not in use until it's switched to
    assert.equal(h.status().claude.current, null)
    assert.deepEqual(h.status().claude.installed, ['2.1.357'])
    // again: it's there, npm isn't asked
    assert.equal(h.run(['install', 'claude', '2.1.357']).stdout, 'Installed')
    assert.equal(h.npmCalls().length, 1)
  } finally {
    h.done()
  }
})

test('install: Codex runs through its launcher, and its features load', () => {
  const h = setup()
  try {
    const r = h.run(['install', 'codex', '0.180.0'])
    assert.equal(r.code, 0, r.stderr)
    assert.ok(h.npmCalls()[0].includes('@openai/codex@0.180.0'))
    assert.equal(spawnSync(path.join(h.root, 'codex/0.180.0/bin/codex'), ['--version'], { encoding: 'utf8' }).stdout.trim(), 'codex-cli 0.180.0')
  } finally {
    h.done()
  }
})

test('install: what doesn’t download or doesn’t run never counts, and leaves nothing', () => {
  const h = setup()
  try {
    const down = h.run(['install', 'claude', '2.1.358'], { FAKE_NPM: 'fail' })
    assert.equal(down.code, 3)
    assert.match(down.stderr.split('\n').pop()!, /^igor-harness: npm couldn't install @anthropic-ai\/claude-code@2\.1\.358$/)
    const wrong = h.run(['install', 'claude', '2.1.359'], { FAKE_NPM: 'wrong' })
    assert.equal(wrong.code, 4)
    assert.match(wrong.stderr, /doesn't run/)
    assert.deepEqual(fs.readdirSync(path.join(h.root, 'claude')), [])
    assert.deepEqual(h.status().claude.installed, [])
    assert.equal(h.run(['install', 'claude', 'latest']).code, 2)
  } finally {
    h.done()
  }
})

test('install: one igor stopped waiting for finishes after another: one folder, nothing inside it', async () => {
  const h = setup()
  try {
    const go = path.join(h.dir, 'go')
    const first = h.runAsync(['install', 'codex', '0.180.0'], { FAKE_NPM: 'slow', FAKE_NPM_GO: go })
    while (!h.npmCalls().length) await new Promise((r) => setTimeout(r, 20))
    assert.equal(h.run(['install', 'codex', '0.180.0']).code, 0)
    fs.writeFileSync(go, '')
    const r = await first
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout.split('\n').pop(), 'Installed')
    assert.deepEqual(fs.readdirSync(path.join(h.root, 'codex')), ['0.180.0'])
    assert.deepEqual(
      fs.readdirSync(path.join(h.root, 'codex/0.180.0')).filter((f) => f.startsWith('.')),
      [],
    )
  } finally {
    h.done()
  }
})

test('use: switches at once, remembers the one before, and goes back', () => {
  const h = setup()
  try {
    h.run(['install', 'claude', '2.1.357'])
    h.run(['install', 'claude', '2.1.360'])
    assert.equal(h.run(['use', 'claude', '2.1.357']).code, 0)
    assert.equal(fs.readlinkSync(path.join(h.root, 'claude/current')), '2.1.357')
    assert.deepEqual(h.status().claude, { current: '2.1.357', previous: 'image', image: '2.1.337', installed: ['2.1.357', '2.1.360'] })
    // the version's own folder, never through `current`
    assert.equal(h.run(['bin', 'claude']).stdout, path.join(h.root, 'claude/2.1.357/bin/claude'))
    assert.equal(h.run(['exec', 'claude', '--version']).stdout, '2.1.357 (Claude Code)')
    h.run(['use', 'claude', '2.1.360'])
    assert.equal(h.status().claude.previous, '2.1.357')
    // back
    h.run(['use', 'claude', '2.1.357'])
    assert.deepEqual([h.status().claude.current, h.status().claude.previous], ['2.1.357', '2.1.360'])
    h.run(['use', 'claude', 'image'])
    assert.deepEqual([h.status().claude.current, h.status().claude.previous], [null, '2.1.357'])
    assert.equal(h.run(['bin', 'claude']).stdout, path.join(h.img, 'claude'))
    // only what is installed
    const r = h.run(['use', 'claude', '2.1.999'])
    assert.equal(r.code, 1)
    assert.equal(h.status().claude.current, null)
  } finally {
    h.done()
  }
})

test('a newer image overtakes an installed version: the image’s runs, and nothing older is switched to', () => {
  const h = setup()
  try {
    h.run(['install', 'claude', '2.1.357'])
    h.run(['use', 'claude', '2.1.357'])
    fs.writeFileSync(path.join(h.dir, 'versions.lock'), 'CLAUDE_CODE_VERSION=2.1.370\nCODEX_VERSION=0.172.0\n')
    assert.equal(h.run(['bin', 'claude']).stdout, path.join(h.img, 'claude'))
    assert.deepEqual(h.status().claude, { current: null, previous: 'image', image: '2.1.370', installed: ['2.1.357'] })
    const r = h.run(['use', 'claude', '2.1.357'])
    assert.equal(r.code, 1)
    assert.match(r.stderr, /older than the image's/)
    h.run(['prune', 'claude'])
    assert.deepEqual(fs.readdirSync(path.join(h.root, 'claude')).sort(), ['previous'])
  } finally {
    h.done()
  }
})

test('a version whose folder broke: the image’s runs', () => {
  const h = setup()
  try {
    h.run(['install', 'claude', '2.1.357'])
    h.run(['use', 'claude', '2.1.357'])
    fs.rmSync(path.join(h.root, 'claude/2.1.357/bin'), { recursive: true })
    assert.equal(h.run(['bin', 'claude']).stdout, path.join(h.img, 'claude'))
    assert.equal(h.status().claude.current, null)
  } finally {
    h.done()
  }
})

test('prune: keeps current, previous and what still runs', () => {
  const h = setup()
  try {
    for (const v of ['2.1.350', '2.1.355', '2.1.357', '2.1.360']) h.run(['install', 'claude', v])
    h.run(['use', 'claude', '2.1.357'])
    h.run(['use', 'claude', '2.1.360'])
    // a session still runs 2.1.350
    fs.mkdirSync(path.join(h.dir, 'proc/4242'))
    fs.writeFileSync(path.join(h.dir, 'proc/4242/cmdline'), `${path.join(h.root, 'claude/2.1.350/bin/claude')}\0--output-format\0stream-json\0`)
    const r = h.run(['prune', 'claude'])
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout, 'Removed 2.1.355')
    assert.deepEqual(h.status().claude.installed, ['2.1.350', '2.1.357', '2.1.360'])
    fs.rmSync(path.join(h.dir, 'proc/4242'), { recursive: true })
    h.run(['prune', 'claude'])
    assert.deepEqual(h.status().claude.installed, ['2.1.357', '2.1.360'])
  } finally {
    h.done()
  }
})

test('igor-run and the sign-in start the version igor chose', () => {
  for (const f of ['igor-run', 'igor-claude-login']) {
    const text = fs.readFileSync(path.join(RUNTIME, f), 'utf8')
    assert.match(text, /igor-harness" (bin|exec)/, f)
    assert.doesNotMatch(text, /\/usr\/local\/bin\/claude/, f)
  }
})

test('claude auth: through igor-harness, or the image’s while the computer has the runtime from before it', async () => {
  const { CLAUDE_COMMAND } = await import('./claude-spawn')
  const h = setup()
  try {
    const runtime = path.join(h.dir, 'runtime')
    fs.mkdirSync(runtime)
    const [sh, c, script, name] = CLAUDE_COMMAND
    const local = script.replace('/opt/igor/runtime', runtime).replace('/usr/local/bin/claude', path.join(h.img, 'claude'))
    const auth = () => spawnSync(sh, [c, local, name, 'auth', 'status'], { encoding: 'utf8' }).stdout.trim()
    assert.equal(auth(), '2.1.337 (Claude Code)')
    fs.writeFileSync(path.join(runtime, 'igor-harness'), '#!/bin/sh\necho "harness $*"\n', { mode: 0o755 })
    assert.equal(auth(), 'harness exec claude auth status')
  } finally {
    h.done()
  }
})
