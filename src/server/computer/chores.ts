// Lifecycle chores of the computer, run from the health tick (every 60 s), each idempotent and only
// while nothing is busy: recycling a bloated Chrome (the profile is kept) and a weekly tidy (old /tmp
// files, package caches, old images). The decisions are pure; the scripts are here.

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
/** the weekly tidy waits for this much quiet */
export const CHORE_IDLE_MS = 30 * MIN
/** a failed chore is tried again after this */
const RETRY_MS = DAY

export interface ChoreState {
  lastTidyAt: string | null
  lastChromeRecycleAt: string | null
  /** the last attempt (a failure waits RETRY_MS) */
  tidyTriedAt: string | null
  lastError: string | null
}

export const emptyChores = (): ChoreState => ({ lastTidyAt: null, lastChromeRecycleAt: null, tidyTriedAt: null, lastError: null })

export type Chore = 'recycle-chrome' | 'tidy'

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
