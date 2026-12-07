import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { HOME, paths, updateSettings } from '../config'
import {
  colimaApplyArgs,
  colimaCreateArgs,
  containerMemory,
  contextForProfile,
  desiredVmConfig,
  folderHash,
  foldersMissing,
  installRuntime,
  parseColimaYaml,
  pruneRuntimes,
  readProfileConfig,
  RUNTIME_DIR,
  socketPathProblem,
  type VmMount,
  vmDifferences,
  vmFailure,
  vmMemoryGiB,
  vmMounts,
  vmSize,
} from './vm'

const GiB = 1024 ** 3

test('vmSize: half the memory up to 16 GiB, half the CPUs up to 8, 100 GiB disk', () => {
  assert.deepEqual(vmSize({ memoryBytes: 48 * GiB, cpus: 16 }), { cpus: 8, memoryGiB: 16, diskGiB: 100 })
  assert.deepEqual(vmSize({ memoryBytes: 128 * GiB, cpus: 24 }), { cpus: 8, memoryGiB: 16, diskGiB: 100 })
  assert.deepEqual(vmSize({ memoryBytes: 16 * GiB, cpus: 8 }), { cpus: 4, memoryGiB: 8, diskGiB: 100 })
  assert.deepEqual(vmSize({ memoryBytes: 8 * GiB, cpus: 4 }), { cpus: 2, memoryGiB: 4, diskGiB: 100 })
  assert.deepEqual(vmSize({ memoryBytes: 18 * GiB, cpus: 10 }), { cpus: 5, memoryGiB: 9, diskGiB: 100 })
  // tiny hosts still get a usable floor
  assert.deepEqual(vmSize({ memoryBytes: 2 * GiB, cpus: 1 }), { cpus: 1, memoryGiB: 2, diskGiB: 100 })
})

test('vmSize: settings overrides win, 0 means automatic', () => {
  const host = { memoryBytes: 48 * GiB, cpus: 16 }
  assert.deepEqual(vmSize(host, { cpus: 12, memoryGiB: 0, diskGiB: 0 }), { cpus: 12, memoryGiB: 16, diskGiB: 100 })
  assert.deepEqual(vmSize(host, { cpus: 0, memoryGiB: 24, diskGiB: 200 }), { cpus: 8, memoryGiB: 24, diskGiB: 200 })
  updateSettings({ computer: { vm: { memoryGiB: 10 } } })
  try {
    const want = desiredVmConfig(host)
    assert.equal(want.memoryGiB, 10)
    assert.equal(want.cpus, 8)
  } finally {
    updateSettings({ computer: { vm: { memoryGiB: 0 } } })
  }
})

test('vmMounts: only agents, shared, files and their history (rw) and computer/runtime (ro); never secrets or home', () => {
  const m = vmMounts()
  assert.deepEqual(m, [
    { location: paths.agents, writable: true },
    { location: paths.shared, writable: true },
    { location: paths.files, writable: true },
    { location: paths.history, writable: true },
    { location: RUNTIME_DIR, writable: false },
  ])
  const forbidden = [paths.secrets, paths.providers, paths.connectors, paths.channels, paths.logs, paths.db, paths.settings]
  for (const { location } of m) {
    assert.notEqual(location, HOME)
    assert.notEqual(location, paths.home)
    for (const f of forbidden) assert.ok(!(f + '/').startsWith(location + '/'), `${location} would share ${f}`)
  }
})

test('colimaCreateArgs: vz + virtiofs, the size, narrowed mounts', () => {
  const want = desiredVmConfig({ memoryBytes: 48 * GiB, cpus: 16 })
  const a = colimaCreateArgs('igor-scratch', want)
  assert.deepEqual(a.slice(0, 2), ['start', 'igor-scratch'])
  const j = a.join(' ')
  assert.match(j, /--vm-type vz/)
  assert.match(j, /--mount-type virtiofs/)
  assert.match(j, /--cpus 8 --memory 16 --disk 100/)
  assert.match(j, /--runtime docker/)
  // nothing of the person's own docker or ssh changes
  assert.match(j, /--activate=false --ssh-config=false/)
  const mounts = a.flatMap((x, i) => (a[i - 1] === '--mount' ? [x] : []))
  assert.deepEqual(mounts, [`${paths.agents}:w`, `${paths.shared}:w`, `${paths.files}:w`, `${paths.history}:w`, RUNTIME_DIR])
})

test('colimaApplyArgs never shrinks the disk and leaves the VM type alone', () => {
  const want = desiredVmConfig({ memoryBytes: 48 * GiB, cpus: 16 })
  const have = { cpus: 6, memoryGiB: 12, diskGiB: 120, vmType: 'vz', mountType: 'virtiofs', mounts: [] }
  const a = colimaApplyArgs('igor', want, have).join(' ')
  assert.match(a, /^start igor --activate=false --ssh-config=false --cpus 8 --memory 16 --disk 120 /)
  assert.ok(!a.includes('--vm-type'))
  assert.match(colimaApplyArgs('igor', want, { ...have, diskGiB: 60 }).join(' '), /--disk 100/)
})

const LIVE_STYLE = `cpu: 6
disk: 120
memory: 12
arch: aarch64
runtime: docker
kubernetes:
  enabled: false
network:
  address: false
vmType: vz
mountType: virtiofs
mountInotify: false
mounts: []
env: {}
`

test('parseColimaYaml reads the size and mounts of a profile', () => {
  assert.deepEqual(parseColimaYaml(LIVE_STYLE), { cpus: 6, memoryGiB: 12, diskGiB: 120, vmType: 'vz', mountType: 'virtiofs', mounts: [] })
  const withMounts = `cpu: 8
memory: 16
disk: 100
vmType: vz
mountType: virtiofs
mounts:
  - location: ~/.igor/agents
    writable: true
  - location: "/opt/repo/computer/runtime"
    writable: false
  - mountPoint: /x
    location: /y
    writable: true
mountInotify: false
`
  const p = parseColimaYaml(withMounts)
  assert.deepEqual(p.mounts, [
    { location: path.join(HOME, '.igor/agents'), writable: true },
    { location: '/opt/repo/computer/runtime', writable: false },
    { location: '/y', writable: true },
  ])
  assert.equal(p.memoryGiB, 16)
})

test('vmDifferences: what an existing VM lacks, in words; nothing when it fits', () => {
  const want = desiredVmConfig({ memoryBytes: 48 * GiB, cpus: 16 })
  const live = parseColimaYaml(LIVE_STYLE)
  const d = vmDifferences(live, want)
  assert.equal(d.length, 3)
  assert.match(d[0], /CPUs 6 → 8/)
  assert.match(d[1], /memory 12 GiB → 16 GiB/)
  assert.match(d[2], /whole home folder/)
  // a bigger disk is fine (it can't shrink)
  assert.deepEqual(vmDifferences({ ...want, diskGiB: 200 }, want), [])
  assert.deepEqual(vmDifferences(want, want), [])
  assert.match(vmDifferences({ ...want, diskGiB: 60 }, want)[0], /disk 60 GiB → 100 GiB/)
  // a read-only mount that became writable is a difference
  assert.equal(vmDifferences({ ...want, mounts: want.mounts.map((m) => ({ ...m, writable: true })) }, want).length, 1)
})

test("the profile is read from igor's own Colima home; a missing one is null", () => {
  const dir = path.join(paths.vm, 'igor-scratch')
  try {
    assert.equal(readProfileConfig('igor-scratch'), null)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'colima.yaml'), LIVE_STYLE)
    assert.equal(readProfileConfig('igor-scratch')?.cpus, 6)
    assert.equal(vmMemoryGiB('igor-scratch'), 12)
    // no profile yet: the memory igor would create it with
    assert.equal(vmMemoryGiB('nope'), desiredVmConfig().memoryGiB)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a home whose path is too long for the VM's sockets is said before trying", () => {
  assert.equal(socketPathProblem('igor', '/Users/someone-with-a-long-name/.igor/vm'), null)
  const deep = `/Users/me/${'x'.repeat(60)}/vm`
  assert.match(socketPathProblem('igor', deep)!, /^the path of igor's folder \(\/Users\/me\/x+\) is \d+ characters too long/)
})

test("the app's helper scripts: copied by content, writable even from a read-only app, old copies removed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-runtime-'))
  const source = path.join(root, 'app')
  fs.mkdirSync(source)
  fs.writeFileSync(path.join(source, 'igor-run'), '#!/bin/sh\n', { mode: 0o555 })
  const hash = folderHash(source)
  fs.writeFileSync(path.join(source, '.DS_Store'), 'x')
  assert.equal(folderHash(source), hash, "the Finder's files don't count")
  fs.chmodSync(source, 0o555)
  const copies = path.join(root, 'runtime')
  const target = path.join(copies, hash)
  fs.mkdirSync(path.join(copies, 'older'), { recursive: true })
  try {
    installRuntime(source, target)
    installRuntime(source, target)
    assert.deepEqual(fs.readdirSync(target), ['igor-run'])
    assert.equal(fs.statSync(path.join(target, 'igor-run')).mode & 0o777, 0o755)
    pruneRuntimes(target, source)
    assert.deepEqual(fs.readdirSync(copies), [hash])
    // from a checkout there is no copy, and nothing to remove
    installRuntime(source, source)
    pruneRuntimes(source, source)
    assert.deepEqual(fs.readdirSync(source).sort(), ['.DS_Store', 'igor-run'])
    // an edit is another version
    fs.chmodSync(source, 0o755)
    fs.writeFileSync(path.join(source, 'guide.md'), 'hi')
    assert.notEqual(folderHash(source), hash)
  } finally {
    fs.chmodSync(source, 0o755)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('containerMemory: 85% of the VM unless set', () => {
  assert.equal(containerMemory(16), '13926m')
  assert.equal(containerMemory(12), '10444m')
  assert.equal(containerMemory(1), '1024m')
  assert.equal(containerMemory(16, ' 14g '), '14g')
})

test('contextForProfile', () => {
  assert.equal(contextForProfile('igor'), 'colima-igor')
  assert.equal(contextForProfile('default'), 'colima')
})

test("foldersMissing: what a VM made for another igor folder doesn't share", () => {
  const vm = (mounts: VmMount[]) => ({ cpus: 4, memoryGiB: 8, diskGiB: 100, vmType: 'vz', mountType: 'virtiofs', mounts })
  const want = [
    { location: '/Users/me/.igor/files', writable: true },
    { location: '/Users/me/new/igor/computer/runtime', writable: false },
  ]
  assert.deepEqual(foldersMissing(vm(want), want), [])
  assert.deepEqual(foldersMissing(vm([want[0], { location: '/Users/me/old/igor/computer/runtime', writable: false }]), want), [want[1].location])
  assert.deepEqual(foldersMissing(vm([{ location: '/Users/me', writable: true }]), want), [])
  assert.deepEqual(foldersMissing(vm([{ location: '/Users/me', writable: false }]), want), [want[0].location])
})

test('why the VM did not start, without its own words', () => {
  const offline = `time="2026-12-07T00:33:48+01:00" level=fatal msg="error starting vm: error at 'creating and starting': error getting qcow image: error during image download: error resolving download URL 'https://github.com/abiosoft/colima-core/releases/x.raw': exit status 6"`
  assert.match(vmFailure(offline), /internet connection.*LuLu/)
  assert.match(vmFailure('dial tcp: lookup github.com: no such host'), /internet connection/)
  assert.match(vmFailure('write /x/disk: no space left on device'), /free space/)
  assert.match(vmFailure('Error Domain=VZErrorDomain Code=2 "Virtualization is not available on this hardware."'), /virtual machine/)
  for (const said of [offline, 'level=fatal msg="exit status 1"', '']) assert.ok(!/level=|fatal|exit status|VM\b/.test(vmFailure(said)), said)
})
