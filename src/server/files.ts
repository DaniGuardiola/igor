// File storage: uploads and attachments live in ~/.igor/files/<id>-<name>, indexed by the `file` table.
import fs from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import type { UploadedFile } from '@shared/api'
import { paths } from './config'
import { getDb, now } from './db'
import { sharedPath } from './shared-folders'

/** Largest upload accepted (web and API). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

export interface StoredFile {
  id: string
  threadId: string | null
  name: string
  mime: string
  size: number
  /** absolute path on disk */
  path: string
  createdAt: string
}

interface FileRow {
  id: string
  thread_id: string | null
  name: string
  mime: string
  size: number
  path: string
  created_at: string
}

const toFile = (r: FileRow): StoredFile => ({
  id: r.id,
  threadId: r.thread_id,
  name: r.name,
  mime: r.mime,
  size: r.size,
  path: r.path,
  createdAt: r.created_at,
})

/** A file name that is safe on disk and still readable ("Scan 2 (final).pdf" → "Scan-2-final.pdf"). */
export function safeFileName(name: string): string {
  const base = path.basename(name || 'file').normalize('NFKD')
  const cleaned = base
    .replace(/[^\w.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
  return (cleaned || 'file').slice(-120)
}

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  ics: 'text/calendar',
  json: 'application/json',
  zip: 'application/zip',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'video/webm',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/** What a file is, by its name; null: nobody knows. */
export const typeOf = (name: string): string | null => TYPES[path.extname(name).slice(1).toLowerCase()] ?? null

export const isImage = (mime: string) => /^image\/(png|jpe?g|gif|webp)$/i.test(mime)

const UNKNOWN = 'application/octet-stream'

/** Store bytes as a new file. */
export function saveFile(input: { name: string; mime?: string | null; data: Uint8Array; threadId?: string | null }): StoredFile {
  if (input.data.byteLength > MAX_UPLOAD_BYTES) throw new Error('Files can be up to 25 MB.')
  fs.mkdirSync(paths.files, { recursive: true })
  const id = nanoid(16)
  const name = path.basename(input.name || 'file')
  const file = path.join(paths.files, `${id}-${safeFileName(name)}`)
  fs.writeFileSync(file, input.data, { mode: 0o600 })
  return indexFile({ id, threadId: input.threadId ?? null, name, mime: input.mime && input.mime !== UNKNOWN ? input.mime : (typeOf(name) ?? UNKNOWN), size: input.data.byteLength, path: file })
}

function indexFile(f: Omit<StoredFile, 'createdAt'>): StoredFile {
  const createdAt = now()
  getDb().prepare('INSERT INTO file (id, thread_id, name, mime, size, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(f.id, f.threadId, f.name, f.mime, f.size, f.path, createdAt)
  return { ...f, createdAt }
}

/** A file that is in igor's files folder already (`file`: its real path). */
export function fileAt(file: string, threadId: string, name = path.basename(file)): StoredFile {
  const row = getDb().prepare('SELECT * FROM file WHERE path = ?').get(file) as FileRow | undefined
  if (row) return toFile(row)
  return indexFile({ id: nanoid(16), threadId, name, mime: typeOf(name) ?? UNKNOWN, size: fs.statSync(file).size, path: file })
}

export function getFile(id: string): StoredFile | null {
  const row = getDb().prepare('SELECT * FROM file WHERE id = ?').get(id) as FileRow | undefined
  return row && sharedPath(row.path) ? toFile(row) : null
}

export interface ChatFile {
  name: string
  agentId: string | null
  /** the message of the assistant's own chat it's in */
  messageId: string | null
}

/** What igor knows of the files in its files folder, by their path in it. */
export function chatFiles(): Map<string, ChatFile> {
  const rows = getDb()
    .prepare(
      `WITH sent AS (
         SELECT p.value ->> '$.fileId' AS file_id, t.agent_id, m.id AS message_id
         FROM message m JOIN thread t ON t.id = m.thread_id AND t.kind = 'main', json_each(m.parts) p
         WHERE instr(m.parts, '"type":"file"') AND p.value ->> '$.type' = 'file' GROUP BY file_id)
       SELECT f.path, f.name, coalesce(sent.agent_id, t.agent_id) AS agentId, sent.message_id AS messageId
       FROM file f LEFT JOIN sent ON sent.file_id = f.id LEFT JOIN thread t ON t.id = f.thread_id`,
    )
    .all() as unknown as (ChatFile & { path: string })[]
  const root = fs.realpathSync(paths.files)
  return new Map(rows.map(({ path: p, ...f }) => [path.relative(p.startsWith(root + path.sep) ? root : paths.files, p), f]))
}

/** The owner renamed one, put it in the trash or took it out again (or a folder of them): a chat still finds it. Paths in the files folder. */
export function filesMoved(from: string, to: string) {
  const isRenamed = path.basename(from) !== path.basename(to) && !to.startsWith('.') && !from.startsWith('.')
  for (const root of new Set([paths.files, fs.realpathSync(paths.files)])) {
    const at = { from: path.join(root, from), to: path.join(root, to) }
    getDb().prepare(`UPDATE file SET path = :to || substr(path, length(:from) + 1) WHERE path = :from OR substr(path, 1, length(:from) + 1) = :from || '/'`).run(at)
    if (isRenamed) getDb().prepare('UPDATE file SET name = ? WHERE path = ?').run(path.basename(to), at.to)
  }
}

/** Files that still exist on disk, in the given order; unknown ids are skipped. */
export function getFiles(ids: string[] | undefined): StoredFile[] {
  const out: StoredFile[] = []
  for (const id of ids ?? []) {
    const f = getFile(id)
    if (f && fs.existsSync(f.path)) out.push(f)
  }
  return out
}

/** Attach an uploaded file to the thread it was sent in. */
export function assignFileThread(id: string, threadId: string) {
  getDb().prepare('UPDATE file SET thread_id = ? WHERE id = ? AND thread_id IS NULL').run(threadId, id)
}

export function toUploaded(f: StoredFile): UploadedFile {
  return { id: f.id, name: f.name, mime: f.mime, size: f.size }
}
