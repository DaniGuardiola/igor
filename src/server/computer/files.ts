// The Files panel: one tree over igor's folders and the computer's workspaces.
//
//   agents/…     <igor home>/agents      (each assistant's AGENTS.md, memory/, …)   on the Mac
//   shared/…     <igor home>/shared      (USER.md, shared memory)                    on the Mac
//   files/…      <igor home>/files       (files sent and received, downloads)        on the Mac
//   workspace/…  /config/workspace       (the assistants' working folders)           in the computer
//   home/…       /config                 (the computer's home: Desktop, Downloads…)  in the computer
//
// agents/, shared/ and files/ are the same absolute paths inside the computer, so a path means the
// same file everywhere; igor reads and writes them directly. The computer's folders are reached through
// computer/runtime/igor-files with one bounded exec per operation (it resolves symlinks again).
// Every path is checked here first: no "..", no absolute paths, no odd characters, and once symlinks
// are followed it must still be inside its root (shared-folders.ts). Deleting moves to the root's
// .trash folder. Writes are atomic (a temp file in the same folder, then rename).
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { FILE_TEXT_MAX_BYTES, FILE_UPLOAD_MAX_BYTES } from '@shared/api'
import type { FileContent, FileEntry, FileListing, FilePreview, FileRoot, FileRootInfo } from '@shared/types'
import { paths } from '../config'
import { chatFiles, filesMoved, typeOf, type ChatFile } from '../files'
import { realPathIn } from '../shared-folders'
import { IGOR_RUN, RUNTIME_MOUNT, WORKSPACE, type RunResult } from './docker'

export class FileOpError extends Error {
  constructor(
    public status: 400 | 403 | 404 | 409 | 413 | 415 | 503,
    message: string,
  ) {
    super(message)
  }
}

export const ROOT_IDS: FileRoot[] = ['agents', 'shared', 'files', 'workspace', 'home']
const LABELS: Record<FileRoot, string> = { agents: 'Assistants', shared: 'Shared', files: 'Files', workspace: 'Workspaces', home: 'Computer home' }
/** the roots that live in the computer, and their folders there */
const COMPUTER_DIRS = { workspace: WORKSPACE, home: '/config' } as const
type ComputerRoot = keyof typeof COMPUTER_DIRS
type HostRoot = Exclude<FileRoot, ComputerRoot>
const inComputer = (root: FileRoot): root is ComputerRoot => root in COMPUTER_DIRS
/** in the home folder but not files of anyone's: Chrome's profile (logins), the desktop stream's keys, and Workspaces (its own root) */
const HOME_HIDDEN = new Set(['chrome', 'ssl', 'workspace'])
export const TRASH = '.trash'
/** inside a trash: one small file per trashed entry holding where it was (for "Put back") */
const ORIGINS = '.origin'
/** "20261206-150512-" before a trashed name */
const STAMP_RE = /^\d{8}-\d{6}-(?:\d+-)?/
const MAX_ENTRIES = 2000
export const IGOR_FILES = `${RUNTIME_MOUNT}/igor-files`

/** host folder of a host root */
export function hostRootDir(root: HostRoot): string {
  return root === 'agents' ? paths.agents : root === 'shared' ? paths.shared : paths.files
}

// ── paths ────────────────────────────────────────────────────────────────────

export interface TreePath {
  root: FileRoot
  /** components below the root */
  parts: string[]
  /** normalized tree path ("shared/USER.md") */
  path: string
  /** inside the root's trash */
  inTrash: boolean
}

/** a name that can be read (anything a folder may hold, but never "." / ".." / separators / control chars) */
function readableName(p: string): boolean {
  return p.length > 0 && Buffer.byteLength(p) <= 255 && p !== '.' && p !== '..' && !/[\u0000-\u001f\u007f/\\]/.test(p)
}

/**
 * A name the owner may give something (new file, folder, rename, upload): readable, no leading dot
 * (hidden files are the assistants' and igor's), no leading/trailing spaces.
 */
export function checkNewName(name: string): string {
  const n = String(name ?? '').normalize('NFC')
  if (!readableName(n)) throw new FileOpError(400, 'That name has characters a file name cannot have.')
  if (n.startsWith('.')) throw new FileOpError(400, 'Names can’t start with a dot.')
  if (n !== n.trim()) throw new FileOpError(400, 'Names can’t start or end with a space.')
  return n
}

/** Parses and checks a tree path. Hidden components are refused except the root's own .trash. */
export function parseTreePath(raw: string): TreePath {
  if (typeof raw !== 'string') throw new FileOpError(400, 'Path is missing.')
  if (raw.includes('\0') || raw.includes('\\')) throw new FileOpError(400, 'Path has invalid characters.')
  if (raw.startsWith('/')) throw new FileOpError(400, 'Paths are relative to a root, like "shared/USER.md".')
  const all = raw.split('/').filter((p) => p !== '' && p !== '.')
  if (!all.length) throw new FileOpError(400, 'Path is missing.')
  if (all.some((p) => p === '..')) throw new FileOpError(400, 'Path may not contain "..".')
  const root = all[0] as FileRoot
  if (!ROOT_IDS.includes(root)) throw new FileOpError(404, `No such folder "${all[0]}".`)
  const parts = all.slice(1)
  for (const [i, p] of parts.entries()) {
    if (!readableName(p)) throw new FileOpError(400, 'Path has invalid characters.')
    if ((p.startsWith('.') && !(i === 0 && p === TRASH)) || (root === 'home' && i === 0 && HOME_HIDDEN.has(p))) throw new FileOpError(404, 'Hidden files are not shown here.')
  }
  return { root, parts, path: [root, ...parts].join('/'), inTrash: parts[0] === TRASH }
}

const join = (t: TreePath, name: string): TreePath => ({ ...t, parts: [...t.parts, name], path: `${t.path}/${name}`, inTrash: t.inTrash || (!t.parts.length && name === TRASH) })
const parentOf = (t: TreePath): TreePath => ({ ...t, parts: t.parts.slice(0, -1), path: [t.root, ...t.parts.slice(0, -1)].join('/'), inTrash: t.parts.length >= 2 && t.parts[0] === TRASH })

/** May things be created, renamed or deleted in this folder? */
export function folderWritable(t: TreePath): boolean {
  if (t.inTrash) return false
  // assistants' folders are made by igor (one per assistant), not here
  if (t.root === 'agents' && t.parts.length === 0) return false
  return true
}

/** May this entry itself be renamed or deleted? */
function entryMovable(t: TreePath): boolean {
  if (!t.parts.length) return false
  if (t.root === 'agents' && t.parts.length === 1) return false
  if (t.parts.length === 1 && t.parts[0] === TRASH) return false
  return true
}

/** Absolute path of a host tree path, confined to its root (symlinks followed). */
export function hostPath(t: TreePath): string {
  if (inComputer(t.root)) throw new Error('not a host path')
  const dir = hostRootDir(t.root)
  const abs = path.join(dir, ...t.parts)
  if (!realPathIn([dir], abs)) throw new FileOpError(403, 'That path leads outside its folder.')
  return abs
}

/** where a host root's trash keeps where things were: the folder, or the file for one thing */
const originsOf = (root: FileRoot, ...name: string[]) => {
  const parts = [TRASH, ORIGINS, ...name]
  return hostPath({ root, parts, path: [root, ...parts].join('/'), inTrash: true })
}

/** Path inside the computer of a workspace/ or home/ tree path (igor-files checks symlinks there). */
export const computerPath = (t: TreePath) => [COMPUTER_DIRS[t.root as ComputerRoot], ...t.parts].join('/')

// ── kinds of files ───────────────────────────────────────────────────────────

const TEXT_EXT = new Set(
  (
    'txt text log csv tsv json jsonl ndjson yaml yml toml ini cfg conf env xml html htm css scss less js mjs cjs jsx ts tsx ' +
    'py rb go rs java kt swift c h cc cpp hpp cs php pl lua r sql sh bash zsh fish ps1 bat vue svelte astro ' +
    'tex bib rst org adoc diff patch lock gitignore dockerignore editorconfig properties gradle make cmake ics vcf srt vtt'
  ).split(' '),
)
const TEXT_NAMES = new Set(['makefile', 'dockerfile', 'readme', 'license', 'changelog', 'procfile', 'gemfile', 'rakefile', 'vagrantfile', 'justfile'])
const MD_EXT = new Set(['md', 'markdown', 'mdx'])
const extOf = (name: string) => {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

/** What the viewer shows, from the name (`sniffText`: the first bytes look like text, for unknown kinds). */
export function previewOf(name: string, sniffText?: boolean): FilePreview {
  const ext = extOf(name)
  if (MD_EXT.has(ext)) return 'markdown'
  const type = typeOf(name)
  // no browser but Safari shows HEIC
  if (type?.startsWith('image/') && ext !== 'heic') return 'image'
  if (ext === 'pdf') return 'pdf'
  if (TEXT_EXT.has(ext) || (!ext && TEXT_NAMES.has(name.toLowerCase()))) return 'text'
  if (type) return 'none'
  return sniffText ? 'text' : 'none'
}

export function mimeOf(name: string): string {
  const p = previewOf(name)
  if (p === 'markdown') return 'text/markdown; charset=utf-8'
  if (p === 'text') return 'text/plain; charset=utf-8'
  return typeOf(name) ?? 'application/octet-stream'
}

/** Text the editor can hold: valid UTF-8 without NUL bytes. */
export function looksLikeText(buf: Buffer): boolean {
  if (buf.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return true
  } catch {
    // a multi-byte character cut at the end of a sample is fine
    if (buf.length < 4) return false
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, buf.length - 3))
      return true
    } catch {
      return false
    }
  }
}

function sniffHost(abs: string): boolean {
  try {
    const fd = fs.openSync(abs, 'r')
    try {
      const buf = Buffer.alloc(1024)
      const n = fs.readSync(fd, buf, 0, 1024, 0)
      return looksLikeText(buf.subarray(0, n))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

function makeEntry(t: TreePath, kind: 'file' | 'dir', size: number, mtimeMs: number | null, preview?: FilePreview): FileEntry {
  const name = t.parts.length ? t.parts[t.parts.length - 1] : t.root
  const pv = kind === 'dir' ? 'none' : (preview ?? previewOf(name))
  return {
    path: t.path,
    name,
    kind,
    size: kind === 'dir' ? 0 : size,
    modifiedAt: mtimeMs != null && Number.isFinite(mtimeMs) ? new Date(mtimeMs).toISOString() : null,
    preview: pv,
    editable: kind === 'file' && (pv === 'text' || pv === 'markdown') && size <= FILE_TEXT_MAX_BYTES && !t.inTrash,
  }
}

const moved = (t: TreePath, to: string[]) => t.root === 'files' && filesMoved(t.parts.join('/'), to.join('/'))

function ofChat(t: TreePath, e: FileEntry, known: Map<string, ChatFile>): FileEntry {
  const f = known.get(t.parts.join('/'))
  return f ? { ...e, name: f.name, chat: { agentId: f.agentId, messageId: f.messageId } } : e
}

const sortEntries = (a: FileEntry, b: FileEntry) => (a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))

/**
 * The name cut to at most `maxBytes` of UTF-8 (on a character boundary), keeping a short extension:
 * a trashed name gets a stamp in front and must still fit the file system's 255 bytes.
 */
export function fitName(name: string, maxBytes: number): string {
  if (Buffer.byteLength(name) <= maxBytes) return name
  let ext = extOf(name)
  ext = ext && Buffer.byteLength(ext) <= 16 ? `.${name.slice(-ext.length)}` : ''
  const base = ext ? name.slice(0, -ext.length) : name
  let room = maxBytes - Buffer.byteLength(ext)
  let out = ''
  for (const ch of base) {
    const n = Buffer.byteLength(ch)
    if (n > room) break
    out += ch
    room -= n
  }
  return (out.trimEnd() || '_') + ext
}

/** what a trashed entry is called once it's back: the stamp taken off */
export const untrashedName = (trashName: string) => trashName.replace(STAMP_RE, '') || trashName

/** "report.pdf" → "report (2).pdf", the first name not taken */
export function freeName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name
  const ext = extOf(name)
  const base = ext ? name.slice(0, -(ext.length + 1)) : name
  for (let i = 2; i < 1000; i++) {
    const n = ext ? `${base} (${i}).${ext}` : `${base} (${i})`
    if (!taken(n)) return n
  }
  throw new FileOpError(409, 'Too many files with that name.')
}

// ── the workspace, through igor-files in the computer ───────────────────────

export interface WorkspaceDeps {
  exec(argv: string[], o: { timeoutMs: number; input?: Buffer; binary?: boolean; maxBytes?: number; head?: number; tail?: number }): Promise<RunResult>
  spawn(argv: string[]): ChildProcess
  /** igor-run --kill <session>: stops a streamed download inside the computer */
  kill?(session: string): Promise<unknown>
  /** the computer is running (no start: Files never starts it) */
  isUp(): Promise<boolean>
}

/** an igor-files exit code → an error for the owner */
function wsError(r: RunResult, what: string): FileOpError {
  const why =
    r.stderr
      .replace(/^igor-files: /gm, '')
      .trim()
      .split('\n')
      .pop() || 'unknown error'
  if (r.timedOut) return new FileOpError(503, `The computer took too long to ${what}.`)
  if (/no such container|is not running|cannot connect/i.test(r.stderr)) return new FileOpError(503, 'The computer isn’t running.')
  switch (r.code) {
    case 3:
      return new FileOpError(404, 'Not found.')
    case 4:
      return new FileOpError(403, 'That path leads outside its folder.')
    case 5:
      return new FileOpError(409, 'Something with that name is already there.')
    case 6:
      return new FileOpError(400, why === 'not a folder' ? 'That’s not a folder.' : why === 'not a file' ? 'That’s not a file.' : `Can’t ${what}: ${why}.`)
    default:
      return new FileOpError(400, `Couldn’t ${what}: ${why}.`)
  }
}

/** igor-files list/stat output: NUL-separated "<type>\t<size>\t<mtime>\t<name>" */
export function parseWsRows(out: string): { type: string; size: number; mtimeMs: number; name: string }[] {
  const rows: { type: string; size: number; mtimeMs: number; name: string }[] = []
  for (const rec of out.split('\0')) {
    if (!rec) continue
    const [type, size, mtime, ...rest] = rec.split('\t')
    const name = rest.join('\t')
    if (!name) continue
    rows.push({ type, size: Number(size) || 0, mtimeMs: Math.round(Number(mtime) * 1000), name })
  }
  return rows
}

// ── the service ──────────────────────────────────────────────────────────────

export interface FilesDeps {
  workspace: WorkspaceDeps
  /** a change made by the owner from the web app (history attributes it to "you") */
  onOwnerChange?(treePaths: string[]): void
  /** history is kept for this root */
  historyFor?(root: FileRoot): boolean
}

export function createFiles(deps: FilesDeps) {
  const ws = deps.workspace
  const changed = (...p: string[]) => {
    try {
      deps.onOwnerChange?.(p)
    } catch {}
  }

  /** igor-files for this root: it confines every path to the workspace, or with --home to the home folder */
  const tool = (root: FileRoot) => (root === 'home' ? [IGOR_FILES, '--home'] : [IGOR_FILES])

  async function wsRun(root: FileRoot, args: string[], what: string, o: { input?: Buffer; binary?: boolean; maxBytes?: number; timeoutMs?: number } = {}) {
    const r = await ws.exec([...tool(root), ...args], { timeoutMs: o.timeoutMs ?? 30_000, input: o.input, binary: o.binary, maxBytes: o.maxBytes, head: 2_000_000, tail: 0 })
    if (r.code !== 0) throw wsError(r, what)
    return r
  }

  /**
   * A streamed igor-files command (cat, tar) as its own igor-run session, so a cancelled download
   * also stops it inside the computer (killing the docker client alone doesn't).
   */
  function wsStream(root: FileRoot, args: string[], okCodes: number[]): ReadableStream {
    const session = `files-${randomBytes(4).toString('hex')}`
    return childStream(ws.spawn([IGOR_RUN, session, ...tool(root), ...args]), { okCodes, onCancel: () => void ws.kill?.(session)?.catch(() => {}) })
  }

  async function wsStat(t: TreePath): Promise<FileEntry> {
    const r = await wsRun(t.root, ['stat', computerPath(t)], 'read it')
    const row = parseWsRows(r.stdout)[0]
    if (!row) throw new FileOpError(404, 'Not found.')
    return makeEntry(t, row.type === 'd' ? 'dir' : 'file', row.size, row.mtimeMs)
  }

  function hostStat(t: TreePath): FileEntry {
    const abs = hostPath(t)
    let st: fs.Stats
    try {
      st = fs.statSync(abs)
    } catch {
      throw new FileOpError(404, 'Not found.')
    }
    if (!st.isFile() && !st.isDirectory()) throw new FileOpError(404, 'Not found.')
    const name = t.parts[t.parts.length - 1] ?? t.root
    const sniff = st.isFile() && previewOf(name) === 'none' && !extOf(name) && st.size <= FILE_TEXT_MAX_BYTES ? sniffHost(abs) : false
    const e = makeEntry(t, st.isDirectory() ? 'dir' : 'file', st.size, st.mtimeMs, st.isFile() ? previewOf(name, sniff) : undefined)
    return t.root === 'files' ? ofChat(t, e, chatFiles()) : e
  }

  const stat = (t: TreePath) => (inComputer(t.root) ? wsStat(t) : Promise.resolve(hostStat(t)))

  function writeHostAtomic(abs: string, data: Buffer | string) {
    const dir = path.dirname(abs)
    const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`)
    let mode = 0o644
    try {
      mode = fs.statSync(abs).mode & 0o777
    } catch {}
    try {
      fs.writeFileSync(tmp, data, { mode })
      fs.renameSync(tmp, abs)
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {}
      throw new FileOpError(400, `Couldn’t save it: ${(e as Error).message}`)
    }
  }

  function requireFolderWritable(dir: TreePath) {
    if (!folderWritable(dir)) throw new FileOpError(403, dir.inTrash ? 'Things can’t be added to the trash.' : 'New things can’t be made here.')
  }

  const service = {
    async roots(): Promise<FileRootInfo[]> {
      const up = await ws.isUp().catch(() => false)
      return ROOT_IDS.map((id) => ({
        id,
        label: LABELS[id],
        path: id,
        absPath: inComputer(id) ? COMPUTER_DIRS[id] : hostRootDir(id),
        available: inComputer(id) ? up : true,
        detail: inComputer(id) && !up ? 'The computer isn’t running.' : null,
        trashPath: `${id}/${TRASH}`,
        history: !!deps.historyFor?.(id),
      }))
    },

    async list(raw: string | undefined): Promise<FileListing> {
      if (!raw) {
        const entries = ROOT_IDS.map((id) => makeEntry({ root: id, parts: [], path: id, inTrash: false }, 'dir', 0, null))
        return { path: '', entries, truncated: false, writable: false }
      }
      const t = parseTreePath(raw)
      let entries: FileEntry[] = []
      let truncated = false
      if (inComputer(t.root)) {
        if (!(await ws.isUp().catch(() => false))) throw new FileOpError(503, 'The computer isn’t running.')
        let r: RunResult
        try {
          r = await wsRun(t.root, ['list', computerPath(t)], 'list it')
        } catch (e) {
          // the trash that was never used
          if (t.inTrash && t.parts.length === 1 && e instanceof FileOpError && e.status === 404) return { path: t.path, entries: [], truncated: false, writable: false }
          throw e
        }
        const rows = parseWsRows(r.stdout)
        truncated = rows.length > MAX_ENTRIES
        for (const row of rows.slice(0, MAX_ENTRIES)) {
          if (row.name.startsWith('.') || !readableName(row.name) || (t.root === 'home' && !t.parts.length && HOME_HIDDEN.has(row.name))) continue
          if (row.type === 'l') continue // a broken link
          entries.push(makeEntry(join(t, row.name), row.type === 'd' ? 'dir' : 'file', row.size, row.mtimeMs))
        }
      } else {
        const abs = hostPath(t)
        let dirents: fs.Dirent[]
        try {
          if (!fs.statSync(abs).isDirectory()) throw new FileOpError(400, 'That’s not a folder.')
          dirents = fs.readdirSync(abs, { withFileTypes: true })
        } catch (e) {
          if (e instanceof FileOpError) throw e
          if (t.inTrash && t.parts.length === 1) return { path: t.path, entries: [], truncated: false, writable: false }
          throw new FileOpError(404, 'Not found.')
        }
        truncated = dirents.length > MAX_ENTRIES
        let sniffed = 0
        const known: Map<string, ChatFile> = t.root === 'files' ? chatFiles() : new Map()
        for (const d of dirents.slice(0, MAX_ENTRIES)) {
          if (d.name.startsWith('.') || !readableName(d.name)) continue
          const ct = join(t, d.name)
          const p = path.join(abs, d.name)
          if (d.isSymbolicLink() && !realPathIn([hostRootDir(t.root as HostRoot)], p)) continue
          let st: fs.Stats
          try {
            st = fs.statSync(p)
          } catch {
            continue
          }
          if (!st.isFile() && !st.isDirectory()) continue
          let pv: FilePreview | undefined
          if (st.isFile() && previewOf(d.name) === 'none' && !extOf(d.name) && st.size <= FILE_TEXT_MAX_BYTES && sniffed < 200) {
            sniffed++
            pv = previewOf(d.name, sniffHost(p))
          }
          entries.push(ofChat(ct, makeEntry(ct, st.isDirectory() ? 'dir' : 'file', st.size, st.mtimeMs, pv), known))
        }
      }
      entries.sort(sortEntries)
      return { path: t.path, entries, truncated, writable: folderWritable(t) }
    },

    stat: (raw: string) => stat(parseTreePath(raw)),

    async readText(raw: string): Promise<FileContent> {
      const t = parseTreePath(raw)
      const entry = await stat(t)
      if (entry.kind !== 'file') throw new FileOpError(400, 'That’s a folder.')
      if (entry.size > FILE_TEXT_MAX_BYTES) throw new FileOpError(413, 'This file is too big to open here (2 MB at most). Download it instead.')
      let buf: Buffer
      if (inComputer(t.root)) {
        const r = await wsRun(t.root, ['cat', computerPath(t), String(FILE_TEXT_MAX_BYTES + 1)], 'read it', { binary: true, maxBytes: FILE_TEXT_MAX_BYTES + 16 })
        buf = r.bytes ?? Buffer.alloc(0)
      } else buf = fs.readFileSync(hostPath(t))
      if (buf.length > FILE_TEXT_MAX_BYTES) throw new FileOpError(413, 'This file is too big to open here (2 MB at most). Download it instead.')
      if (!looksLikeText(buf)) throw new FileOpError(415, 'This isn’t a text file. Download it to open it.')
      const preview = entry.preview === 'none' ? 'text' : entry.preview
      return { entry: { ...entry, preview, editable: !t.inTrash && (preview === 'text' || preview === 'markdown') }, content: buf.toString('utf8') }
    },

    /** Writes a text file (creates it when missing). `expectedModifiedAt`: refuse when it changed since. */
    async writeText(raw: string, content: string, expectedModifiedAt?: string | null): Promise<FileEntry> {
      const t = parseTreePath(raw)
      if (!t.parts.length || t.inTrash) throw new FileOpError(403, 'That can’t be changed here.')
      const data = Buffer.from(content, 'utf8')
      if (data.length > FILE_TEXT_MAX_BYTES) throw new FileOpError(413, 'That is too long to save here (2 MB at most).')
      let before: FileEntry | null = null
      try {
        before = await stat(t)
      } catch (e) {
        if (!(e instanceof FileOpError && e.status === 404)) throw e
      }
      if (before?.kind === 'dir') throw new FileOpError(409, 'A folder has that name.')
      if (!before) {
        requireFolderWritable(parentOf(t))
        checkNewName(t.parts[t.parts.length - 1])
      }
      if (expectedModifiedAt && before?.modifiedAt && before.modifiedAt !== expectedModifiedAt)
        throw new FileOpError(409, 'This file changed since you opened it (an assistant may have edited it). Reload it to see the new version.')
      if (inComputer(t.root)) {
        const r = await wsRun(t.root, ['write', computerPath(t)], 'save it', { input: data })
        const row = parseWsRows(r.stdout)[0]
        return row ? makeEntry(t, 'file', row.size, row.mtimeMs) : wsStat(t)
      }
      const abs = hostPath(t)
      if (!fs.existsSync(path.dirname(abs))) throw new FileOpError(404, 'That folder doesn’t exist.')
      writeHostAtomic(abs, data)
      changed(t.path)
      return hostStat(t)
    },

    /**
     * The bytes of a file as a stream (raw/download). Host files stream from disk; workspace files
     * from `igor-files cat` (stopped when the response is cancelled).
     */
    async openRead(raw: string): Promise<{ entry: FileEntry; body: ReadableStream; mime: string }> {
      const t = parseTreePath(raw)
      const entry = await stat(t)
      if (entry.kind !== 'file') throw new FileOpError(400, 'That’s a folder.')
      const mime = mimeOf(entry.name)
      if (inComputer(t.root)) return { entry, mime, body: wsStream(t.root, ['cat', computerPath(t)], [0]) }
      return { entry, mime, body: Readable.toWeb(fs.createReadStream(hostPath(t))) as unknown as ReadableStream }
    },

    /** A folder as .tar.gz (node_modules and .git left out). */
    async openTar(raw: string): Promise<{ name: string; body: ReadableStream }> {
      const t = parseTreePath(raw)
      const entry = await stat(t)
      if (entry.kind !== 'dir') throw new FileOpError(400, 'That’s not a folder.')
      const name = `${entry.name}.tar.gz`
      // tar's exit 1: a file changed while it was read (the archive is still whole)
      if (inComputer(t.root)) return { name, body: wsStream(t.root, ['tar', computerPath(t)], [0, 1]) }
      const abs = hostPath(t)
      const child = spawn('tar', ['-czf', '-', '--exclude', 'node_modules', '--exclude', '.git', '--exclude', '.trash', '-C', path.dirname(abs), '--', path.basename(abs)], {
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      return { name, body: childStream(child, { okCodes: [0, 1] }) }
    },

    /** Saves uploads into a folder; a taken name gets " (2)". */
    async upload(rawDir: string, files: { name: string; data: Buffer }[]): Promise<FileEntry[]> {
      const dir = parseTreePath(rawDir)
      requireFolderWritable(dir)
      const listing = await service.list(dir.path)
      const taken = new Set(listing.entries.map((e) => e.name.toLowerCase()))
      const out: FileEntry[] = []
      for (const f of files) {
        if (f.data.length > FILE_UPLOAD_MAX_BYTES) throw new FileOpError(413, 'Files can be up to 25 MB.')
        const name = freeName(checkNewName(path.basename(String(f.name || 'upload').replace(/\\/g, '/'))), (n) => taken.has(n.toLowerCase()))
        taken.add(name.toLowerCase())
        const t = join(dir, name)
        if (inComputer(t.root)) {
          const r = await wsRun(t.root, ['write', computerPath(t)], 'save it', { input: f.data, timeoutMs: 120_000 })
          const row = parseWsRows(r.stdout)[0]
          out.push(row ? makeEntry(t, 'file', row.size, row.mtimeMs) : await wsStat(t))
        } else {
          writeHostAtomic(hostPath(t), f.data)
          changed(t.path)
          out.push(hostStat(t))
        }
      }
      return out
    },

    /** A new empty file or folder (409 when the name is taken). */
    async create(raw: string, kind: 'file' | 'dir'): Promise<FileEntry> {
      const t = parseTreePath(raw)
      if (!t.parts.length) throw new FileOpError(400, 'Pick a name.')
      requireFolderWritable(parentOf(t))
      checkNewName(t.parts[t.parts.length - 1])
      if (inComputer(t.root)) {
        const r = await wsRun(t.root, [kind === 'dir' ? 'mkdir' : 'touch', computerPath(t)], kind === 'dir' ? 'make the folder' : 'make the file')
        const row = parseWsRows(r.stdout)[0]
        return row ? makeEntry(t, kind, row.size, row.mtimeMs) : wsStat(t)
      }
      const abs = hostPath(t)
      if (!fs.existsSync(path.dirname(abs))) throw new FileOpError(404, 'That folder doesn’t exist.')
      try {
        if (kind === 'dir') fs.mkdirSync(abs)
        else fs.writeFileSync(abs, '', { flag: 'wx' })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new FileOpError(409, 'Something with that name is already there.')
        throw new FileOpError(400, `Couldn’t make it: ${(e as Error).message}`)
      }
      if (kind === 'file') changed(t.path)
      return hostStat(t)
    },

    /** Renames or moves within one root (409 when the new name is taken). */
    async rename(rawFrom: string, rawTo: string): Promise<FileEntry> {
      const a = parseTreePath(rawFrom)
      const b = parseTreePath(rawTo)
      if (a.root !== b.root) throw new FileOpError(400, 'Things can only be moved within the same folder tree.')
      if (!entryMovable(a) || a.inTrash) throw new FileOpError(403, 'That can’t be renamed.')
      requireFolderWritable(parentOf(b))
      checkNewName(b.parts[b.parts.length - 1])
      if (b.path === a.path || b.path.startsWith(`${a.path}/`)) throw new FileOpError(400, 'Something can’t be moved into itself.')
      if (inComputer(a.root)) {
        const r = await wsRun(a.root, ['rename', computerPath(a), computerPath(b)], 'rename it')
        const row = parseWsRows(r.stdout)[0]
        return row ? makeEntry(b, row.type === 'd' ? 'dir' : 'file', row.size, row.mtimeMs) : wsStat(b)
      }
      const from = hostPath(a)
      const to = hostPath(b)
      try {
        fs.lstatSync(from)
      } catch {
        throw new FileOpError(404, 'Not found.')
      }
      if (fs.existsSync(to) && from.toLowerCase() !== to.toLowerCase()) throw new FileOpError(409, 'Something with that name is already there.')
      if (!fs.existsSync(path.dirname(to))) throw new FileOpError(404, 'That folder doesn’t exist.')
      fs.renameSync(from, to)
      moved(a, b.parts)
      changed(a.path, b.path)
      return hostStat(b)
    },

    /** Moves to the root's .trash (inside the trash: deletes for good). Returns where it went. */
    async trash(raw: string): Promise<string> {
      const t = parseTreePath(raw)
      if (!entryMovable(t)) throw new FileOpError(403, 'That can’t be deleted.')
      if (inComputer(t.root)) {
        const r = await wsRun(t.root, ['trash', computerPath(t)], 'delete it')
        const dest = r.stdout.trim()
        const dir = COMPUTER_DIRS[t.root]
        return dest.startsWith(`${dir}/`) ? `${t.root}/${dest.slice(dir.length + 1)}` : ''
      }
      const abs = hostPath(t)
      try {
        fs.lstatSync(abs)
      } catch {
        throw new FileOpError(404, 'Not found.')
      }
      const trashDir = path.dirname(originsOf(t.root))
      if (t.inTrash) {
        fs.rmSync(abs, { recursive: true, force: true })
        if (t.parts.length === 2) fs.rmSync(path.join(originsOf(t.root), t.parts[1]), { force: true })
        return ''
      }
      fs.mkdirSync(originsOf(t.root), { recursive: true })
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
      // stamp (16 bytes) + name + a possible " (n)" stays within 255 bytes
      const name = freeName(`${stamp}-${fitName(path.basename(abs), 255 - 16 - 8)}`, (n) => fs.existsSync(path.join(trashDir, n)))
      try {
        fs.renameSync(abs, path.join(trashDir, name))
      } catch (e) {
        throw new FileOpError(400, `Couldn’t move it to the trash: ${(e as NodeJS.ErrnoException).code ?? 'error'}.`)
      }
      try {
        // never over what is there: it could be a link by now
        fs.writeFileSync(path.join(originsOf(t.root), name), t.parts.join('/'), { flag: 'wx' })
      } catch {}
      moved(t, [TRASH, name])
      changed(t.path)
      return `${t.root}/${TRASH}/${name}`
    },

    /**
     * Takes something out of the trash, back where it was (its folder made again when it's gone; the
     * root when that isn't possible), with " (2)" when the name is taken there now.
     */
    async restore(raw: string): Promise<FileEntry> {
      const t = parseTreePath(raw)
      if (!t.inTrash || t.parts.length !== 2) throw new FileOpError(400, 'That isn’t in the trash.')
      const trashName = t.parts[1]
      const rootT: TreePath = { root: t.root, parts: [], path: t.root, inTrash: false }
      const fallback = untrashedName(trashName)
      if (inComputer(t.root)) {
        const originFile = `${COMPUTER_DIRS[t.root]}/${TRASH}/${ORIGINS}/${trashName}`
        const origin = await wsRun(t.root, ['cat', originFile, '4096'], 'read where it was').then(
          (r) => r.stdout.trim(),
          () => '',
        )
        let dest = originTarget(rootT, origin, fallback)
        if (parentOf(dest).parts.length) {
          try {
            const parent = await wsStat(parentOf(dest))
            if (parent.kind !== 'dir') dest = join(rootT, fallback)
          } catch {
            dest = join(rootT, fallback)
          }
        }
        const listing = await service.list(parentOf(dest).path)
        const taken = new Set(listing.entries.map((e) => e.name.toLowerCase()))
        dest = join(
          parentOf(dest),
          freeName(dest.parts[dest.parts.length - 1], (n) => taken.has(n.toLowerCase())),
        )
        const r = await wsRun(t.root, ['rename', computerPath(t), computerPath(dest)], 'put it back')
        await wsRun(t.root, ['trash', originFile], 'tidy the trash').catch(() => {})
        const row = parseWsRows(r.stdout)[0]
        return row ? makeEntry(dest, row.type === 'd' ? 'dir' : 'file', row.size, row.mtimeMs) : wsStat(dest)
      }
      const from = hostPath(t)
      try {
        fs.lstatSync(from)
      } catch {
        throw new FileOpError(404, 'Not found.')
      }
      const rootDir = hostRootDir(t.root as HostRoot)
      const originFile = path.join(originsOf(t.root), trashName)
      let origin = ''
      try {
        origin = fs.readFileSync(originsOf(t.root, trashName), 'utf8').trim()
      } catch {}
      let dest = originTarget(rootT, origin, fallback)
      try {
        // an assistant's folder is never made again here (only igor makes those)
        if (dest.root === 'agents' && !fs.existsSync(path.join(rootDir, dest.parts[0]))) throw new Error('gone')
        const parentAbs = hostPath(parentOf(dest))
        fs.mkdirSync(parentAbs, { recursive: true })
        if (!fs.statSync(parentAbs).isDirectory()) throw new Error('not a folder')
      } catch {
        dest = join(rootT, fallback)
      }
      if (!folderWritable(parentOf(dest))) throw new FileOpError(409, 'The assistant it belonged to is gone, so it can’t go back. Download it instead.')
      const parentAbs = hostPath(parentOf(dest))
      dest = join(
        parentOf(dest),
        freeName(dest.parts[dest.parts.length - 1], (n) => fs.existsSync(path.join(parentAbs, n))),
      )
      fs.renameSync(from, hostPath(dest))
      fs.rmSync(originFile, { force: true })
      moved(t, dest.parts)
      changed(dest.path)
      return hostStat(dest)
    },

    /** Deletes everything in a root's trash for good. */
    async emptyTrash(root: FileRoot): Promise<void> {
      if (!ROOT_IDS.includes(root)) throw new FileOpError(404, 'No such folder.')
      if (inComputer(root)) {
        if (!(await ws.isUp().catch(() => false))) throw new FileOpError(503, 'The computer isn’t running.')
        await wsRun(root, ['trash', `${COMPUTER_DIRS[root]}/${TRASH}`], 'empty the trash').catch((e) => {
          if (!(e instanceof FileOpError && e.status === 404)) throw e
        })
        return
      }
      fs.rmSync(path.join(hostRootDir(root), TRASH), { recursive: true, force: true })
    },
  }
  return service
}

export type FilesService = ReturnType<typeof createFiles>

/**
 * Where a trashed entry goes back to: the recorded path when it's a valid one outside the trash,
 * else the root with the stamp taken off its name.
 */
function originTarget(rootT: TreePath, origin: string, fallback: string): TreePath {
  if (origin) {
    try {
      const t = parseTreePath(`${rootT.root}/${origin}`)
      if (t.parts.length && !t.inTrash && folderWritable(parentOf(t)) && entryMovable(t)) return t
    } catch {}
  }
  return join(rootT, fallback)
}

/**
 * A child's stdout as a web stream; cancelling it (the client went away) stops the child (and
 * `onCancel`, for what runs inside the computer). stderr is drained (a full pipe would stall the
 * child), and an exit code outside `okCodes` errors the stream instead of ending a cut body.
 */
function childStream(child: ChildProcess, o: { okCodes?: number[]; onCancel?: () => void } = {}): ReadableStream {
  const okCodes = o.okCodes ?? [0]
  let err = ''
  child.stderr?.on('data', (d: Buffer) => {
    if (err.length < 2000) err += d.toString()
  })
  const kill = () => {
    if (child.exitCode != null || child.pid == null) return
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      try {
        child.kill('SIGTERM')
      } catch {}
    }
  }
  const out = child.stdout!
  return new ReadableStream({
    start(ctrl) {
      out.on('data', (d: Buffer) => {
        ctrl.enqueue(new Uint8Array(d))
        if ((ctrl.desiredSize ?? 1) <= 0) out.pause()
      })
      child.on('close', (code, signal) => {
        try {
          if (code != null && okCodes.includes(code)) ctrl.close()
          else ctrl.error(new Error(`the copy stopped (${code ?? signal}): ${err.trim().split('\n').pop() ?? ''}`.trim()))
        } catch {}
      })
      out.on('error', (e) => {
        try {
          ctrl.error(e)
        } catch {}
      })
      child.on('error', (e) => {
        try {
          ctrl.error(e)
        } catch {}
      })
    },
    pull() {
      out.resume()
    },
    cancel() {
      // nothing more goes into the stream, which is closed now (what was already read would still come)
      out.removeAllListeners('data').destroy()
      kill()
      o.onCancel?.()
    },
  })
}
