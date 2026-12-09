// Lifecycle chores of the computer, run from the health tick (every 60 s), each idempotent and only
// while nothing is busy: recycling a bloated Chrome (the profile is kept), a weekly tidy (old /tmp
// files, package caches, old images) and a weekly backup of the /config volume to
// <igor home>/backups/computer-<date>.tar.zst (4 kept). The decisions are pure; the scripts are here.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
export const WEEK = 7 * DAY

/** Chrome is recycled above this much memory of its own … */
export const CHROME_RECYCLE_BYTES = 2 * 1024 ** 3
/** … once the computer has been idle this long (no turn, no live harness, no takeover) */
export const CHROME_IDLE_MS = 10 * MIN
/** and not more often than this */
const CHROME_RECYCLE_EVERY_MS = HOUR
/** the weekly chores wait for this much quiet */
export const CHORE_IDLE_MS = 30 * MIN
/** a failed chore is tried again after this */
const RETRY_MS = DAY
export const KEEP_BACKUPS = 4

export interface ChoreState {
  lastTidyAt: string | null
  lastBackupAt: string | null
  lastChromeRecycleAt: string | null
  /** last attempts (a failure waits RETRY_MS) */
  tidyTriedAt: string | null
  backupTriedAt: string | null
  lastError: string | null
}

export const emptyChores = (): ChoreState => ({ lastTidyAt: null, lastBackupAt: null, lastChromeRecycleAt: null, tidyTriedAt: null, backupTriedAt: null, lastError: null })

export type Chore = 'recycle-chrome' | 'tidy' | 'backup'

const since = (now: number, iso: string | null) => (iso ? now - Date.parse(iso) : Infinity)

/**
 * The one chore to do now, or null. `busy`: why the computer is busy (a turn, a takeover, a live
 * harness, the image being made…); `idleMs`: how long since an assistant last used the computer.
 */
export function nextChore(o: { now: number; state: ChoreState; busy: string | null; takeover: boolean; idleMs: number; chromeRssBytes: number | null }): Chore | null {
  if (o.busy || o.takeover) return null
  const s = o.state
  if (o.chromeRssBytes != null && o.chromeRssBytes > CHROME_RECYCLE_BYTES && o.idleMs >= CHROME_IDLE_MS && since(o.now, s.lastChromeRecycleAt) >= CHROME_RECYCLE_EVERY_MS) return 'recycle-chrome'
  if (o.idleMs < CHORE_IDLE_MS) return null
  if (since(o.now, s.lastTidyAt) >= WEEK && since(o.now, s.tidyTriedAt) >= RETRY_MS) return 'tidy'
  if (since(o.now, s.lastBackupAt) >= WEEK && since(o.now, s.backupTriedAt) >= RETRY_MS) return 'backup'
  return null
}

/**
 * The weekly tidy inside the computer (as root): /tmp files older than 7 days (sockets, X11/tmux
 * files and dot-entries at the top of /tmp left alone), `uv cache prune`, and `npm cache clean` when
 * /cache is over 5 GB. Prints "freed <bytes>".
 */
export const TIDY_SCRIPT = [
  'set -u',
  "before=$(df -PB1 /tmp /cache 2>/dev/null | awk 'NR>1 {s+=$3} END {print s+0}')",
  "find /tmp -xdev -mindepth 1 \\( -path '/tmp/.*' -o -path '/tmp/tmux-*' -o -path '/tmp/ssh-*' -o -path '/tmp/systemd-*' -o -path '/tmp/pulse-*' \\) -prune -o -type f -mtime +7 -print0 2>/dev/null | xargs -0r rm -f --",
  "find /tmp -xdev -mindepth 1 \\( -path '/tmp/.*' -o -path '/tmp/tmux-*' \\) -prune -o -depth -type d -empty -mtime +7 -print0 2>/dev/null | xargs -0r rmdir -- 2>/dev/null",
  'runuser -u abc -- env HOME=/config UV_CACHE_DIR=/cache/uv PATH="$PATH" uv cache prune >/dev/null 2>&1',
  'size=$(du -sb /cache 2>/dev/null | cut -f1)',
  'if [ "${size:-0}" -gt 5000000000 ]; then runuser -u abc -- env HOME=/config npm_config_cache=/cache/npm PATH="$PATH" npm cache clean --force >/dev/null 2>&1; fi',
  "after=$(df -PB1 /tmp /cache 2>/dev/null | awk 'NR>1 {s+=$3} END {print s+0}')",
  'echo "freed $(( before > after ? before - after : 0 ))"',
].join('\n')

/** Empties /cache (npm, uv, pip caches; safe to wipe). Prints "freed <bytes>". */
export const CLEAR_CACHES_SCRIPT = [
  'set -u',
  'before=$(du -sb /cache 2>/dev/null | cut -f1)',
  'find /cache -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + 2>/dev/null',
  'mkdir -p /cache/npm /cache/uv /cache/pip && chown abc:abc /cache/npm /cache/uv /cache/pip',
  'after=$(du -sb /cache 2>/dev/null | cut -f1)',
  'echo "freed $(( ${before:-0} > ${after:-0} ? ${before:-0} - ${after:-0} : 0 ))"',
].join('\n')

export const parseFreed = (out: string) => Number(out.match(/freed (\d+)/)?.[1] ?? 0)

/**
 * Old computer images: every tag of the local repo except the one in use and :previous (and except
 * the images containers use: docker refuses those anyway, nothing is forced).
 */
export function imagesToPrune(lines: string, keep: string[], repo: string): string[] {
  const keepSet = new Set(keep.filter(Boolean))
  const out: string[] = []
  for (const line of lines.split('\n')) {
    const ref = line.trim().split(/\s+/)[0]
    if (!ref || !ref.startsWith(`${repo}:`) || ref.endsWith(':<none>')) continue
    if (!keepSet.has(ref)) out.push(ref)
  }
  return out
}

// ── backups ──────────────────────────────────────────────────────────────────

const BACKUP_RE = /^computer-(\d{4}-\d{2}-\d{2})\.tar\.zst$/

/**
 * what /config holds that isn't worth a backup: Chrome's caches, scratch and everything a package
 * manager fetches again by itself (Go modules, cargo registry, pnpm store, bun cache, uv's Pythons,
 * node_modules, virtualenvs, Rust build output). And what must not be in one: Claude's and ChatGPT's
 * sign-ins, which stop working once used elsewhere.
 */
export const BACKUP_EXCLUDES = [
  './.claude/.credentials.json*',
  './.claude/.device-keys.json',
  './.claude/.oauth_refresh.lock*',
  './.config/anthropic',
  './.codex/auth.json*',
  './scratch',
  './.cache',
  './go/pkg/mod',
  './.cargo/registry',
  './.cargo/git',
  './.local/share/pnpm/store',
  './.bun/install/cache',
  './.local/share/uv/python',
  './chrome/*/Cache',
  './chrome/*/Code Cache',
  './chrome/*/GPUCache',
  './chrome/*/DawnGraphiteCache',
  './chrome/*/DawnWebGPUCache',
  './chrome/*/Service Worker/CacheStorage',
  './chrome/ShaderCache',
  './chrome/GrShaderCache',
  './chrome/GraphiteDawnCache',
  './chrome/component_crx_cache',
  'node_modules',
  '.venv',
  '__pycache__',
  './workspace/*/target',
]

/** the backup is skipped when the Mac has less free space than this … */
export const BACKUP_MIN_FREE_BYTES = 5 * 1024 ** 3

/**
 * Why a backup shouldn't run now for lack of space, or null: it needs twice the newest backup's
 * size (the new one is written beside the old ones) and never less than BACKUP_MIN_FREE_BYTES.
 */
export function backupSpaceProblem(freeBytes: number | null, lastSizeBytes: number | null): string | null {
  if (freeBytes == null) return null
  const need = Math.max(BACKUP_MIN_FREE_BYTES, 2 * (lastSizeBytes ?? 0))
  if (freeBytes >= need) return null
  return `skipped the weekly backup: only ${Math.round(freeBytes / 1e9)} GB free on this Mac (it needs about ${Math.ceil(need / 1e9)} GB)`
}

/** free bytes on the disk that holds `dir` (or null) */
export function freeBytesAt(dir: string): number | null {
  try {
    const st = fs.statfsSync(dir)
    return Number(st.bavail) * Number(st.bsize)
  } catch {
    return null
  }
}

/** `docker run` arguments (after `run`) that write the volume as tar.zst to stdout */
export function backupRunArgs(volume: string, image: string): string[] {
  const ex = BACKUP_EXCLUDES.map((e) => `--exclude=${shq(e)}`).join(' ')
  const script = `cd /v && tar --warning=no-file-changed --ignore-failed-read ${ex} -cf - . | zstd -q -3 -T2 -c; s=("\${PIPESTATUS[@]}"); [ "\${s[0]}" -le 1 ] && [ "\${s[1]}" -eq 0 ]`
  return [
    '--rm',
    '--network',
    'none',
    '--memory',
    '1g',
    '--cpus',
    '1',
    '--log-driver',
    'none',
    '--mount',
    `type=volume,source=${volume},target=/v,readonly`,
    '--entrypoint',
    'bash',
    image,
    '-c',
    script,
  ]
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

export const backupName = (at: Date) => `computer-${at.toISOString().slice(0, 10)}.tar.zst`

export function listBackups(dir: string): { name: string; sizeBytes: number; createdAt: string }[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((n) => BACKUP_RE.test(n))
    .map((n) => {
      try {
        const st = fs.statSync(path.join(dir, n))
        return { name: n, sizeBytes: st.size, createdAt: st.mtime.toISOString() }
      } catch {
        return null
      }
    })
    .filter((b): b is { name: string; sizeBytes: number; createdAt: string } => !!b)
    .sort((a, b) => b.name.localeCompare(a.name))
}

/** backups beyond the newest `keep` (and leftovers of interrupted ones) */
export function backupsToDelete(names: string[], keep = KEEP_BACKUPS): string[] {
  const done = names
    .filter((n) => BACKUP_RE.test(n))
    .sort()
    .reverse()
  return [...done.slice(keep), ...names.filter((n) => /^computer-.*\.partial$/.test(n))]
}

/**
 * Runs the backup: `docker run … tar | zstd` streamed into <dir>/<name>.partial, renamed when it
 * worked; then only the newest four are kept. Resolves with the file, rejects with a readable error.
 */
export function runBackup(o: {
  docker: string
  env?: NodeJS.ProcessEnv
  context: string
  volume: string
  image: string
  dir: string
  at?: Date
  timeoutMs?: number
}): Promise<{ file: string; sizeBytes: number }> {
  fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 })
  for (const n of backupsToDelete(fs.readdirSync(o.dir).filter((n) => n.endsWith('.partial')))) fs.rmSync(path.join(o.dir, n), { force: true })
  const name = backupName(o.at ?? new Date())
  const file = path.join(o.dir, name)
  const partial = `${file}.partial`
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(partial, { mode: 0o600 })
    const child = spawn(o.docker, ['--context', o.context, 'run', ...backupRunArgs(o.volume, o.image)], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: o.env })
    let err = ''
    let settled = false
    child.stderr!.on('data', (d: Buffer) => {
      if (err.length < 4000) err += d.toString()
    })
    child.stdout!.pipe(out)
    const killChild = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {}
    }
    const timer = setTimeout(killChild, o.timeoutMs ?? 2 * HOUR)
    const fail = (why: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      out.destroy()
      try {
        fs.rmSync(partial, { force: true })
      } catch {}
      reject(new Error(why))
    }
    // a write that fails (a full disk) stops the copy at once: nothing would drain the child anymore
    out.on('error', (e) => {
      killChild()
      fail(`the backup couldn't be written: ${e.message}`)
    })
    child.on('error', (e) => fail(e.message))
    child.on('close', (code) => {
      if (settled) return
      out.end(() => {
        if (settled) return
        clearTimeout(timer)
        if (code !== 0) return fail(`the backup didn't finish: ${err.trim().split('\n').pop() || `exit ${code}`}`)
        let size = 0
        try {
          size = fs.statSync(partial).size
          if (size < 64) return fail('the backup came out empty')
          fs.renameSync(partial, file)
        } catch (e) {
          return fail(`the backup couldn't be saved: ${(e as Error).message}`)
        }
        settled = true
        try {
          for (const n of backupsToDelete(fs.readdirSync(o.dir))) fs.rmSync(path.join(o.dir, n), { force: true })
        } catch {}
        resolve({ file, sizeBytes: size })
      })
    })
  })
}

/** `cat memory.peak memory.current` of the container's cgroup → bytes */
export function parseMemorySample(out: string): { peak: number; current: number } | null {
  const [peak, current] = out.trim().split(/\s+/).map(Number)
  return Number.isFinite(peak) && Number.isFinite(current) && peak > 0 ? { peak, current } : null
}
