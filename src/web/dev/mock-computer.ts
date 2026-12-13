// Mock of the Computer panels (Terminal · Files · Health) and "What it sees", for src/web/dev/mock-server.ts.
// Files live in memory with a fake per-file history; the terminal is a tiny fake shell over a real
// WebSocket that keeps its screen across reconnects (like the tmux session it stands in for).
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Hono } from 'hono'
import { WebSocketServer, type WebSocket } from 'ws'
import type { BakeResult } from '../../shared/api'
import type {
  AgentSees,
  ComputerHealth,
  ComputerImageStatus,
  FileEntry,
  FilePreview,
  FileRoot,
  FileRootInfo,
  FileVersion,
  InstalledExtra,
  TerminalClientMessage,
  TerminalServerMessage,
} from '../../shared/types'

const HOME = '/Users/sam/.igor'
const now = () => new Date().toISOString()
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const GiB = 1024 ** 3
const MiB = 1024 ** 2
const enc = new TextEncoder()
const dec = new TextDecoder()

// ── Files ───────────────────────────────────────────────────────────────────

interface Node {
  kind: 'file' | 'dir'
  bytes: Uint8Array<ArrayBuffer>
  modifiedAt: string
}
interface Hist {
  versions: FileVersion[]
  /** content after each commit (null = deleted) */
  contents: Map<string, string | null>
}

let nodes = new Map<string, Node>()
let history = new Map<string, Hist>()
let commitSeq = 0
let workspaceUp = true
/** where a trashed entry was ("Put back") */
let origins = new Map<string, string>()

/** the computer on or off (POST /__mock/computer/on|off; Start turns it on) */
export function setMockComputerOn(on: boolean) {
  workspaceUp = on
}
export const mockComputerOn = () => workspaceUp
const isTrash = (p: string) => p.split('/')[1] === '.trash'

const ROOTS: { id: FileRoot; label: string; absPath: string }[] = [
  { id: 'agents', label: 'Assistants', absPath: `${HOME}/agents` },
  { id: 'shared', label: 'Shared', absPath: `${HOME}/shared` },
  { id: 'files', label: 'Files', absPath: `${HOME}/files` },
  { id: 'workspace', label: 'Workspaces', absPath: '/config/workspace' },
  { id: 'home', label: 'Computer home', absPath: '/config' },
]

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const rootOf = (p: string) => p.split('/')[0] as FileRoot
const inComputer = (r: FileRoot) => r === 'workspace' || r === 'home'
const hasHistory = (p: string) => rootOf(p) === 'agents' || rootOf(p) === 'shared'

function previewOf(name: string): FilePreview {
  if (/\.(md|markdown)$/i.test(name)) return 'markdown'
  if (/\.(txt|py|json|jsonl|ts|tsx|js|mjs|sh|ya?ml|toml|csv|log|html|css|ini|env\.example)$/i.test(name) || /^(AGENTS|README|Makefile|Dockerfile)$/i.test(name)) return 'text'
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return 'image'
  if (/\.pdf$/i.test(name)) return 'pdf'
  return 'none'
}

const mimeOf = (name: string) =>
  ({
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    md: 'text/markdown; charset=utf-8',
    json: 'application/json',
  })[name.split('.').pop()!.toLowerCase()] ?? (previewOf(name) === 'text' ? 'text/plain; charset=utf-8' : 'application/octet-stream')

function entry(path: string): FileEntry {
  const n = nodes.get(path)!
  const preview = n.kind === 'dir' ? 'none' : previewOf(nameOf(path))
  return {
    path,
    name: nameOf(path),
    kind: n.kind,
    size: n.kind === 'dir' ? 0 : n.bytes.length,
    modifiedAt: n.modifiedAt,
    preview,
    editable: n.kind === 'file' && (preview === 'markdown' || preview === 'text') && n.bytes.length <= 2 * MiB,
  }
}

function mkdirs(path: string, at = now()) {
  const parts = path.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const p = parts.slice(0, i).join('/')
    if (!nodes.has(p)) nodes.set(p, { kind: 'dir', bytes: new Uint8Array(), modifiedAt: at })
  }
}

function put(path: string, content: string | Uint8Array<ArrayBuffer>, at = now()) {
  mkdirs(parentOf(path), at)
  nodes.set(path, { kind: 'file', bytes: typeof content === 'string' ? enc.encode(content) : content, modifiedAt: at })
}

function commit(path: string, who: string, content: string | null, at = now()) {
  if (!hasHistory(path)) return
  const h: Hist = history.get(path) ?? { versions: [], contents: new Map() }
  const id = (++commitSeq).toString(16).padStart(7, '0') + 'a3f9c2e1'
  h.versions.unshift({ commit: id, who, message: `${who}: ${path}`, at, deleted: content === null })
  h.contents.set(id, content)
  history.set(path, h)
}

/** Seed a file with versions, oldest first: [who, minutes ago, content]. */
function seed(path: string, versions: [string, number, string][]) {
  for (const [who, min, content] of versions) {
    put(path, content, ago(min))
    commit(path, who, content, ago(min))
  }
}

const TINY_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 118>>stream
BT /F1 20 Tf 40 240 Td (Example Energy) Tj ET
BT /F1 12 Tf 40 200 Td (November bill: 64.32) Tj ET
BT /F1 10 Tf 40 170 Td (Due 20 Dec 2026) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`

const FLOOR_PLAN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320"><rect width="480" height="320" fill="#f7f4ee"/><g fill="none" stroke="#5b544a" stroke-width="6"><rect x="30" y="30" width="420" height="260" rx="4"/><path d="M230 30v150M30 180h120M200 180h250M330 180v110"/></g><g font-family="system-ui,sans-serif" font-size="16" fill="#5b544a"><text x="70" y="110">Living</text><text x="300" y="110">Kitchen</text><text x="60" y="245">Bedroom</text><text x="230" y="245">Study</text><text x="365" y="245">Bath</text></g><circle cx="410" cy="60" r="10" fill="#c56a3f"/></svg>`

export function resetComputerMock() {
  nodes = new Map()
  history = new Map()
  commitSeq = 0
  workspaceUp = true
  screen = `\x1b[2mtmux session "owner" · mock terminal\x1b[0m\r\n${PROMPT}`
  line = ''
  for (const r of ROOTS) mkdirs(r.id, ago(60 * 24 * 3))

  seed('agents/juniper/AGENTS.md', [
    [
      'you',
      60 * 24 * 3,
      '# Juniper\n\nYou keep Sam’s days on track: calendar, deadlines and follow-ups.\n\n## How to talk\n\n- Short messages, lowercase is fine.\n- Ask before booking anything that costs money.\n',
    ],
    [
      'Juniper',
      60 * 26,
      '# Juniper\n\nYou keep Sam’s days on track: calendar, deadlines and follow-ups.\n\n## How to talk\n\n- Short messages, lowercase is fine.\n- Ask before booking anything that costs money.\n- Morning summary at 8:00 on weekdays, nothing on weekends.\n',
    ],
  ])
  seed('agents/juniper/memory/travel.md', [
    ['auto', 60 * 24 * 2, '# Travel preferences\n\n- Aisle seat\n'],
    ['Juniper', 60 * 30, '# Travel preferences\n\n- Aisle seat\n- No red-eyes\n- Trains over planes under 5 hours\n'],
    ['you', 60 * 5, '# Travel preferences\n\n- Aisle seat\n- No red-eyes\n- Trains over planes under 6 hours\n- Porto ↔ Lisbon: first class if under €40\n'],
  ])
  seed('agents/juniper/memory/finance.md', [
    [
      'Juniper',
      60 * 30,
      '# Bills and where they go\n\n| Bill | Folder |\n| --- | --- |\n| Electricity | Finance/<year> |\n| Internet | Finance/<year> |\n\nPay reminders go out 3 days before the due date.\n',
    ],
  ])
  seed('agents/otto/AGENTS.md', [['you', 60 * 24 * 3, '# Otto\n\nYou point out what needs attention and draft the replies. Never send without asking.\n']])
  seed('agents/otto/memory/people.md', [['Otto', 60 * 50, '# People\n\n- **Ana** (landlord): prefers email, replies within a day.\n- **Rui** (accountant): quarterly, needs receipts as PDF.\n']])
  seed('agents/wren/AGENTS.md', [['you', 60 * 24 * 2, '# Wren\n\nYou look things up properly and give a clear recommendation with sources.\n']])
  mkdirs('agents/wren/memory', ago(60 * 24 * 2))
  seed('shared/USER.md', [
    ['you', 60 * 24 * 3, '# About Sam\n\nLives in Lisbon.\n'],
    ['auto', 60 * 24, '# About Sam\n\nLives in Lisbon. Prefers short, lowercase messages.\n'],
  ])
  seed('shared/memory/household.md', [['Juniper', 60 * 24, '# Household\n\n- Recycling: Tuesday and Friday nights\n- Cleaner: every other Thursday, 10:00\n']])
  origins = new Map([['shared/.trash/20261204-091500-old-plan.md', 'shared/memory/old-plan.md']])
  put('shared/.trash/20261204-091500-old-plan.md', '# Old plan\n\nReplaced by household.md.\n', ago(60 * 50))
  put('agents/.trash/old-note.md', '# Old note\n\nNothing important.\n', ago(60 * 40))

  put('files/downloads/Electricity 2026-11.pdf', TINY_PDF, ago(60 * 26))
  put('files/received/floor-plan.svg', FLOOR_PLAN, ago(60 * 24))
  put('files/sent/porto-trip.md', '# Porto, 16–18 Jan\n\n1. Train 09:09 from Santa Apolónia (car 3, seat 41)\n2. Hotel near São Bento\n3. Back on the 18:52\n', ago(60 * 3))
  put('files/received/voice-note.webm', new Uint8Array(48_213), ago(60 * 2))

  put(
    'workspace/juniper/train-search/README.md',
    '# train-search\n\nScrapes the timetable and prints the cheapest seats.\n\n```sh\nuv run search.py --from Lisbon --to Porto --date 2026-01-16\n```\n',
    ago(60 * 7),
  )
  put(
    'workspace/juniper/train-search/search.py',
    'import argparse\nimport json\n\n\ndef main() -> None:\n    p = argparse.ArgumentParser()\n    p.add_argument("--from", dest="origin")\n    p.add_argument("--to")\n    p.add_argument("--date")\n    a = p.parse_args()\n    print(json.dumps({"from": a.origin, "to": a.to, "date": a.date, "cheapest": 24.9}))\n\n\nif __name__ == "__main__":\n    main()\n',
    ago(60 * 7),
  )
  put('workspace/juniper/train-search/results.json', '{\n  "from": "Lisbon",\n  "to": "Porto",\n  "date": "2026-01-16",\n  "cheapest": 24.9\n}\n', ago(60 * 6))
  put('home/Downloads/timetable-winter.csv', 'from,to,departs,price\nLisbon,Porto,09:30,24.90\n', ago(60 * 7))
  put('home/Documents/packing.md', '# Packing\n\n- Charger\n- Rain jacket\n', ago(60 * 30))
  put('workspace/wren/laptop-compare/notes.md', '# Laptops under €1500\n\n| Model | Weight | Battery |\n| --- | --- | --- |\n| A | 1.2 kg | 14 h |\n| B | 1.4 kg | 18 h |\n', ago(60 * 20))
  resetHealth()
}

function rootInfo(): FileRootInfo[] {
  return ROOTS.map((r) => ({
    ...r,
    path: r.id,
    available: !inComputer(r.id) || workspaceUp,
    detail: inComputer(r.id) && !workspaceUp ? 'It lives in the computer, which is off. Start it to see what’s there.' : null,
    trashPath: `${r.id}/.trash`,
    history: r.id === 'agents' || r.id === 'shared',
  }))
}

function listing(path: string) {
  const prefix = `${path}/`
  const entries = [...nodes.keys()]
    .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/') && !nameOf(p).startsWith('.'))
    .map(entry)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
  return { path, entries, truncated: false, writable: !isTrash(path) && path !== 'agents' }
}

/** "a.md" → "a (2).md" while taken */
function freeName(dir: string, name: string) {
  if (!nodes.has(`${dir}/${name}`)) return name
  const dot = name.lastIndexOf('.')
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let i = 2; ; i++) if (!nodes.has(`${dir}/${base} (${i})${ext}`)) return `${base} (${i})${ext}`
}

function moveTree(from: string, to: string) {
  for (const p of [...nodes.keys()].filter((k) => k === from || k.startsWith(`${from}/`))) {
    const n = nodes.get(p)!
    nodes.delete(p)
    nodes.set(to + p.slice(from.length), n)
    const h = history.get(p)
    if (h) {
      history.delete(p)
      history.set(to + p.slice(from.length), h)
    }
  }
}

/** A small line diff (LCS), shaped like `git diff` output. */
function unifiedDiff(a: string, b: string): string {
  const x = a ? a.replace(/\n$/, '').split('\n') : []
  const y = b ? b.replace(/\n$/, '').split('\n') : []
  const dp = Array.from({ length: x.length + 1 }, () => Array.from({ length: y.length + 1 }, () => 0))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: string[] = []
  let i = 0
  let j = 0
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      out.push(` ${x[i]}`)
      i++
      j++
    } else if (j < y.length && (i >= x.length || dp[i][j + 1] >= dp[i + 1][j])) out.push(`+${y[j++]}`)
    else out.push(`-${x[i++]}`)
  }
  return `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,${x.length} +1,${y.length} @@\n${out.join('\n')}\n`
}

const bad = (msg: string, status: 400 | 403 | 404 | 409 | 413 | 415 = 400) => ({ error: msg, status })

// ── Health ──────────────────────────────────────────────────────────────────

let health: ComputerHealth
let image: ComputerImageStatus

function resetHealth() {
  image = {
    current: 'igor-computer:3f9a1c2e7b4d',
    desired: 'igor-computer:8c21e0d94a17',
    previous: true,
    updateReady: true,
    waitingFor: 'an assistant is working',
    phase: 'idle',
    progress: null,
    error: null,
    notice: null,
    heldBack: null,
  }
  const extras: InstalledExtra[] = [
    { kind: 'apt', name: 'tesseract-ocr', version: '5.3.0-2', date: '2026-11-28', shadows: null, bakeInto: 'apt', baked: false },
    { kind: 'apt', name: 'gnumeric', version: '1.12.55-1', date: '2026-12-02', shadows: null, bakeInto: 'apt', baked: true },
    { kind: 'uv', name: 'yt-dlp', version: '2026.11.20', date: '2026-11-30', shadows: null, bakeInto: 'uv', baked: false },
    { kind: 'npm', name: 'svgo', version: '4.0.1', date: '2026-12-04', shadows: null, bakeInto: 'npm', baked: false },
    { kind: 'bin', name: 'claude', version: '2.4.1', date: '2026-12-05', shadows: '/usr/local/bin/claude', bakeInto: null, baked: false },
  ]
  health = {
    summary: '',
    level: 'ok',
    state: 'running',
    generatedAt: ago(0.5),
    memory: { currentBytes: 6.2 * GiB, peakBytes: 9.8 * GiB, maxBytes: 14 * GiB },
    chromeRssBytes: 1.4 * GiB,
    uptimeSeconds: 3 * 86400 + 4 * 3600,
    disks: [
      // like the real server: /config on the VM's own disk isn't listed twice
      { id: 'vm', label: 'Linux VM disk', sizeBytes: 100 * GiB, usedBytes: 59 * GiB, freeBytes: 41 * GiB, warn: false },
      { id: 'cache', label: 'Caches (safe to clear)', sizeBytes: 100 * GiB, usedBytes: 3.1 * GiB, freeBytes: 41 * GiB, warn: false },
    ],
    sessions: [
      {
        session: 'claude-a-juniper-t-juniper',
        kind: 'claude',
        agentId: 'a-juniper',
        agentName: 'Juniper',
        threadId: 't-juniper',
        threadTitle: 'Main chat',
        pid: 4121,
        ageSeconds: 6 * 60,
        rssBytes: 412 * MiB,
      },
      {
        session: 'claude-a-wren-t-wren-laptops',
        kind: 'claude',
        agentId: 'a-wren',
        agentName: 'Wren',
        threadId: 't-wren-laptops',
        threadTitle: 'Compare laptops',
        pid: 4388,
        ageSeconds: 2 * 60,
        rssBytes: 356 * MiB,
      },
    ],
    longLived: [
      { pid: 2207, user: 'abc', name: 'python3', command: 'python3 -m http.server 8080 --directory /config/workspace/wren/laptop-compare', ageSeconds: 2 * 86400 + 3 * 3600, rssBytes: 238 * MiB },
    ],
    image,
    canUpdateNow: false,
    extras: { generatedAt: ago(12), items: extras, bakeable: true },
    chores: {
      lastTidyAt: ago(60 * 24 * 3),
      lastBackupAt: ago(60 * 24 * 3),
      backups: [
        { name: 'computer-2026-12-03.tar.zst', sizeBytes: 2.3 * GiB, createdAt: ago(60 * 24 * 3) },
        { name: 'computer-2026-11-26.tar.zst', sizeBytes: 2.2 * GiB, createdAt: ago(60 * 24 * 10) },
        { name: 'computer-2026-11-19.tar.zst', sizeBytes: 2.0 * GiB, createdAt: ago(60 * 24 * 17) },
      ],
      lastError: null,
    },
  }
}

function currentHealth(): ComputerHealth {
  if (!workspaceUp)
    return {
      ...health,
      summary: 'Not running',
      level: 'down',
      state: 'stopped',
      generatedAt: null,
      memory: null,
      chromeRssBytes: null,
      uptimeSeconds: null,
      disks: [],
      sessions: [],
      longLived: [],
      canUpdateNow: false,
      extras: { ...health.extras, items: [], generatedAt: null },
    }
  const free = health.disks.find((d) => d.id === 'vm')?.freeBytes ?? 0
  const m = health.memory!
  const update = image.phase !== 'idle' ? 'updating' : image.updateReady ? 'update ready' : 'up to date'
  health.canUpdateNow = image.updateReady && health.sessions.length === 0
  image.waitingFor = image.updateReady && health.sessions.length ? 'an assistant is working' : null
  health.summary = `Healthy · ${(m.currentBytes / GiB).toFixed(1)} of ${Math.round(m.maxBytes! / GiB)} GB memory · ${Math.round(free / GiB)} GB free · ${update}`
  health.generatedAt = ago(0.5)
  return health
}

// ── What it sees ────────────────────────────────────────────────────────────

function sees(agentId: string, name: string): AgentSees {
  const folder = name.toLowerCase()
  const memoryIndex = [...nodes.keys()]
    .filter((p) => (p.startsWith(`agents/${folder}/memory/`) || p.startsWith('shared/')) && !isTrash(p) && nodes.get(p)!.kind === 'file')
    .map((p) => {
      const text = dec.decode(nodes.get(p)!.bytes)
      return `- ${HOME}/${p}: ${text.match(/^#\s+(.+)$/m)?.[1] ?? nameOf(p)}`
    })
    .join('\n')
  const tools: AgentSees['tools'] = [
    ...['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite'].map((t) => ({
      name: t,
      label: t,
      origin: 'native',
      effect: (/^(Edit|Write|Bash)$/.test(t) ? 'write' : 'read') as 'read' | 'write',
    })),
    { name: 'mcp__igor__send_to_user', label: 'Send to you', origin: 'igor', effect: 'read' },
    { name: 'mcp__igor__remember', label: 'Remember', origin: 'igor', effect: 'write' },
    { name: 'mcp__igor__recall', label: 'Search memory and past messages', origin: 'igor', effect: 'read' },
    { name: 'mcp__igor__schedule', label: 'Schedule a task', origin: 'igor', effect: 'write' },
    { name: 'mcp__igor__computer_request_human', label: 'Ask for your hands', origin: 'computer', effect: 'read' },
    { name: 'mcp__mail__mail_query', label: 'Search mail', origin: 'mail', effect: 'read' },
    { name: 'mcp__mail__mail_send', label: 'Send an email', origin: 'mail', effect: 'external' },
    { name: 'mcp__calendar__calendar_list_events', label: 'List events', origin: 'calendar', effect: 'read' },
    { name: 'mcp__calendar__calendar_delete_event', label: 'Delete an event', origin: 'calendar', effect: 'destructive' },
    { name: 'mcp__banking__pay', label: 'Make a payment', origin: 'banking', effect: 'money' },
  ]
  return {
    systemPrompt:
      agentId === 'a-wren'
        ? null
        : `You are ${name}, one of Sam's personal assistants in igor.\n\n# Who you are\n\n${dec.decode(nodes.get(`agents/${folder}/AGENTS.md`)?.bytes ?? new Uint8Array())}\n# About Sam\n\n${dec.decode(nodes.get('shared/USER.md')?.bytes ?? new Uint8Array())}\n# Your computer\n\nYou run inside a Linux computer of your own. Your files are at ${HOME}/agents/${folder}. Work in /config/workspace/${folder}; things Sam should see go in ${HOME}/files.\nRead /opt/igor/runtime/guide.md before installing anything.\n\n# Memory\n\n${memoryIndex}\n\n# Asking first\n\nAsk before spending money or deleting things. Ask before writing to people unless Sam just asked for it.\n`,
    openedAt: agentId === 'a-wren' ? null : ago(agentId === 'a-juniper' ? 6 : 95),
    brain: 'claude',
    model: agentId === 'a-otto' ? 'claude-sonnet-5-5' : 'claude-opus-5-5',
    tools,
    memoryIndex,
  }
}

// ── Routes ──────────────────────────────────────────────────────────────────

export function registerComputerMock(app: Hono, agentName: (id: string) => string | null, onChange: () => void) {
  const fail = (c: { json: (b: unknown, s: number) => Response }, e: { error: string; status: number }) => c.json({ error: e.error }, e.status)

  app.get('/api/computer/health', (c) => c.json(currentHealth()))
  app.post('/api/computer/update', (c) => {
    if (!image.updateReady) return c.json({ error: 'There is no update to apply.' }, 409)
    if (health.sessions.length) return c.json({ error: 'Wait until the assistants are done: an assistant is working.' }, 409)
    Object.assign(image, { current: image.desired, updateReady: false, previous: true, waitingFor: null })
    onChange()
    return c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: null, image })
  })
  app.post('/api/computer/sessions/:session/stop', (c) => {
    health.sessions = health.sessions.filter((s) => s.session !== c.req.param('session'))
    return c.json({ ok: true })
  })
  app.post('/api/computer/processes/:pid/stop', (c) => {
    const pid = Number(c.req.param('pid'))
    if (!health.longLived.some((p) => p.pid === pid)) return c.json({ error: 'That process already stopped.' }, 404)
    health.longLived = health.longLived.filter((p) => p.pid !== pid)
    return c.json({ ok: true })
  })
  app.post('/api/computer/caches/clear', async (c) => {
    await new Promise((r) => setTimeout(r, 900))
    const cache = health.disks.find((d) => d.id === 'cache')!
    const freed = cache.usedBytes
    cache.usedBytes = 0
    for (const d of health.disks) if (d.id !== 'vm') d.freeBytes += freed
    return c.json({ freedBytes: freed })
  })
  app.post('/api/computer/extras/bake', async (c) => {
    const { kind, name } = (await c.req.json()) as { kind: InstalledExtra['kind']; name: string }
    const x = health.extras.items.find((i) => i.kind === kind && i.name === name)
    if (!x || !x.bakeInto) return c.json({ error: "A loose program can't be baked into the image." }, 400)
    x.baked = true
    const out: BakeResult = {
      file: `computer/packages/${x.bakeInto}.txt`,
      line: name,
      note: `Added ${name} to computer/packages/${x.bakeInto}.txt. The image rebuilds on this Mac in the background and switches over when nothing is running.`,
    }
    return c.json(out)
  })

  app.get('/api/computer/files/roots', (c) => c.json(rootInfo()))
  app.get('/api/computer/files', (c) => {
    const path = c.req.query('path') ?? ''
    if (!path) return c.json({ path: '', entries: ROOTS.map((r) => entry(r.id)), truncated: false, writable: false })
    if (inComputer(rootOf(path)) && !workspaceUp) return fail(c, bad('The computer is off.', 409))
    const n = nodes.get(path)
    if (!n || n.kind !== 'dir') return fail(c, bad("That folder doesn't exist.", 404))
    return c.json(listing(path))
  })
  app.get('/api/computer/files/content', (c) => {
    const path = c.req.query('path') ?? ''
    const n = nodes.get(path)
    if (!n || n.kind !== 'file') return fail(c, bad("That file doesn't exist.", 404))
    const e = entry(path)
    if (e.preview !== 'markdown' && e.preview !== 'text') return fail(c, bad("That isn't a text file.", 415))
    return c.json({ entry: e, content: dec.decode(n.bytes) })
  })
  app.put('/api/computer/files/content', async (c) => {
    const { path, content, expectedModifiedAt } = (await c.req.json()) as { path: string; content: string; expectedModifiedAt?: string }
    const n = nodes.get(path)
    if (n && expectedModifiedAt && n.modifiedAt !== expectedModifiedAt) return fail(c, bad('It changed since you opened it.', 409))
    put(path, content)
    commit(path, 'you', content)
    onChange()
    return c.json(entry(path))
  })
  app.get('/api/computer/files/raw', (c) => {
    const path = c.req.query('path') ?? ''
    const n = nodes.get(path)
    if (!n) return fail(c, bad("That doesn't exist.", 404))
    const download = c.req.query('download') === '1'
    if (n.kind === 'dir') {
      return new Response(`(mock) a .tar.gz of ${path} would download here\n`, {
        headers: { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${nameOf(path)}.tar.gz"` },
      })
    }
    const headers: Record<string, string> = { 'content-type': mimeOf(nameOf(path)), 'x-content-type-options': 'nosniff' }
    if (download) headers['content-disposition'] = `attachment; filename="${encodeURIComponent(nameOf(path))}"`
    if (mimeOf(nameOf(path)) === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    return new Response(n.bytes, { headers })
  })
  app.post('/api/computer/files/upload', async (c) => {
    const dir = c.req.query('path') ?? ''
    if (!nodes.get(dir) || nodes.get(dir)!.kind !== 'dir') return fail(c, bad("That folder doesn't exist.", 404))
    const body = await c.req.parseBody({ all: true })
    const list = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File)
    const out: FileEntry[] = []
    for (const f of list) {
      if (f.size > 25 * MiB) return fail(c, bad(`${f.name} is over 25 MB.`, 413))
      const name = freeName(dir, f.name)
      put(`${dir}/${name}`, new Uint8Array(await f.arrayBuffer()))
      commit(`${dir}/${name}`, 'you', previewOf(name) === 'markdown' || previewOf(name) === 'text' ? dec.decode(nodes.get(`${dir}/${name}`)!.bytes) : '')
      out.push(entry(`${dir}/${name}`))
    }
    onChange()
    return c.json(out)
  })
  app.post('/api/computer/files', async (c) => {
    const { path, kind } = (await c.req.json()) as { path: string; kind: 'file' | 'dir' }
    if (nodes.has(path)) return fail(c, bad('Something with that name is already there.', 409))
    if (!nodes.get(parentOf(path))) return fail(c, bad("That folder doesn't exist.", 404))
    if (kind === 'dir') mkdirs(path)
    else {
      const content = previewOf(nameOf(path)) === 'markdown' ? `# ${nameOf(path).replace(/\.md$/i, '')}\n\n` : ''
      put(path, content)
      commit(path, 'you', content)
    }
    return c.json(entry(path), 201)
  })
  app.post('/api/computer/files/rename', async (c) => {
    const { from, to } = (await c.req.json()) as { from: string; to: string }
    if (!nodes.has(from)) return fail(c, bad("That doesn't exist anymore.", 404))
    if (nodes.has(to)) return fail(c, bad('Something with that name is already there.', 409))
    if (rootOf(from) !== rootOf(to)) return fail(c, bad('Moving between roots is not allowed.'))
    moveTree(from, to)
    nodes.get(to)!.modifiedAt = now()
    return c.json(entry(to))
  })
  app.delete('/api/computer/files', (c) => {
    const path = c.req.query('path') ?? ''
    if (!nodes.has(path) || !path.includes('/')) return fail(c, bad("That doesn't exist anymore.", 404))
    if (isTrash(path)) {
      for (const k of nodes.keys()) if (k === path || k.startsWith(`${path}/`)) nodes.delete(k)
      origins.delete(path)
      return c.json({ ok: true, trashedTo: '' })
    }
    const trash = `${rootOf(path)}/.trash`
    mkdirs(trash)
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const to = `${trash}/${freeName(trash, `${stamp}-${nameOf(path)}`)}`
    const wasFile = nodes.get(path)!.kind === 'file'
    moveTree(path, to)
    origins.set(to, path)
    if (wasFile) commit(path, 'you', null)
    onChange()
    return c.json({ ok: true, trashedTo: to })
  })
  app.post('/api/computer/files/restore', async (c) => {
    const { path } = (await c.req.json()) as { path: string }
    if (!nodes.has(path) || !isTrash(path)) return fail(c, bad("That isn't in the trash.", 400))
    let dest = origins.get(path) ?? `${rootOf(path)}/${nameOf(path).replace(/^\d{8}-\d{6}-/, '')}`
    if (!nodes.has(parentOf(dest))) mkdirs(parentOf(dest))
    dest = `${parentOf(dest)}/${freeName(parentOf(dest), nameOf(dest))}`
    moveTree(path, dest)
    origins.delete(path)
    onChange()
    return c.json(entry(dest))
  })
  app.post('/api/computer/files/trash/empty', async (c) => {
    const { root } = (await c.req.json()) as { root: FileRoot }
    const prefix = `${root}/.trash/`
    for (const k of nodes.keys()) if (k.startsWith(prefix)) nodes.delete(k)
    return c.json({ ok: true })
  })
  app.get('/api/computer/files/history', (c) => {
    const path = c.req.query('path') ?? ''
    if (!hasHistory(path)) return c.json({ available: false, versions: [] })
    return c.json({ available: true, versions: history.get(path)?.versions ?? [] })
  })
  app.get('/api/computer/files/diff', (c) => {
    const path = c.req.query('path') ?? ''
    const id = c.req.query('commit') ?? ''
    const h = history.get(path)
    const i = h?.versions.findIndex((v) => v.commit === id) ?? -1
    if (!h || i < 0) return fail(c, bad('That version is gone.', 404))
    const after = h.contents.get(id) ?? ''
    const before = i + 1 < h.versions.length ? (h.contents.get(h.versions[i + 1].commit) ?? '') : ''
    return c.json({ patch: unifiedDiff(before, after) })
  })
  app.post('/api/computer/files/revert', async (c) => {
    const { path, commit: id } = (await c.req.json()) as { path: string; commit: string }
    const content = history.get(path)?.contents.get(id)
    if (content == null) return fail(c, bad('That version is gone.', 404))
    put(path, content)
    commit(path, 'you', content)
    onChange()
    return c.json(entry(path))
  })

  app.get('/api/agents/:id/sees', (c) => {
    const name = agentName(c.req.param('id'))
    if (!name) return c.json({ error: 'No such assistant.' }, 404)
    return c.json(sees(c.req.param('id'), name))
  })
}

export function mockImageStatus(): ComputerImageStatus {
  currentHealth()
  return image
}

// ── Terminal ────────────────────────────────────────────────────────────────

/** The fake tmux session: its screen is replayed to whoever attaches. */
let screen = ''
let line = ''
/** `sleep` goes on until its time is over, or ^C */
let sleeping: ReturnType<typeof setTimeout> | null = null
const PROMPT = '\x1b[32mabc@igor\x1b[0m:\x1b[34m~\x1b[0m$ '
const clients = new Set<WebSocket>()

function out(s: string) {
  screen = (screen + s).slice(-20_000)
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(enc.encode(s))
}

function runLine(cmd: string): string {
  const c = cmd.trim()
  if (!c) return ''
  if (c === 'clear') {
    screen = ''
    return '\x1b[2J\x1b[H'
  }
  if (c === 'ls') return 'workspace  scratch  Downloads\r\n'
  if (c === 'pwd') return '/config\r\n'
  if (c === 'whoami') return 'abc\r\n'
  if (c === 'uptime') return ' 14:02:11 up 3 days,  4:12,  0 users,  load average: 0.42, 0.38, 0.35\r\n'
  if (c.startsWith('echo ')) return `${c.slice(5)}\r\n`
  if (c === 'free -h') return '               total        used        free      shared  buff/cache   available\r\nMem:            14Gi       6.2Gi       3.1Gi       180Mi       4.7Gi       7.8Gi\r\n'
  return `${c.split(' ')[0]}: this is the mock terminal (try ls, pwd, whoami, uptime, free -h, echo, sleep, clear)\r\n`
}

function onInput(data: string) {
  for (const ch of data) {
    if (sleeping) {
      if (ch !== '\x03') continue
      clearTimeout(sleeping)
      sleeping = null
      out(`^C\r\n${PROMPT}`)
    } else if (ch === '\r') {
      const cmd = line
      line = ''
      const seconds = cmd.match(/^\s*sleep (\d+)\s*$/)?.[1]
      if (!seconds) {
        out(`\r\n${runLine(cmd)}${PROMPT}`)
        continue
      }
      out('\r\n')
      sleeping = setTimeout(
        () => {
          sleeping = null
          out(PROMPT)
        },
        Number(seconds) * 1000,
      )
    } else if (ch === '\x7f') {
      if (line) {
        line = line.slice(0, -1)
        out('\b \b')
      }
    } else if (ch === '\x03') {
      line = ''
      out(`^C\r\n${PROMPT}`)
    } else if (ch === '\x0c') {
      screen = ''
      out(`\x1b[2J\x1b[H${PROMPT}${line}`)
    } else if (ch >= ' ' && ch !== '\x1b') {
      line += ch
      out(ch)
    }
  }
}

export function attachMockTerminal(server: Server) {
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url?.startsWith('/api/computer/terminal')) return
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws)
      const send = (m: TerminalServerMessage) => ws.send(JSON.stringify(m))
      send({ type: 'ready', session: 'owner' })
      ws.send(enc.encode(screen))
      ws.on('message', (raw, isBinary) => {
        if (isBinary) return
        let m: TerminalClientMessage
        try {
          m = JSON.parse(raw.toString()) as TerminalClientMessage
        } catch {
          return
        }
        if (m.type === 'input') onInput(m.data)
        else if (m.type === 'ping') send({ type: 'pong' })
      })
      ws.on('close', () => clients.delete(ws))
    })
  })
}
