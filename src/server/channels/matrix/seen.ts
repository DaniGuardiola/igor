// Processed Matrix event ids, per channel. Keys are sha256(event id) hex. Lives in its own table
// (created here, additive).
import { createHash } from 'node:crypto'
import type { DB } from '../../db'

const KEEP_DAYS = 90

export function seenKey(eventId: string) {
  return createHash('sha256').update(eventId).digest('hex')
}

export function ensureSeenTable(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS matrix_seen (
    channel_id TEXT NOT NULL,
    key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (channel_id, key)
  )`)
}

export interface SeenStore {
  has(eventId: string): boolean
  add(eventId: string): void
  any(): boolean
  prune(): void
}

export function seenStore(db: DB, channelId: string): SeenStore {
  ensureSeenTable(db)
  const has = db.prepare('SELECT 1 FROM matrix_seen WHERE channel_id = ? AND key = ?')
  const add = db.prepare('INSERT OR IGNORE INTO matrix_seen (channel_id, key, created_at) VALUES (?, ?, ?)')
  const any = db.prepare('SELECT 1 FROM matrix_seen WHERE channel_id = ? LIMIT 1')
  const prune = db.prepare('DELETE FROM matrix_seen WHERE channel_id = ? AND created_at < ?')
  return {
    has: (eventId) => !!has.get(channelId, seenKey(eventId)),
    add: (eventId) => void add.run(channelId, seenKey(eventId), new Date().toISOString()),
    any: () => !!any.get(channelId),
    prune: () => void prune.run(channelId, new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString()),
  }
}
