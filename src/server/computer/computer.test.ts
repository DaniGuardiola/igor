import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nightlyWindow, testMemoryGiB } from './computer'
import { computerAbsent } from './docker'

test('nightlyWindow: 04:30–05:30 Paris time, with the local date', () => {
  // Dec: Paris = UTC+1
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T03:29:00Z'), 'Europe/Paris'), { inWindow: false, date: '2026-12-06' })
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T03:30:00Z'), 'Europe/Paris'), { inWindow: true, date: '2026-12-06' })
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T04:29:00Z'), 'Europe/Paris'), { inWindow: true, date: '2026-12-06' })
  assert.deepEqual(nightlyWindow(new Date('2026-12-06T04:30:00Z'), 'Europe/Paris'), { inWindow: false, date: '2026-12-06' })
  // summer: UTC+2
  assert.equal(nightlyWindow(new Date('2026-07-01T02:45:00Z'), 'Europe/Paris').inWindow, true)
})

test("docker not reaching the computer isn't the command in it failing", () => {
  for (const s of [
    'Error response from daemon: No such container: igor-computer',
    'Error response from daemon: container 0a1b is not running',
    'Cannot connect to the Docker daemon at unix:///x/docker.sock. Is the docker daemon running?',
    // before the first start Colima hasn't made the docker context
    'Failed to initialize: unable to resolve docker endpoint: context "colima-igor": context not found: open /x/meta.json: no such file or directory',
  ])
    assert.ok(computerAbsent(s), s)
  for (const s of ['', 'exec: "claude": executable file not found in $PATH', 'cat: /x: No such file or directory']) assert.ok(!computerAbsent(s), s)
})

test('the image test container gets a quarter of the VM, 2-4 GiB (it runs beside the live computer)', () => {
  assert.equal(testMemoryGiB(4), 2)
  assert.equal(testMemoryGiB(8), 2)
  assert.equal(testMemoryGiB(12), 3)
  assert.equal(testMemoryGiB(32), 4)
})
