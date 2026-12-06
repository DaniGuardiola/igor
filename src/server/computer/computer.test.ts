import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settings, updateSettings } from '../config'
import { liveViewUrl, nightlyWindow, testMemoryGiB } from './computer'

// deployment settings (empty by default): the public host and the live view's own host
updateSettings({
  publicUrl: 'https://igor.example.org',
  computer: { ...settings().computer, viewHost: 'igor-computer.example.org', viewOrigin: 'https://igor-computer.example.org' },
})

test('nightlyWindow: 04:30–05:30 Paris time, with the local date', () => {
  // Dec: Paris = UTC+1
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T03:29:00Z'), 'Europe/Paris'), { inWindow: false, date: '2026-12-06' })
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T03:30:00Z'), 'Europe/Paris'), { inWindow: true, date: '2026-12-06' })
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T04:29:00Z'), 'Europe/Paris'), { inWindow: true, date: '2026-12-06' })
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T04:30:00Z'), 'Europe/Paris'), { inWindow: false, date: '2026-12-06' })
  // summer: UTC+2
  assert.equal(nightlyWindow(new Date('2026-07-01T02:45:00Z'), 'Europe/Paris').inWindow, true)
})

test('the live view is embedded from its own origin, never igor\'s', () => {
  assert.equal(liveViewUrl(), `${settings().computer.viewOrigin}/computer/`)
  assert.match(liveViewUrl(), /^https:\/\/[^/]+\/computer\/$/)
  assert.notEqual(new URL(liveViewUrl()).origin, new URL(settings().publicUrl).origin)
})

test('the image test container gets a quarter of the VM, 2-4 GiB (it runs beside the live computer)', () => {
  assert.equal(testMemoryGiB(4), 2)
  assert.equal(testMemoryGiB(8), 2)
  assert.equal(testMemoryGiB(12), 3)
  assert.equal(testMemoryGiB(32), 4)
})
