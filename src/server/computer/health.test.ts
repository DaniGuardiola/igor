import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeSession, disksOf, parseInventory, parseSessionList, parseStatus, sessionsOf, summarize, type SessionLookup } from './health'
import type { ComputerImageStatus } from '@shared/types'

const GB = 1024 ** 3
const STATUS = JSON.stringify({
  generatedAt: '2026-12-06T12:00:00Z',
  memory: { currentBytes: 6.2 * GB, peakBytes: 9 * GB, maxBytes: 14 * GB },
  chromeRssBytes: 1.1 * GB,
  load: [0.5, 0.4, 0.3],
  uptimeSeconds: 3600,
  disks: [
    { mount: '/config', sizeBytes: 100 * GB, usedBytes: 59 * GB, freeBytes: 41 * GB },
    { mount: '/cache', sizeBytes: 0, usedBytes: 2 * GB, freeBytes: 0 },
    { mount: '/', sizeBytes: 100 * GB, usedBytes: 59 * GB, freeBytes: 41 * GB },
  ],
  sessions: [
    { session: 'claude-thr_main1-a1b2c3', pid: 120, alive: true, rssBytes: 420e6, ageSeconds: 300 },
    { session: 'term-0a0b0c0d', pid: 130, alive: true, rssBytes: 5e6, ageSeconds: 30 },
  ],
  takeover: false,
  topProcesses: [{ pid: 1, user: 'root', ageSeconds: 9, rssBytes: 1, name: 'init', command: 'init' }],
  longLived: [{ pid: 900, user: 'abc', ageSeconds: 90000, rssBytes: 300e6, name: 'python3', command: 'python3 -m http.server' }],
})

const look: SessionLookup = {
  thread: (id) => (id === 'thr_main1' ? { id, agentId: 'a1', title: 'Main', kind: 'main' } : null),
  threadByCompactPrefix: (p) => (p === 'thrtask9abcd' ? { id: 'thr-task9abcd-x', agentId: 'a2', title: 'Book flights', kind: 'task' } : null),
  agentById: (id) => (id === 'a1' ? { id, name: 'Juni' } : id === 'a2' ? { id, name: 'Otto' } : null),
  agentBySlug: (slug) => (slug === 'otto' ? { id: 'a2', name: 'Otto' } : null),
}

const image = (o: Partial<ComputerImageStatus> = {}): ComputerImageStatus => ({
  current: 'igor-computer:abc',
  desired: 'igor-computer:abc',
  previous: true,
  updateReady: false,
  waitingFor: null,
  phase: 'idle',
  progress: null,
  error: null,
  notice: null,
  heldBack: null,
  ...o,
})

test('status.json parses tolerantly', () => {
  const raw = parseStatus(STATUS)!
  assert.equal(raw.memory.maxBytes, 14 * GB)
  assert.equal(raw.longLived[0].command, 'python3 -m http.server')
  assert.equal(parseStatus('not json'), null)
  const odd = parseStatus('{"memory":{"currentBytes":"x"},"disks":[{"mount":"/","sizeBytes":0}],"sessions":"no"}')!
  assert.equal(odd.memory.currentBytes, null)
  assert.deepEqual(odd.disks, [])
  assert.deepEqual(odd.sessions, [])
})

test('the summary line: calm when fine, says what needs a look first', () => {
  const raw = parseStatus(STATUS)!
  const disks = disksOf(raw)
  // /config on the VM's own disk is the same numbers twice: shown once; on a disk of its own it stays
  assert.deepEqual(
    disks.map((d) => d.id),
    ['vm', 'cache'],
  )
  const own = disksOf({ ...raw, disks: [...raw.disks.filter((d) => d.mount !== '/config'), { mount: '/config', sizeBytes: 50 * GB, usedBytes: 5 * GB, freeBytes: 45 * GB }] })
  assert.deepEqual(
    own.map((d) => d.id),
    ['vm', 'config', 'cache'],
  )
  assert.deepEqual(summarize({ state: 'running', raw, disks, image: image() }), { summary: 'Healthy · 6.2 of 14 GB memory · 41 GB free · up to date', level: 'ok' })
  assert.match(summarize({ state: 'running', raw, disks, image: image({ updateReady: true }) }).summary, /update ready$/)
  const low = disksOf({ ...raw, disks: [{ mount: '/', sizeBytes: 100 * GB, usedBytes: 90 * GB, freeBytes: 10 * GB }] })
  assert.equal(low[0].warn, true)
  assert.deepEqual(summarize({ state: 'running', raw, disks: low, image: image() }), { summary: 'Low on disk · 6.2 of 14 GB memory · 10 GB free · up to date', level: 'warn' })
  assert.equal(summarize({ state: 'running', raw, disks, image: image({ error: 'test failed' }) }).level, 'warn')
  assert.deepEqual(summarize({ state: 'stopped', detail: "Docker isn't running.", raw: null, disks: [], image: null }), { summary: "Not running · Docker isn't running.", level: 'down' })
})

test('a computer that runs with a problem says so first', () => {
  const s = summarize({ state: 'running', detail: "Its screen can't be shown", raw: parseStatus(STATUS), disks: [], image: null })
  assert.match(s.summary, /^Its screen can't be shown · /)
  assert.equal(s.level, 'warn')
})

test("sessions name their assistant and thread; the owner's terminals are not listed", () => {
  const raw = parseStatus(STATUS)!
  const live = parseSessionList('claude-thr_main1-a1b2c3 120\nterm-0a0b0c0d 130\ncodex-otto-thrtask9abcd 140\nclaude-signin-0a1b2c 150\ngarbage\n')
  const s = sessionsOf(raw, live, look)
  assert.deepEqual(
    s.map((x) => [x.session, x.kind, x.agentName, x.threadTitle]),
    [
      ['claude-thr_main1-a1b2c3', 'claude', 'Juni', 'Main chat'],
      ['codex-otto-thrtask9abcd', 'codex', 'Otto', 'Book flights'],
      ['claude-signin-0a1b2c', 'sign-in', null, null],
    ],
  )
  assert.equal(s[0].rssBytes, 420e6)
  assert.equal(describeSession('something-else', look).kind, 'other')
})

test('inventory: what was installed on top, and what it hides', () => {
  const inv = JSON.stringify({
    generatedAt: '2026-12-06T03:00:00Z',
    apt: [{ name: 'cowsay', version: '3.03', installedOn: '2026-12-01' }],
    uv: [
      { name: 'yt-dlp', version: '2026.12.6' },
      { name: 'ruff', version: '0.9.0' },
    ],
    npm: [{ name: '@scope/tool', version: '1.2.3' }],
    pipx: [],
    localBin: [{ name: 'claude', modifiedOn: '2026-12-02', shadows: '/usr/local/bin/claude' }],
  })
  const { items, generatedAt } = parseInventory(inv)
  assert.equal(generatedAt, '2026-12-06T03:00:00Z')
  const by = Object.fromEntries(items.map((i) => [i.name, i]))
  assert.deepEqual(by.cowsay, { kind: 'apt', name: 'cowsay', version: '3.03', date: '2026-12-01', shadows: null })
  assert.equal(by['@scope/tool'].kind, 'npm')
  assert.equal(by.claude.shadows, '/usr/local/bin/claude')
})

test('caches are measured as a folder and warn past the tidy threshold', () => {
  const base = { mount: '/', sizeBytes: 100 * GB, usedBytes: 10 * GB, freeBytes: 90 * GB }
  const small = disksOf({ ...parseStatus(STATUS)!, disks: [base, { mount: '/cache', sizeBytes: 0, usedBytes: 1 * GB, freeBytes: 0 }] }).find((d) => d.id === 'cache')!
  const big = disksOf({ ...parseStatus(STATUS)!, disks: [base, { mount: '/cache', sizeBytes: 0, usedBytes: 6 * GB, freeBytes: 0 }] }).find((d) => d.id === 'cache')!
  assert.equal(small.warn, false)
  assert.equal(big.warn, true)
})
