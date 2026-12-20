// What stands for igor's messages where else the owner talks to it (the table `channel_event`): each event that carries one,
// and each of the owner's reactions to one. Their own messages keep their event in `message.external_id`.
import type { DB } from '../db'

/** `emoji`: it's the owner's reaction to the message; `part`: the text of it the event carries. Nothing happens when it's noted already, or the message is gone. */
export function noteEvent(db: DB, eventId: string, messageId: string, emoji: string | null = null, part: number | null = null) {
  db.prepare('INSERT OR IGNORE INTO channel_event (event_id, message_id, emoji, part) SELECT ?, id, ?, ? FROM message WHERE id = ?').run(eventId, emoji, part, messageId)
}

/** Which text of igor's message an event carries; undefined: all of it, or it isn't known */
export function partOf(db: DB, eventId: string): number | undefined {
  const row = db.prepare('SELECT part FROM channel_event WHERE event_id = ? AND emoji IS NULL').get(eventId) as { part: number | null } | undefined
  return row?.part ?? undefined
}

/** The message of igor's that an event carries */
export function messageIdOf(db: DB, eventId: string): string | null {
  const row = db.prepare('SELECT message_id AS id FROM channel_event WHERE event_id = ? AND emoji IS NULL').get(eventId) as { id: string } | undefined
  return row?.id ?? null
}

/** The event that a message came as, or the first one it went out as */
export function eventIdOf(db: DB, messageId: string): string | null {
  const row = db
    .prepare('SELECT COALESCE(external_id, (SELECT event_id FROM channel_event WHERE message_id = message.id AND emoji IS NULL ORDER BY rowid LIMIT 1)) AS id FROM message WHERE id = ?')
    .get(messageId) as { id: string | null } | undefined
  return row?.id ?? null
}

/** The reaction an event was. `isLast`: no other event says the same ("❤" and "❤️" from two apps) */
export function reactionOf(db: DB, eventId: string): { messageId: string; emoji: string; isLast: boolean } | null {
  const row = db
    .prepare(
      `SELECT message_id AS messageId, emoji, NOT EXISTS (SELECT 1 FROM channel_event o WHERE o.message_id = e.message_id AND o.emoji = e.emoji AND o.event_id <> e.event_id) AS isLast
        FROM channel_event e WHERE event_id = ? AND emoji IS NOT NULL`,
    )
    .get(eventId) as { messageId: string; emoji: string; isLast: number } | undefined
  return row ? { ...row, isLast: !!row.isLast } : null
}

export const forgetEvent = (db: DB, eventId: string) => void db.prepare('DELETE FROM channel_event WHERE event_id = ?').run(eventId)
