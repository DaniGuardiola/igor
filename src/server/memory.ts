// Memory files: plain markdown notes people can read and edit.
//
//   ~/.igor/shared/USER.md, ~/.igor/shared/memory/*.md   shared by every agent
//   ~/.igor/agents/<slug>/memory/*.md                    one agent's own notes
//
// Paths are always relative to IGOR_HOME ("shared/USER.md", "agents/helper/memory/travel.md") and are
// checked so nothing outside those folders can be read or written (no "..", no absolute paths, no
// symlinks pointing out).
import fs from 'node:fs'
import path from 'node:path'
import type { Agent, MemoryFile } from '@shared/types'
import { paths } from './config'
import { agentFolder } from './agents/folder'

const MAX_FILE_BYTES = 256 * 1024
const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*$/u

export class MemoryPathError extends Error {}

/** Root that memory paths are relative to (IGOR_HOME). Overridable for tests. */
let root = paths.home
export function setMemoryRoot(dir: string) {
  root = dir
}

/** The two folders an agent's memory may live in, relative to the root. */
export function memoryDirs(agent: Pick<Agent, 'slug'> & { id?: string }) {
  return { shared: 'shared', agent: `agents/${agentFolder(agent)}/memory` }
}

/**
 * Validates a memory path and returns it normalized (posix, relative) plus its absolute location.
 * Allowed: `shared/**.md` and `agents/<slug>/memory/**.md`.
 */
export function resolveMemoryPath(rel: string): { rel: string; abs: string; scope: 'shared' | 'agent'; slug: string | null } {
  if (typeof rel !== 'string' || !rel.trim()) throw new MemoryPathError('Memory path is empty.')
  if (rel.includes('\0') || rel.includes('\\')) throw new MemoryPathError('Memory path has invalid characters.')
  if (path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new MemoryPathError('Memory paths are relative, like "shared/USER.md".')
  const parts = rel.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.some((p) => p === '..')) throw new MemoryPathError('Memory path may not contain "..".')
  const norm = parts.join('/')
  if (!norm.toLowerCase().endsWith('.md')) throw new MemoryPathError('Memory files are markdown (.md).')
  for (const p of parts) if (!NAME.test(p)) throw new MemoryPathError(`Invalid name in memory path: "${p}".`)

  let scope: 'shared' | 'agent'
  let slug: string | null = null
  if (parts[0] === 'shared' && parts.length >= 2) {
    scope = 'shared'
  } else if (parts[0] === 'agents' && parts.length >= 4 && parts[2] === 'memory') {
    scope = 'agent'
    slug = parts[1]
  } else {
    throw new MemoryPathError('Memory lives in "shared/…" or "agents/<slug>/memory/…".')
  }

  const abs = path.join(root, ...parts)
  // Symlinks must not lead outside the memory root.
  if (!isConfined(root, abs)) throw new MemoryPathError("Memory path points outside igor's folder.")
  return { rel: norm, abs, scope, slug }
}

/**
 * `abs` (which may not exist yet) stays inside `dir` once symlinks are followed: its nearest existing
 * ancestor (itself, when it exists) resolves to `dir` or below. Shared by the Files panel.
 */
export function isConfined(dir: string, abs: string): boolean {
  const realRoot = safeRealpath(dir) ?? dir
  let probe = abs
  while (!fs.existsSync(probe) && probe.startsWith(dir) && probe !== dir) probe = path.dirname(probe)
  const realProbe = safeRealpath(probe) ?? probe
  return realProbe === realRoot || realProbe.startsWith(realRoot + path.sep)
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p)
  } catch {
    return null
  }
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** One note for a list. With `words`, only when they are all in it, and then with the line that has the first of them. */
function info(rel: string, abs: string, scope: 'shared' | 'agent', words: string[] = []): MemoryFile | null {
  const st = fs.statSync(abs)
  const text = fs.readFileSync(abs, 'utf8')
  const title =
    text
      .match(/^\s*#{1,6}\s+(.+)$/m)?.[1]
      .trim()
      .slice(0, 120) ?? path.posix.basename(rel).replace(/\.md$/i, '')
  const all = plain(`${title}\n${text}`)
  if (!words.every((w) => all.includes(w))) return null
  const lines = text
    .split('\n')
    .filter((l) => !/^\s*#+\s/.test(l))
    .map((l) => l.replace(/^\s*([-*+>]\s+)?/, '').trim())
    .filter(Boolean)
  const line = (words.length && lines.find((l) => plain(l).includes(words[0]!))) || lines[0] || ''
  return { path: rel, scope, title, line: line.slice(0, 200), size: st.size, updatedAt: st.mtime.toISOString() }
}

function walk(relDir: string, scope: 'shared' | 'agent', words: string[], out: MemoryFile[], depth = 0) {
  if (depth > 4) return
  const absDir = path.join(root, relDir)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const rel = `${relDir}/${e.name}`
    if (e.isDirectory()) walk(rel, scope, words, out, depth + 1)
    else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      try {
        const note = info(rel, path.join(root, rel), scope, words)
        if (note) out.push(note)
      } catch {}
    }
  }
}

/** Shared memory + the agent's own notes (null: only what's shared), shared first, then by path. `query`: the ones with all its words in them. */
export function listMemory(agent: (Pick<Agent, 'slug'> & { id?: string }) | null, query = ''): MemoryFile[] {
  const words = plain(query).split(/\s+/).filter(Boolean)
  const shared: MemoryFile[] = []
  const own: MemoryFile[] = []
  walk('shared', 'shared', words, shared)
  if (agent) walk(memoryDirs(agent).agent, 'agent', words, own)
  const byPath = (a: MemoryFile, b: MemoryFile) => a.path.localeCompare(b.path)
  return [...shared.sort(byPath), ...own.sort(byPath)]
}

/** Contents of a memory file. Throws MemoryPathError for bad paths, ENOENT-ish Error when missing. */
export function readMemory(rel: string): string {
  const { abs } = resolveMemoryPath(rel)
  if (!fs.existsSync(abs)) throw new MemoryPathError(`No memory file "${rel}".`)
  return fs.readFileSync(abs, 'utf8')
}

/** Writes (creates or replaces) a memory file atomically. */
export function writeMemory(rel: string, content: string): MemoryFile {
  const r = resolveMemoryPath(rel)
  if (typeof content !== 'string') throw new MemoryPathError('Memory content must be text.')
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new MemoryPathError('Memory file is too large (max 256 KB). Split it into topics.')
  fs.mkdirSync(path.dirname(r.abs), { recursive: true })
  const tmp = `${r.abs}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, content.endsWith('\n') || content === '' ? content : content + '\n')
  fs.renameSync(tmp, r.abs)
  return info(r.rel, r.abs, r.scope)!
}

/** "Café in Porto" → "cafe-in-porto", in any alphabet */
const fileName = (title: string) =>
  [
    ...title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^[-\p{M}]+|-+$/gu, ''),
  ]
    .slice(0, 48)
    .join('')
    .replace(/-$/, '') || 'note'

/** A new note with that title, in a file of its own: never one that is there already. */
export function createMemory(dir: string, title: string, text = ''): MemoryFile {
  const heading = title.replace(/\s+/g, ' ').trim()
  for (let i = 1; ; i++) {
    const rel = `${dir}/${fileName(heading)}${i > 1 ? `-${i}` : ''}.md`
    if (!memoryExists(rel)) return writeMemory(rel, `# ${heading}\n\n${text}`)
  }
}

export function deleteMemory(rel: string): void {
  const { abs } = resolveMemoryPath(rel)
  if (!fs.existsSync(abs)) throw new MemoryPathError(`No memory file "${rel}".`)
  fs.unlinkSync(abs)
}

export function memoryExists(rel: string): boolean {
  try {
    return fs.existsSync(resolveMemoryPath(rel).abs)
  } catch {
    return false
  }
}

// ── editing helpers used by the remember/forget tools ───────────────────────

/** Replace the body under a heading (until the next heading of the same or higher level), or add it. */
export function replaceSection(doc: string, heading: string, body: string): string {
  const want = heading
    .replace(/^#+\s*/, '')
    .trim()
    .toLowerCase()
  const lines = doc.split('\n')
  let start = -1
  let level = 2
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.*)$/)
    if (m && m[2].trim().toLowerCase() === want) {
      start = i
      level = m[1].length
      break
    }
  }
  const cleanBody = body.replace(/\s+$/, '')
  if (start === -1) {
    const base = doc.replace(/\s+$/, '')
    return `${base}${base ? '\n\n' : ''}## ${heading.replace(/^#+\s*/, '').trim()}\n\n${cleanBody}\n`
  }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+/)
    if (m && m[1].length <= level) {
      end = i
      break
    }
  }
  const before = lines.slice(0, start + 1)
  const after = lines.slice(end)
  const out = [...before, '', cleanBody, ...(after.length ? ['', ...after] : [])].join('\n')
  return out.replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n')
}

/** Remove every line containing `text` (case-insensitive). Returns the new doc and how many lines went. */
export function removeLines(doc: string, text: string): { doc: string; removed: number } {
  const needle = text.trim().toLowerCase()
  if (!needle) return { doc, removed: 0 }
  const lines = doc.split('\n')
  const kept = lines.filter((l) => !l.toLowerCase().includes(needle))
  return { doc: kept.join('\n'), removed: lines.length - kept.length }
}

/** Simple term search over an agent's memory files. Returns matching lines with their file. */
export function searchMemory(agent: Pick<Agent, 'slug'> & { id?: string }, query: string, limit = 12): { path: string; line: string; score: number }[] {
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}@.+-]+/u)
    .filter((t) => t.length >= 2)
  if (!terms.length) return []
  const hits: { path: string; line: string; score: number }[] = []
  for (const f of listMemory(agent)) {
    let content: string
    try {
      content = readMemory(f.path)
    } catch {
      continue
    }
    const lines = content.split('\n')
    let heading = ''
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) continue
      if (line.startsWith('#')) heading = line.replace(/^#+\s*/, '')
      const low = line.toLowerCase()
      const ctx = (heading + ' ' + f.title).toLowerCase()
      let score = 0
      for (const t of terms) {
        if (low.includes(t)) score += 2
        else if (ctx.includes(t)) score += 0.5
      }
      if (score >= 2) hits.push({ path: f.path, line: line.slice(0, 300), score })
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}
