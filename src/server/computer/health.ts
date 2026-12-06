// The Health panel: what the computer reports about itself (/run/igor/status.json, written every
// 60 s by igor-status; /config/.igor/inventory.json, written daily by igor-inventory), read with
// one exec each and turned into one calm summary line plus the details. Pure functions here; the
// computer service does the reading and the actions.
import fs from 'node:fs'
import path from 'node:path'
import type { ComputerHealth, ComputerImageStatus, ComputerStatus, HealthDisk, HealthProcess, HealthSession, InstalledExtra } from '@shared/types'

export const STATUS_FILE = '/run/igor/status.json'
export const INVENTORY_FILE = '/config/.igor/inventory.json'
/** binary, like the web app and the VM/container sizes (a "4g" cap reads "4 GB") */
const GB = 1024 ** 3
/** the weekly tidy cleans npm's cache past this; Health shows caches against it */
export const CACHE_TIDY_BYTES = 5 * GB
/** warn below this much free on the VM's disk */
const LOW_VM_FREE = 15 * GB

// ── status.json ──────────────────────────────────────────────────────────────

export interface RawStatus {
  generatedAt: string | null
  memory: { currentBytes: number | null; peakBytes: number | null; maxBytes: number | null }
  chromeRssBytes: number | null
  uptimeSeconds: number | null
  disks: { mount: string; sizeBytes: number; usedBytes: number; freeBytes: number }[]
  sessions: { session: string; pid: number; alive: boolean; rssBytes: number; ageSeconds: number }[]
  takeover: boolean
  topProcesses: RawProcess[]
  longLived: RawProcess[]
}
interface RawProcess {
  pid: number
  user: string
  ageSeconds: number
  rssBytes: number
  name: string
  command: string
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : [])

function proc(p: any): RawProcess | null {
  const pid = num(p?.pid)
  if (pid == null) return null
  return { pid, user: str(p.user) ?? '', ageSeconds: num(p.ageSeconds) ?? 0, rssBytes: num(p.rssBytes) ?? 0, name: str(p.name) ?? '', command: (str(p.command) ?? '').slice(0, 200) }
}

/** status.json, tolerant of missing or odd fields; null when it isn't JSON at all */
export function parseStatus(text: string): RawStatus | null {
  let j: any
  try {
    j = JSON.parse(text)
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  return {
    generatedAt: str(j.generatedAt),
    memory: { currentBytes: num(j.memory?.currentBytes), peakBytes: num(j.memory?.peakBytes), maxBytes: num(j.memory?.maxBytes) },
    chromeRssBytes: num(j.chromeRssBytes),
    uptimeSeconds: num(j.uptimeSeconds),
    disks: arr(j.disks)
      .map((d) => ({ mount: str(d?.mount) ?? '', sizeBytes: num(d?.sizeBytes) ?? 0, usedBytes: num(d?.usedBytes) ?? 0, freeBytes: num(d?.freeBytes) ?? 0 }))
      .filter((d) => d.mount && (d.sizeBytes > 0 || d.mount === '/cache')),
    sessions: arr(j.sessions)
      .map((s) => ({ session: str(s?.session) ?? '', pid: num(s?.pid) ?? 0, alive: s?.alive === true, rssBytes: num(s?.rssBytes) ?? 0, ageSeconds: num(s?.ageSeconds) ?? 0 }))
      .filter((s) => s.session && s.pid > 0),
    takeover: j.takeover === true,
    topProcesses: arr(j.topProcesses)
      .map(proc)
      .filter((p): p is RawProcess => !!p),
    longLived: arr(j.longLived)
      .map(proc)
      .filter((p): p is RawProcess => !!p),
  }
}

/** `igor-run --list` → live session names */
export function parseSessionList(out: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const line of out.split('\n')) {
    const [s, pid] = line.trim().split(/\s+/)
    if (s && /^\d+$/.test(pid ?? '')) m.set(s, Number(pid))
  }
  return m
}

const DISK_LABELS: Record<string, { id: HealthDisk['id']; label: string }> = {
  '/config': { id: 'config', label: 'Home (logins, workspaces, Chrome)' },
  '/cache': { id: 'cache', label: 'Caches (safe to clear)' },
  '/': { id: 'vm', label: 'Linux VM disk' },
}

export function disksOf(raw: RawStatus): HealthDisk[] {
  const out: HealthDisk[] = []
  for (const d of raw.disks) {
    const k = DISK_LABELS[d.mount]
    if (!k) continue
    const used = d.sizeBytes ? d.usedBytes / d.sizeBytes : 0
    // caches have no size of their own (a folder on the VM disk): warn past the weekly tidy's threshold
    const warn = k.id === 'cache' ? d.usedBytes > CACHE_TIDY_BYTES : used > 0.8 || (k.id === 'vm' && d.freeBytes < LOW_VM_FREE)
    out.push({ id: k.id, label: k.label, sizeBytes: d.sizeBytes, usedBytes: d.usedBytes, freeBytes: d.freeBytes, warn })
  }
  // /config is a docker volume: usually on the VM's own disk, so the same numbers twice (shown once)
  const vm = out.find((d) => d.id === 'vm')
  const same = (d: HealthDisk) => !!vm && d.id === 'config' && d.sizeBytes === vm.sizeBytes && Math.abs(d.freeBytes - vm.freeBytes) <= vm.sizeBytes * 0.001
  const order = { vm: 0, config: 1, cache: 2 }
  return out.filter((d) => !same(d)).sort((a, b) => order[a.id] - order[b.id])
}

// ── sessions → assistants ───────────────────────────────────────────────────

export interface SessionLookup {
  /** a thread by id, or by a prefix of its id with non-alphanumerics removed (codex names) */
  thread(id: string): { id: string; agentId: string; title: string; kind: 'main' | 'task' } | null
  threadByCompactPrefix(prefix: string): { id: string; agentId: string; title: string; kind: 'main' | 'task' } | null
  agentById(id: string): { id: string; name: string } | null
  agentBySlug(slug: string): { id: string; name: string } | null
}

/** the owner's own sessions (a terminal, a streamed download), not an assistant's: never listed in Health */
export const isTerminalSession = (s: string) => /^(term|files)-[0-9a-f]+$/.test(s)

/** What an igor-run session is: claude-<thread>-<hex6>, codex-<slug>-<thread12>, the sign-ins. */
export function describeSession(name: string, look: SessionLookup): Pick<HealthSession, 'kind' | 'agentId' | 'agentName' | 'threadId' | 'threadTitle'> {
  const none = { agentId: null, agentName: null, threadId: null, threadTitle: null }
  if (/^(claude-signin|codex-login)$/.test(name)) return { kind: 'sign-in', ...none }
  const title = (t: { title: string; kind: string }) => (t.kind === 'main' ? 'Main chat' : t.title || 'A task')
  let m = name.match(/^claude-(.+)-[0-9a-f]{6}$/)
  if (m) {
    const t = look.thread(m[1])
    const a = t ? look.agentById(t.agentId) : null
    return { kind: 'claude', agentId: a?.id ?? null, agentName: a?.name ?? null, threadId: t?.id ?? null, threadTitle: t ? title(t) : null }
  }
  m = name.match(/^codex-(.+)-([A-Za-z0-9]{1,12})$/)
  if (m && name !== 'codex-check') {
    const a = look.agentBySlug(m[1])
    const t = look.threadByCompactPrefix(m[2])
    return { kind: 'codex', agentId: a?.id ?? null, agentName: a?.name ?? null, threadId: t?.id ?? null, threadTitle: t ? title(t) : null }
  }
  return { kind: 'other', ...none }
}

export function sessionsOf(raw: RawStatus | null, live: Map<string, number>, look: SessionLookup): HealthSession[] {
  const byName = new Map((raw?.sessions ?? []).map((s) => [s.session, s]))
  const out: HealthSession[] = []
  for (const [session, pid] of live) {
    if (isTerminalSession(session)) continue
    const s = byName.get(session)
    out.push({ session, pid, ageSeconds: s?.ageSeconds ?? 0, rssBytes: s?.rssBytes ?? 0, ...describeSession(session, look) })
  }
  return out.sort((a, b) => b.rssBytes - a.rssBytes)
}

export const longLivedOf = (raw: RawStatus | null): HealthProcess[] =>
  (raw?.longLived ?? []).map((p) => ({ pid: p.pid, user: p.user, name: p.name, command: p.command, ageSeconds: p.ageSeconds, rssBytes: p.rssBytes }))

// ── inventory.json + baking ─────────────────────────────────────────────────

export type BakeList = 'apt' | 'uv' | 'npm'
export const bakeListOf = (kind: InstalledExtra['kind']): BakeList | null => (kind === 'apt' ? 'apt' : kind === 'uv' || kind === 'pipx' ? 'uv' : kind === 'npm' ? 'npm' : null)

/** the line of computer/packages/<list>.txt for an extra */
export function bakeLine(e: Pick<InstalledExtra, 'kind' | 'name' | 'version'>): string | null {
  const list = bakeListOf(e.kind)
  if (!list) return null
  if (list === 'apt') return /^[a-z0-9][a-z0-9+.-]+$/.test(e.name) ? e.name : null
  if (!/^(@[a-z0-9._-]+\/)?[A-Za-z0-9._-]+$/.test(e.name)) return null
  const v = e.version && /^[A-Za-z0-9.+_-]+$/.test(e.version) ? e.version : null
  if (list === 'npm') return v ? `${e.name}@${v}` : e.name
  return v ? `${e.name}==${v}` : e.name
}

/** names already listed in a package list (comments and versions stripped) */
export function listedNames(text: string, list: BakeList): Set<string> {
  const out = new Set<string>()
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    if (!line) continue
    const name = list === 'npm' ? line.replace(/(?!^)@.*$/, '') : list === 'uv' ? line.split(/[=<>~![ ]/)[0] : line.split(/\s/)[0]
    out.add(name.toLowerCase())
  }
  return out
}

export function parseInventory(text: string, lists: Partial<Record<BakeList, string>>): { generatedAt: string | null; items: InstalledExtra[] } {
  let j: any
  try {
    j = JSON.parse(text)
  } catch {
    return { generatedAt: null, items: [] }
  }
  const names = Object.fromEntries((['apt', 'uv', 'npm'] as BakeList[]).map((l) => [l, listedNames(lists[l] ?? '', l)])) as Record<BakeList, Set<string>>
  const items: InstalledExtra[] = []
  const add = (kind: InstalledExtra['kind'], e: any, date: string | null, shadows: string | null = null) => {
    const name = str(e?.name)
    if (!name) return
    const bakeInto = bakeListOf(kind)
    items.push({ kind, name, version: str(e?.version), date, shadows, bakeInto, baked: !!bakeInto && names[bakeInto].has(name.toLowerCase()) })
  }
  for (const e of arr(j.apt)) add('apt', e, str(e?.installedOn))
  for (const e of arr(j.uv)) add('uv', e, null)
  for (const e of arr(j.npm)) add('npm', e, null)
  for (const e of arr(j.pipx)) add('pipx', e, null)
  for (const e of arr(j.localBin)) add('bin', e, str(e?.modifiedOn), str(e?.shadows))
  return { generatedAt: str(j.generatedAt), items }
}

/** computer/packages of the igor checkout can be written (else "Bake into image" is hidden) */
export function packagesWritable(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    for (const l of ['apt', 'uv', 'npm']) fs.accessSync(path.join(dir, `${l}.txt`), fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Adds the extra to computer/packages/<list>.txt (atomically, kept as is when already listed).
 * Returns the file (relative to the checkout), the line and whether it was added.
 */
export function bakeInto(dir: string, e: Pick<InstalledExtra, 'kind' | 'name' | 'version'>): { file: string; line: string; added: boolean } {
  const list = bakeListOf(e.kind)
  const line = bakeLine(e)
  if (!list || !line) throw new Error("This one can't be baked into the image (only apt, uv, pipx and npm installs can).")
  const file = path.join(dir, `${list}.txt`)
  const text = fs.readFileSync(file, 'utf8')
  const rel = `computer/packages/${list}.txt`
  if (listedNames(text, list).has(e.name.toLowerCase())) return { file: rel, line, added: false }
  const next = `${text.replace(/\n*$/, '\n')}${line}\n`
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, next)
  fs.renameSync(tmp, file)
  return { file: rel, line, added: true }
}

// ── the summary line ────────────────────────────────────────────────────────

const gb = (b: number) => {
  const v = b / GB
  return v >= 10 ? `${Math.round(v)}` : `${Math.round(v * 10) / 10}`
}

export function imageWords(img: ComputerImageStatus | null | undefined): { text: string; warn: boolean } {
  if (!img) return { text: '', warn: false }
  if (img.phase === 'pulling' || img.phase === 'building' || img.phase === 'testing') return { text: 'getting an update', warn: false }
  if (img.updateReady) return { text: 'update ready', warn: false }
  if (img.error) return { text: 'update failed', warn: true }
  return { text: 'up to date', warn: false }
}

/**
 * "Healthy · 6.2 of 14 GB memory · 41 GB free · up to date" (or what needs a look first:
 * "Low on disk · …", "Not running · …").
 */
export function summarize(o: { state: ComputerStatus['state']; detail?: string | null; raw: RawStatus | null; disks: HealthDisk[]; image: ComputerImageStatus | null | undefined }): {
  summary: string
  level: ComputerHealth['level']
} {
  if (o.state === 'stopped' || o.state === 'unavailable') return { summary: `Not running${o.detail ? ` · ${o.detail}` : ''}`, level: 'down' }
  const parts: string[] = []
  const mem = o.raw?.memory
  let memHigh = false
  if (mem?.currentBytes != null) {
    parts.push(mem.maxBytes ? `${gb(mem.currentBytes)} of ${gb(mem.maxBytes)} GB memory` : `${gb(mem.currentBytes)} GB memory`)
    memHigh = !!mem.maxBytes && mem.currentBytes / mem.maxBytes > 0.9
  }
  const vm = o.disks.find((d) => d.id === 'vm') ?? o.disks.find((d) => d.id === 'config')
  if (vm) parts.push(`${gb(vm.freeBytes)} GB free`)
  const img = imageWords(o.image)
  if (img.text) parts.push(img.text)
  const lowDisk = o.disks.some((d) => d.warn)
  let head = 'Healthy'
  let level: ComputerHealth['level'] = 'ok'
  if (o.state === 'starting') head = 'Starting'
  if (lowDisk) {
    head = 'Low on disk'
    level = 'warn'
  } else if (memHigh) {
    head = 'Memory is nearly full'
    level = 'warn'
  } else if (img.warn) level = 'warn'
  if (o.state === 'running' && o.detail) {
    head = o.detail
    level = 'warn'
  }
  if (!o.raw && o.state === 'running') parts.push('no report yet')
  return { summary: [head, ...parts].join(' · '), level }
}
