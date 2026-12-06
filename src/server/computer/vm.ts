// The Colima VM that hosts the computer: its size (adapted to this Mac, overridable in
// settings.json under computer.vm), the folders it shares with the Mac, creating it on a fresh
// install, and noticing when an existing VM differs from what igor wants. An existing VM is not
// restarted on its own: the owner applies the change (POST /api/computer/apply-vm-config). The one exception
// is a VM that doesn't share a folder the container needs, when the container isn't running anyway.
//
// Shared folders are narrowed to igor's agents/, shared/ and files/ plus the repo's
// computer/runtime, so even root in the VM can't read secrets/, providers/, connectors/, the db or
// settings.json (Colima's default shares the whole home folder).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOME, paths, settings, type Settings } from '../config'

export interface VmSize {
  cpus: number
  memoryGiB: number
  diskGiB: number
}
export interface VmMount {
  location: string
  writable: boolean
}
export interface VmConfig extends VmSize {
  vmType: string
  mountType: string
  mounts: VmMount[]
}

/** helper scripts shipped from the repo (igor-run, browser, guide.md), bound read-only into the computer */
export const RUNTIME_DIR = path.join(paths.repo, 'computer', 'runtime')

export const VM_DISK_GIB = 100
const MAX_MEMORY_GIB = 16
const MAX_CPUS = 8
const GIB = 1024 ** 3

export interface HostInfo {
  memoryBytes: number
  cpus: number
}
export const hostInfo = (): HostInfo => ({ memoryBytes: os.totalmem(), cpus: os.availableParallelism() })

/**
 * The VM size for this Mac: half its memory (whole GiB, 2–16), half its CPUs (1–8), a 100 GiB disk.
 * Any value set (> 0) in settings computer.vm wins.
 */
export function vmSize(host: HostInfo, override: Partial<VmSize> = {}): VmSize {
  const auto: VmSize = {
    memoryGiB: clamp(Math.floor(host.memoryBytes / GIB / 2), 2, MAX_MEMORY_GIB),
    cpus: clamp(Math.floor(host.cpus / 2), 1, MAX_CPUS),
    diskGiB: VM_DISK_GIB,
  }
  const pick = (k: keyof VmSize) => (Number(override[k]) > 0 ? Number(override[k]) : auto[k])
  return { cpus: Math.round(pick('cpus')), memoryGiB: pick('memoryGiB'), diskGiB: Math.round(pick('diskGiB')) }
}

/** The folders the VM shares with the Mac: exactly these, at the same paths. */
export function vmMounts(): VmMount[] {
  return [
    { location: paths.agents, writable: true },
    { location: paths.shared, writable: true },
    { location: paths.files, writable: true },
    { location: RUNTIME_DIR, writable: false },
  ]
}

export function desiredVmConfig(host: HostInfo = hostInfo(), s: Settings = settings()): VmConfig {
  return { ...vmSize(host, s.computer.vm ?? {}), vmType: 'vz', mountType: 'virtiofs', mounts: vmMounts() }
}

/** Colima's docker context for a profile ("default" → "colima"). */
export const contextForProfile = (profile: string) => (profile === 'default' ? 'colima' : `colima-${profile}`)

export const colimaHome = () => process.env.COLIMA_HOME || path.join(HOME, '.colima')
export const profileConfigPath = (profile: string) => path.join(colimaHome(), profile, 'colima.yaml')

/** The profile's saved config, or null when the profile doesn't exist yet. */
export function readProfileConfig(profile: string): VmConfig | null {
  let text: string
  try {
    text = fs.readFileSync(profileConfigPath(profile), 'utf8')
  } catch {
    return null
  }
  return parseColimaYaml(text)
}

const unquote = (v: string) => v.trim().replace(/^(['"])(.*)\1$/, '$2')
const expandHome = (p: string) => (p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : p)

/**
 * Reads the few top-level keys igor cares about from a colima.yaml (cpu, memory, disk, vmType,
 * mountType, mounts). Not a YAML parser: just Colima's own flat layout.
 */
export function parseColimaYaml(text: string): VmConfig {
  const lines = text.split('\n')
  const top = (key: string) => {
    const l = lines.find((x) => x.startsWith(`${key}:`))
    return l == null ? '' : unquote(l.slice(key.length + 1).replace(/\s+#.*$/, ''))
  }
  const mounts: VmMount[] = []
  const start = lines.findIndex((l) => /^mounts:/.test(l))
  if (start >= 0 && !/^mounts:\s*\[\s*\]/.test(lines[start])) {
    let cur: VmMount | null = null
    for (const l of lines.slice(start + 1)) {
      if (/^\S/.test(l)) break // next top-level key
      const loc = l.match(/^\s*(?:-\s+)?location:\s*(.+)$/)
      const w = l.match(/^\s*(?:-\s+)?writable:\s*(\S+)/)
      if (/^\s*-\s/.test(l)) {
        cur = { location: '', writable: false }
        mounts.push(cur)
      }
      if (cur && loc) cur.location = expandHome(unquote(loc[1]))
      if (cur && w) cur.writable = unquote(w[1]) === 'true'
    }
  }
  return {
    cpus: Number(top('cpu')) || 0,
    memoryGiB: Number(top('memory')) || 0,
    diskGiB: Number(top('disk')) || 0,
    vmType: top('vmType'),
    mountType: top('mountType'),
    mounts: mounts.filter((m) => m.location),
  }
}

const mountKey = (m: VmMount) => `${path.resolve(m.location)}${m.writable ? ':w' : ''}`

/**
 * What an existing VM lacks compared with `want`, in words, or [] when it already fits. The disk
 * only counts when it is smaller (Colima can grow a disk, never shrink it).
 */
export function vmDifferences(have: VmConfig, want: VmConfig): string[] {
  const out: string[] = []
  if (have.cpus !== want.cpus) out.push(`CPUs ${have.cpus} → ${want.cpus}`)
  if (have.memoryGiB !== want.memoryGiB) out.push(`memory ${have.memoryGiB} GiB → ${want.memoryGiB} GiB`)
  if (have.diskGiB < want.diskGiB) out.push(`disk ${have.diskGiB} GiB → ${want.diskGiB} GiB`)
  const a = new Set(have.mounts.map(mountKey))
  const b = new Set(want.mounts.map(mountKey))
  if (a.size !== b.size || [...a].some((k) => !b.has(k))) {
    out.push(
      have.mounts.length
        ? 'shared folders: only igor\'s agents, shared and files folders and computer/runtime'
        : 'shared folders: only igor\'s agents, shared and files folders and computer/runtime (today: the whole home folder)',
    )
  }
  return out
}

/**
 * Folders igor needs that this VM doesn't share at all (igor's folder was moved, or cloned again somewhere
 * else, and the VM is from before): the computer's container can't start without them. No mounts = the
 * whole home folder.
 */
export function foldersMissing(have: VmConfig, want: VmMount[] = vmMounts()): string[] {
  const shared = have.mounts.length ? have.mounts : [{ location: HOME, writable: true }]
  const covers = (by: VmMount, m: VmMount) => {
    const rel = path.relative(path.resolve(by.location), path.resolve(m.location))
    return (by.writable || !m.writable) && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel)
  }
  return want.filter((m) => !shared.some((by) => covers(by, m))).map((m) => m.location)
}

const mountFlag = (m: VmMount) => ['--mount', m.writable ? `${m.location}:w` : m.location]

/** `colima start` arguments that create the profile (fresh install). */
export function colimaCreateArgs(profile: string, want: VmConfig): string[] {
  return [
    'start', profile,
    // igor always names its context; don't take over the owner's default docker context
    '--activate=false',
    '--runtime', 'docker',
    '--vm-type', want.vmType,
    '--mount-type', want.mountType,
    '--cpus', String(want.cpus),
    '--memory', String(want.memoryGiB),
    '--disk', String(want.diskGiB),
    ...want.mounts.flatMap(mountFlag),
  ]
}

/**
 * `colima start` arguments that apply `want` to a stopped existing profile (the flags are saved to
 * its config). The VM type and mount type of an existing VM can't change; the disk never shrinks.
 */
export function colimaApplyArgs(profile: string, want: VmConfig, have: VmConfig): string[] {
  return [
    'start', profile,
    '--activate=false',
    '--cpus', String(want.cpus),
    '--memory', String(want.memoryGiB),
    '--disk', String(Math.max(want.diskGiB, have.diskGiB)),
    ...want.mounts.flatMap(mountFlag),
  ]
}

/** Folders the VM shares must exist before Colima starts, or the mount fails. */
export function ensureMountDirs(mounts: VmMount[] = vmMounts()) {
  for (const m of mounts) fs.mkdirSync(m.location, { recursive: true })
}

/**
 * Container memory cap in docker's format: settings computer.memory, else 85% of the VM's memory
 * (the rest is for the VM's kernel, dockerd and page cache).
 */
export function containerMemory(vmMemoryGiB: number, setting = ''): string {
  if (setting.trim()) return setting.trim()
  return `${Math.max(1024, Math.floor(vmMemoryGiB * 1024 * 0.85))}m`
}

/** Memory of the VM as configured (its saved profile), else what igor would create. */
export function vmMemoryGiB(profile = settings().computer.colimaProfile): number {
  return readProfileConfig(profile)?.memoryGiB || desiredVmConfig().memoryGiB
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n))
}
