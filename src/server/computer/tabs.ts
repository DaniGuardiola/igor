// Which Chrome tabs the agents opened, and when each was last used, so tabs an agent forgot get
// closed after a while. Tabs the owner opens themselves are never tracked, so never closed. Pure logic;
// computer.ts persists the map (kv) and talks to Chrome.

export const AGENT_TAB_IDLE_MS = 2 * 60 * 60 * 1000
/** where the `browser` wrapper leaves each session's tab list after a command (computer/runtime/browser) */
export const TABS_DIR = '/run/igor/tabs'
/** one exec in the computer: the lists as ingestTabLists reads them; lists untouched for a day go */
export const READ_TAB_LISTS = `d=${TABS_DIR}; [ -d "$d" ] || exit 0; find "$d" -maxdepth 1 -name '*.json' -mmin +1440 -delete 2>/dev/null
for f in "$d"/*.json; do [ -f "$f" ] || continue; printf '%s\t%s\t' "$(basename "$f" .json)" "$(stat -c %Y "$f")"; tr -d '\n' < "$f"; echo; done`

export interface TrackedTab {
  agentId: string
  url: string
  lastUsed: number
}
export type TabMap = Record<string, TrackedTab>

/** a tab as `agent-browser --json tab list` reports it */
export interface AbTab {
  targetId: string
  url: string
  active: boolean
}

/** Parse `agent-browser --json tab list` output (tolerates junk around the JSON). */
export function parseTabList(out: string): AbTab[] {
  const start = out.indexOf('{')
  if (start < 0) return []
  try {
    const j = JSON.parse(out.slice(start).trim())
    const tabs = j?.data?.tabs
    if (!Array.isArray(tabs)) return []
    return tabs
      .filter((t: any) => typeof t?.targetId === 'string' && (t.type ?? 'page') === 'page')
      .map((t: any) => ({ targetId: t.targetId, url: String(t.url ?? ''), active: !!t.active }))
  } catch {
    return []
  }
}

/** Record an agent's tabs after a browser command: the active tab was just used. */
export function recordTabs(map: TabMap, agentId: string, tabs: AbTab[], at: number): TabMap {
  const next = { ...map }
  for (const t of tabs) {
    const prev = next[t.targetId]
    next[t.targetId] = {
      agentId,
      url: t.url,
      lastUsed: t.active || !prev ? at : prev.lastUsed,
    }
  }
  return next
}

/**
 * Take in the tab lists the `browser` wrapper left, as one exec prints them: a line
 * "<session>\t<mtime in s>\t<`tab list --json` output>" per session. A list newer than the one last
 * taken in for its session is recorded (its active tab used at the file's time); sessions whose list is
 * gone are forgotten.
 */
export function ingestTabLists(map: TabMap, seen: Record<string, number>, out: string): { tabs: TabMap; seen: Record<string, number> } {
  let tabs = map
  const next: Record<string, number> = {}
  for (const line of out.split('\n')) {
    const [session, mtime, json] = line.split('\t')
    const at = Number(mtime) * 1000
    if (!session || !json || !Number.isFinite(at)) continue
    next[session] = seen[session] ?? 0
    if (next[session] >= at) continue
    next[session] = at
    tabs = recordTabs(tabs, session, parseTabList(json), at)
  }
  return { tabs, seen: next }
}

/**
 * Given the page targets Chrome has now, return which tracked tabs to close (idle too long) and the
 * map without tabs that are gone or closed.
 */
export function staleTabs(map: TabMap, livePageIds: string[], at: number, idleMs = AGENT_TAB_IDLE_MS): { close: string[]; map: TabMap } {
  const live = new Set(livePageIds)
  const close: string[] = []
  const next: TabMap = {}
  for (const [id, t] of Object.entries(map)) {
    if (!live.has(id)) continue
    if (at - t.lastUsed > idleMs) close.push(id)
    else next[id] = t
  }
  return { close, map: next }
}

/**
 * After a Chrome restart tabs come back from session restore with new target ids. Re-attach the
 * tracking by URL (each live page used at most once), so restored agent tabs still get cleaned up.
 */
export function remapByUrl(map: TabMap, livePages: { id: string; url: string }[]): TabMap {
  const next: TabMap = {}
  const used = new Set<string>()
  for (const t of Object.values(map)) {
    const hit = livePages.find((p) => !used.has(p.id) && p.url === t.url)
    if (!hit) continue
    used.add(hit.id)
    next[hit.id] = t
  }
  return next
}
