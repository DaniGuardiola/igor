// File storage: uploads and attachments live in ~/.igor/files/<id>-<name>, indexed by the `file` table.
import fs from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import type { UploadedFile } from '@shared/api'
import { paths } from './config'
import { getDb, now } from './db'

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

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
}

export function guessMime(name: string): string {
  return MIME_BY_EXT[path.extname(name).toLowerCase()] ?? 'application/octet-stream'
}

export const isImage = (mime: string) => /^image\/(png|jpe?g|gif|webp)$/i.test(mime)

/** Store bytes as a new file. */
export function saveFile(input: { name: string; mime?: string | null; data: Uint8Array; threadId?: string | null }): StoredFile {
  if (input.data.byteLength > MAX_UPLOAD_BYTES) throw new Error('Files can be up to 25 MB.')
  fs.mkdirSync(paths.files, { recursive: true })
  const id = nanoid(16)
  const name = path.basename(input.name || 'file')
  const mime = input.mime && input.mime !== 'application/octet-stream' ? input.mime : guessMime(name)
  const file = path.join(paths.files, `${id}-${safeFileName(name)}`)
  fs.writeFileSync(file, input.data, { mode: 0o600 })
  const createdAt = now()
  getDb()
    .prepare('INSERT INTO file (id, thread_id, name, mime, size, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, input.threadId ?? null, name, mime, input.data.byteLength, file, createdAt)
  return { id, threadId: input.threadId ?? null, name, mime, size: input.data.byteLength, path: file, createdAt }
}

/** Register an existing file on disk (copied into igor's files folder so it outlives the original). */
export function importFile(src: string, opts: { name?: string; mime?: string; threadId?: string | null } = {}): StoredFile {
  const data = fs.readFileSync(src)
  return saveFile({ name: opts.name ?? path.basename(src), mime: opts.mime, data, threadId: opts.threadId })
}

export function getFile(id: string): StoredFile | null {
  const row = getDb().prepare('SELECT * FROM file WHERE id = ?').get(id) as FileRow | undefined
  return row ? toFile(row) : null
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

/** Absolute path + mime for a file the brain should see as an image, or null. */
export function imageForBrain(id: string): { path: string; mime: string } | null {
  const f = getFile(id)
  if (!f || !isImage(f.mime) || !fs.existsSync(f.path)) return null
  return { path: f.path, mime: f.mime }
}

export function deleteFile(id: string) {
  const f = getFile(id)
  if (!f) return
  try {
    fs.rmSync(f.path, { force: true })
  } catch {}
  getDb().prepare('DELETE FROM file WHERE id = ?').run(id)
}
