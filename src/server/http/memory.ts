// Memory files for the web app: USER.md, shared/memory/*.md and agents/<slug>/memory/*.md.
import fs from 'node:fs'
import path from 'node:path'
import type { Agent, MemoryFile } from '@shared/types'
import { paths } from '../config'
import { agentFolder } from '../agents/folder'

const MAX_MEMORY_FILE = 512 * 1024

const ALLOWED = [/^shared\/USER\.md$/, /^shared\/memory\/(?:[\w .-]+\/){0,3}[\w .-]+\.md$/, /^agents\/[a-z0-9-]+\/memory\/(?:[\w .-]+\/){0,3}[\w .-]+\.md$/]

export class MemoryPathError extends Error {}

/** Absolute path for a memory path, or throws when it isn't a memory file. */
export function resolveMemoryPath(rel: string): string {
  const clean = path.posix.normalize(String(rel ?? '').replace(/\\/g, '/')).replace(/^\.\/+/, '')
  if (!clean || clean.startsWith('/') || clean.split('/').some((p) => p === '..' || p.startsWith('.')) || !ALLOWED.some((r) => r.test(clean)))
    throw new MemoryPathError('That is not a memory file.')
  const abs = path.resolve(paths.home, clean)
  if (!abs.startsWith(paths.home + path.sep)) throw new MemoryPathError('That is not a memory file.')
  // a symlink must not lead outside igor's home
  try {
    const real = fs.realpathSync(abs)
    if (!real.startsWith(fs.realpathSync(paths.home) + path.sep)) throw new MemoryPathError('That is not a memory file.')
  } catch (e) {
    if (e instanceof MemoryPathError) throw e
  }
  return abs
}

function titleOf(text: string, fallback: string): string {
  for (const raw of text.split('\n')) {
    const line = raw.replace(/<!--.*?-->/g, '').trim()
    if (!line || line === '---') continue
    return line.replace(/^#+\s*/, '').slice(0, 100)
  }
  return fallback
}

function info(abs: string, scope: 'shared' | 'agent'): MemoryFile | null {
  try {
    const st = fs.statSync(abs)
    if (!st.isFile()) return null
    const head = fs.readFileSync(abs, 'utf8').slice(0, 2000)
    return {
      path: path.relative(paths.home, abs).split(path.sep).join('/'),
      scope,
      title: titleOf(head, path.basename(abs, '.md')),
      size: st.size,
      updatedAt: st.mtime.toISOString(),
    }
  } catch {
    return null
  }
}

function walk(dir: string, out: string[], depth = 0) {
  if (depth > 3) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out, depth + 1)
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p)
  }
}

export function listMemory(agent: Agent | null): MemoryFile[] {
  const out: MemoryFile[] = []
  const user = info(path.join(paths.shared, 'USER.md'), 'shared')
  if (user) out.push(user)
  const shared: string[] = []
  walk(path.join(paths.shared, 'memory'), shared)
  for (const f of shared.sort()) {
    const i = info(f, 'shared')
    if (i) out.push(i)
  }
  if (agent) {
    const mine: string[] = []
    walk(path.join(paths.agents, agentFolder(agent), 'memory'), mine)
    for (const f of mine.sort()) {
      const i = info(f, 'agent')
      if (i) out.push(i)
    }
  }
  return out
}

export function readMemory(rel: string): string | null {
  const abs = resolveMemoryPath(rel)
  try {
    return fs.readFileSync(abs, 'utf8')
  } catch {
    return null
  }
}

export function writeMemory(rel: string, content: string): MemoryFile {
  const abs = resolveMemoryPath(rel)
  if (Buffer.byteLength(content) > MAX_MEMORY_FILE) throw new MemoryPathError('That note is too long (512 KB max).')
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.${process.pid}.tmp`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, abs)
  return info(abs, rel.startsWith('agents/') ? 'agent' : 'shared')!
}

export function deleteMemory(rel: string): boolean {
  const abs = resolveMemoryPath(rel)
  if (!fs.existsSync(abs)) return false
  fs.rmSync(abs)
  return true
}
