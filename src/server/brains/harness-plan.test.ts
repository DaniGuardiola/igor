import { test } from 'node:test'
import assert from 'node:assert/strict'
import manifest from './fixtures/claude-code-manifest.json' with { type: 'json' }
import { autoTarget, compareVersions, compatible, keepSeen, offer, outdated, previousVersion, running, SOAK_MS, type AutoInput, type Installed, type Known } from './harness-plan'

const NOW = Date.parse('2026-12-24T12:00:00Z')
const HOUR = 3_600_000
const ago = (ms: number) => NOW - ms
const SDK = { version: '0.3.337', claudeCodeVersion: '2.1.337' }
const image = (v: string, more: Partial<Installed> = {}): Installed => ({ current: null, previous: null, image: v, installed: [], ...more })

const claude = (more: Partial<Known> = {}): Known => ({
  cli: 'claude',
  installed: image('2.1.337'),
  seen: { '2.1.357': { firstSeen: ago(2 * 24 * HOUR), deprecated: false } },
  tested: { '2.1.357': manifest.sdkCompat.testedWrapperVersions },
  sdk: SDK,
  ...more,
})
const auto = (k: Known, more: Partial<AutoInput> = {}): AutoInput => ({ ...k, schedule: 'daily', now: NOW, lastAuto: null, failures: {}, busy: null, ...more })

test('versions compare by number, and anything else comes first', () => {
  assert.ok(compareVersions('2.1.357', '2.1.99') > 0)
  assert.ok(compareVersions('0.180.0', '0.172.0') > 0)
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0)
  assert.ok(compareVersions('0.181.0-alpha.1', '0.1.0') < 0)
})

test('what runs: the installed version, else the image’s; previous may be the image’s', () => {
  assert.equal(running(image('2.1.337')), '2.1.337')
  assert.equal(running(image('2.1.337', { current: '2.1.357' })), '2.1.357')
  const prev = (i: Installed, more: Partial<Known> = {}) => previousVersion(claude({ installed: i, ...more }))
  assert.equal(prev(image('2.1.337', { current: '2.1.357', previous: 'image' })), '2.1.337')
  assert.equal(prev(image('2.1.337', { current: '2.1.360', previous: '2.1.357' })), '2.1.357')
  assert.equal(prev(image('2.1.337')), null)
})

test('previous: only an older one igor still works with', () => {
  const prev = (i: Installed, more: Partial<Known> = {}) => previousVersion(claude({ installed: i, ...more }))
  // went back: what it went back from is newer (it's the update), not previous
  assert.equal(prev(image('2.1.337', { previous: '2.1.357' })), null)
  assert.equal(prev(image('2.1.337', { current: '2.1.350', previous: '2.1.357' })), null)
  // older than the image's
  assert.equal(prev(image('2.1.340', { current: '2.1.357', previous: '2.1.338' })), null)
  // its manifest doesn't list igor's SDK
  assert.equal(prev(image('2.1.337', { current: '2.1.360', previous: '2.1.357' }), { tested: { '2.1.357': ['0.3.300'] } }), null)
  // Codex: no manifest to go by
  assert.equal(previousVersion({ cli: 'codex', installed: image('0.172.0', { current: '0.181.0', previous: '0.180.0' }), seen: {} }), '0.180.0')
})

test('an installed Claude Code a newer igor’s SDK doesn’t work with makes way for the image’s', () => {
  const sdk = { version: '0.3.370', claudeCodeVersion: '2.1.370' }
  // older than the SDK's own
  assert.ok(outdated(claude({ sdk, installed: image('2.1.370', { current: '2.1.360' }) })))
  // newer, but its manifest doesn't list the SDK
  assert.ok(outdated(claude({ sdk, installed: image('2.1.370', { current: '2.1.380' }), tested: { '2.1.380': ['0.3.369'] } })))
  assert.ok(!outdated(claude({ sdk, installed: image('2.1.370', { current: '2.1.380' }), tested: { '2.1.380': ['0.3.370'] } })))
  // its manifest isn't known: it stays
  assert.ok(!outdated(claude({ sdk, installed: image('2.1.370', { current: '2.1.380' }), tested: {} })))
  assert.ok(!outdated(claude({ installed: image('2.1.337') })))
  assert.ok(!outdated({ cli: 'codex', installed: image('0.172.0', { current: '0.100.0' }), seen: {} }))
})

test('newer than npm’s latest (npm took it back): not offered', () => {
  const k = claude({ seen: { '2.1.357': { firstSeen: ago(2 * 24 * HOUR), deprecated: false } } })
  assert.equal(offer({ ...k, latest: '2.1.356' }), null)
  assert.equal(offer({ ...k, latest: '2.1.357' }), '2.1.357')
  assert.equal(autoTarget(auto({ ...k, latest: '2.1.340' })), null)
})

test('Claude Code: offered only when Anthropic tested it with igor’s SDK, from the manifest', () => {
  // the real manifest of 2.1.357 lists 0.3.337
  assert.ok(manifest.sdkCompat.testedWrapperVersions.includes('0.3.337'))
  assert.equal(offer(claude()), '2.1.357')
  // an SDK it wasn't tested with
  assert.equal(offer(claude({ sdk: { version: '0.3.338', claudeCodeVersion: '2.1.338' } })), null)
  // no manifest (yet)
  assert.equal(offer(claude({ tested: {} })), null)
  assert.equal(offer(claude({ tested: { '2.1.357': null } })), null)
  // withdrawn
  assert.equal(offer(claude({ seen: { '2.1.357': { firstSeen: ago(HOUR), deprecated: true } } })), null)
})

test('Claude Code: never older than the SDK’s own, which needs no manifest', () => {
  const k = claude({
    installed: image('2.1.300'),
    seen: { '2.1.320': { firstSeen: ago(HOUR), deprecated: false }, '2.1.337': { firstSeen: ago(HOUR), deprecated: false } },
    tested: { '2.1.320': ['0.3.337'] },
  })
  assert.equal(compatible(k, '2.1.320'), false)
  assert.equal(compatible(k, '2.1.337'), true)
  assert.equal(offer(k), '2.1.337')
})

test('never a downgrade, and the newest that works wins', () => {
  const k = claude({
    installed: image('2.1.337', { current: '2.1.357' }),
    seen: { '2.1.350': { firstSeen: ago(5 * 24 * HOUR), deprecated: false }, '2.1.357': { firstSeen: ago(2 * 24 * HOUR), deprecated: false } },
    tested: { '2.1.350': ['0.3.337'], '2.1.357': ['0.3.337'] },
  })
  assert.equal(offer(k), null)
  const newer = { ...k, installed: image('2.1.337'), seen: { ...k.seen, '2.1.360': { firstSeen: ago(HOUR), deprecated: false } }, tested: { ...k.tested, '2.1.360': ['0.3.337'] } }
  assert.equal(offer(newer), '2.1.360')
})

test('Codex: npm’s latest plain version, not withdrawn, newer than what runs', () => {
  const codex = (seen: Known['seen'], installed = image('0.172.0')): Known => ({ cli: 'codex', installed, seen })
  assert.equal(offer(codex({ '0.180.0': { firstSeen: ago(HOUR), deprecated: false } })), '0.180.0')
  assert.equal(offer(codex({ '0.181.0-alpha.12': { firstSeen: ago(HOUR), deprecated: false } })), null)
  assert.equal(offer(codex({ '0.180.0': { firstSeen: ago(HOUR), deprecated: true } })), null)
  assert.equal(offer(codex({ '0.170.0': { firstSeen: ago(HOUR), deprecated: false } })), null)
})

test('a newer image’s own version counts at once: it was tested with igor', () => {
  const k = claude({ installed: image('2.1.360', { current: '2.1.357' }), seen: {}, tested: {} })
  assert.equal(offer(k), '2.1.360')
  assert.equal(autoTarget(auto(k)), '2.1.360')
})

test('by itself: only a version out for a day, so a new one every day never starves it', () => {
  const fresh = { firstSeen: ago(2 * HOUR), deprecated: false }
  const day = { firstSeen: ago(SOAK_MS + HOUR), deprecated: false }
  assert.equal(autoTarget(auto(claude({ seen: { '2.1.357': fresh } }))), null)
  const k = claude({ seen: { '2.1.356': day, '2.1.357': fresh }, tested: { '2.1.356': ['0.3.337'], '2.1.357': ['0.3.337'] } })
  assert.equal(autoTarget(auto(k)), '2.1.356')
  // asked, the newest at once
  assert.equal(offer(k), '2.1.357')
})

test('by itself: not when manual, not when busy, at most once a day or a week', () => {
  const k = claude()
  assert.equal(autoTarget(auto(k)), '2.1.357')
  assert.equal(autoTarget(auto(k, { schedule: 'manual' })), null)
  assert.equal(autoTarget(auto(k, { busy: 'an assistant is working' })), null)
  assert.equal(autoTarget(auto(k, { lastAuto: ago(5 * HOUR) })), null)
  assert.equal(autoTarget(auto(k, { lastAuto: ago(23 * HOUR) })), '2.1.357')
  assert.equal(autoTarget(auto(k, { schedule: 'weekly', lastAuto: ago(3 * 24 * HOUR) })), null)
  assert.equal(autoTarget(auto(k, { schedule: 'weekly', lastAuto: ago(7 * 24 * HOUR) })), '2.1.357')
})

test('by itself: a version that failed twice is left alone (an older one still goes)', () => {
  const day = { firstSeen: ago(3 * 24 * HOUR), deprecated: false }
  const k = claude({ seen: { '2.1.356': day, '2.1.357': day }, tested: { '2.1.356': ['0.3.337'], '2.1.357': ['0.3.337'] } })
  assert.equal(autoTarget(auto(k, { failures: { '2.1.357': 1 } })), '2.1.357')
  assert.equal(autoTarget(auto(k, { failures: { '2.1.357': 2 } })), '2.1.356')
  assert.equal(autoTarget(auto(k, { failures: { '2.1.357': 2, '2.1.356': 2 } })), null)
})

test('what is remembered: newer than what runs, from the last two months', () => {
  const seen = { '2.1.300': { firstSeen: ago(HOUR), deprecated: false }, '2.1.357': { firstSeen: ago(HOUR), deprecated: false }, '2.1.358': { firstSeen: ago(90 * 24 * HOUR), deprecated: false } }
  assert.deepEqual(Object.keys(keepSeen(seen, image('2.1.337'), NOW)), ['2.1.357'])
})
