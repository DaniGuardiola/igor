import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { lockHome } from '../service/lock'
import { paths } from './config'

export type DB = DatabaseSync

export const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
  /* 1 */ `
  CREATE TABLE agent (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    avatar TEXT,
    description TEXT NOT NULL DEFAULT '',
    brain TEXT NOT NULL DEFAULT 'claude',
    model TEXT NOT NULL,
    effort TEXT NOT NULL DEFAULT 'medium',
    approvals TEXT NOT NULL DEFAULT 'smart',
    connectors TEXT NOT NULL DEFAULT '[]',      -- JSON array of connector ids
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE thread (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                          -- main | task | call
    title TEXT NOT NULL DEFAULT '',
    parent_thread_id TEXT,
    brain_session_id TEXT,                       -- claude session id / codex session id
    brain TEXT,                                  -- brain that owns brain_session_id
    status TEXT NOT NULL DEFAULT 'idle',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX thread_agent ON thread(agent_id, kind, updated_at);

  CREATE TABLE message (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    parts TEXT NOT NULL,                         -- JSON MessagePart[]
    source TEXT NOT NULL,
    run_id TEXT,
    external_id TEXT,                            -- e.g. matrix event id
    created_at TEXT NOT NULL
  );
  CREATE INDEX message_thread ON message(thread_id, created_at);
  CREATE INDEX message_external ON message(external_id);

  CREATE VIRTUAL TABLE message_fts USING fts5(text, message_id UNINDEXED, thread_id UNINDEXED);

  CREATE TABLE event (
    thread_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    run_id TEXT,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, seq)
  );

  CREATE TABLE run (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    trigger TEXT NOT NULL,                       -- MessageSource that started it
    status TEXT NOT NULL,                        -- running | done | error | interrupted
    error TEXT,
    sent_to_user INTEGER NOT NULL DEFAULT 0,     -- did the run call send_to_user
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX run_thread ON run(thread_id, started_at);

  CREATE TABLE approval (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    run_id TEXT,
    tool_name TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    effect TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_via TEXT
  );

  CREATE TABLE schedule (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    task TEXT NOT NULL,
    "when" TEXT NOT NULL,
    recurring INTEGER NOT NULL,
    next_run_at TEXT,
    last_run_at TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE watch (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    description TEXT NOT NULL,
    match TEXT NOT NULL,                         -- JSON
    task TEXT NOT NULL,
    on_timeout TEXT,
    expires_at TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL
  );

  CREATE TABLE todo (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    due TEXT,
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    done_at TEXT
  );

  CREATE TABLE takeover (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    agent_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    ended_at TEXT
  );

  CREATE TABLE file (
    id TEXT PRIMARY KEY,
    thread_id TEXT,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,                          -- absolute path on disk
    created_at TEXT NOT NULL
  );

  CREATE TABLE connector_setting (
    id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    config TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE channel (
    id TEXT PRIMARY KEY,                         -- e.g. matrix-<agentId>
    kind TEXT NOT NULL,                          -- matrix
    agent_id TEXT REFERENCES agent(id) ON DELETE SET NULL,
    config TEXT NOT NULL DEFAULT '{}',           -- JSON: homeserver, botUserId, roomId, ownerUserId, dataDir
    enabled INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  /* 2 */ `
  -- connectors the owner added (MCP servers). How each one runs, secrets included, lives in
  -- ~/.igor/connectors/<id>/connector.json (0600), never here.
  CREATE TABLE custom_connector (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT 'plug',
    created_at TEXT NOT NULL
  );
  `,
  /* 3 */ `
  -- the agent's folder under agents/ is fixed when it is made (the slug follows the name; the brain's
  -- working folder and memory paths live in the folder, so it never moves)
  ALTER TABLE agent ADD COLUMN folder TEXT;
  UPDATE agent SET folder = slug;
  -- drafts made at /new: 1 while being set up; setup_ready = the assistant called finish_setup
  ALTER TABLE agent ADD COLUMN setup INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent ADD COLUMN setup_ready INTEGER NOT NULL DEFAULT 0;
  -- when the assistant last changed its own profile or instructions
  ALTER TABLE agent ADD COLUMN self_edited_at TEXT;
  -- slugs an agent had before a rename: /a/<old> keeps working
  CREATE TABLE agent_alias (
    slug TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agent(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  );
  `,
  /* 4 */ `
  -- per-turn memory of the computer: its cgroup peak when the run ended, and how much the run raised
  -- it (0 = it stayed under an earlier peak). Leaks show up as a trend.
  ALTER TABLE run ADD COLUMN mem_peak_bytes INTEGER;
  ALTER TABLE run ADD COLUMN mem_peak_delta_bytes INTEGER;
  `,
  /* 5 */ `
  -- built-in connectors are off until the owner turns them on; the ones an assistant has stay on
  INSERT OR IGNORE INTO connector_setting (id, enabled) SELECT DISTINCT j.value, 1 FROM agent, json_each(agent.connectors) j;
  `,
  /* 6 */ (db) => {
    // assistants are made in one go now. One still being set up in its chat is done if it has a name, and gone if it hasn't.
    const nameless = `SELECT id FROM agent WHERE setup = 1 AND trim(name) = ''`
    const threads = `SELECT id FROM thread WHERE agent_id IN (${nameless})`
    const folders = db.prepare(`SELECT folder FROM agent WHERE id IN (${nameless})`).all() as { folder: string }[]
    db.exec(`
      DELETE FROM message_fts WHERE thread_id IN (${threads});
      DELETE FROM event WHERE thread_id IN (${threads});
      DELETE FROM run WHERE thread_id IN (${threads});
      DELETE FROM agent WHERE id IN (${nameless});
      ALTER TABLE agent DROP COLUMN setup;
      ALTER TABLE agent DROP COLUMN setup_ready;
      ALTER TABLE agent DROP COLUMN self_edited_at;
    `)
    for (const { folder } of folders) fs.rmSync(path.join(paths.agents, folder), { recursive: true, force: true })
  },
  /* 7 */ (db) => {
    db.exec(`
      ALTER TABLE thread ADD COLUMN read_at TEXT;        -- main threads: up to when the owner has seen it
      ALTER TABLE thread ADD COLUMN source TEXT;         -- tasks: schedule | watch | helper
      ALTER TABLE thread ADD COLUMN source_id TEXT;      -- the schedule's or watch's id
      ALTER TABLE message ADD COLUMN context TEXT;       -- what only the model reads: where the message came from
      ALTER TABLE message ADD COLUMN from_agent TEXT;    -- ask_agent: which assistant wrote it
      ALTER TABLE schedule ADD COLUMN title TEXT NOT NULL DEFAULT '';
      ALTER TABLE schedule ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE watch ADD COLUMN repeat INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE watch ADD COLUMN last_fired_at TEXT;
      CREATE INDEX thread_source ON thread(agent_id, source_id, created_at);
      UPDATE thread SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE kind = 'main';
      UPDATE thread SET source = 'helper' WHERE kind = 'task' AND parent_thread_id IS NOT NULL;
    `)
    tellApart(db)
    // new mail is looked for in every folder now; in Proton Mail that's the one with everything, as before
    const mail = db.prepare("SELECT value FROM kv WHERE key = 'connector.mail.watch'").get() as { value: string } | undefined
    if (mail) {
      const { uidValidity, lastUid } = JSON.parse(mail.value) as { uidValidity: string; lastUid: number }
      const next = { at: Date.now(), next: { 'All Mail': [uidValidity, lastUid + 1] }, seen: [] }
      db.prepare("UPDATE kv SET value = ? WHERE key = 'connector.mail.watch'").run(JSON.stringify(next))
    }
  },
  /* 8 */ `
  -- the phones with igor's app on them; push: where their notifications go (PhonePush), once the phone says so
  CREATE TABLE phone (id TEXT PRIMARY KEY, name TEXT NOT NULL, push TEXT, created_at TEXT NOT NULL, seen_at TEXT NOT NULL);
  `,
  /* 9 */ `
  ALTER TABLE approval ADD COLUMN always INTEGER NOT NULL DEFAULT 0;   -- the yes was for good
  CREATE INDEX approval_agent ON approval(agent_id, created_at);
  ALTER TABLE message ADD COLUMN waits INTEGER NOT NULL DEFAULT 0;     -- no turn has taken it yet
  CREATE INDEX message_run ON message(run_id) WHERE run_id IS NOT NULL;
  CREATE INDEX message_waits ON message(created_at) WHERE waits = 1;
  UPDATE message SET waits = 1 WHERE role = 'user' AND thread_id IN (SELECT id FROM thread WHERE kind = 'task' AND id NOT IN (SELECT thread_id FROM run));
  `,
  /* 10 */ `
  ALTER TABLE run DROP COLUMN mem_peak_bytes;
  ALTER TABLE run DROP COLUMN mem_peak_delta_bytes;
  `,
  /* 11 */ `
  ALTER TABLE run ADD COLUMN acted INTEGER NOT NULL DEFAULT 0;         -- a plugin changed something, or sent it
  -- the names of files can be looked for, too
  DELETE FROM message_fts;
  INSERT INTO message_fts (text, message_id, thread_id)
    SELECT m.text, m.id, m.thread_id FROM (
      SELECT id, thread_id, rowid AS n, trim(coalesce(context || char(10), '') || coalesce((
        SELECT group_concat(CASE p.value ->> '$.type' WHEN 'text' THEN p.value ->> '$.text' ELSE p.value ->> '$.name' END, char(10))
          FROM json_each(parts) p WHERE p.value ->> '$.type' IN ('text', 'file')), ''), char(10) || ' ') AS text FROM message
    ) m WHERE m.text <> '' ORDER BY m.n;
  `,
  /* 12 */ `
  -- email watches had two names for the same thing
  UPDATE watch SET match = replace(match, '"subjectContains":', '"subject":');
  `,
  /* 13 */ `
  -- what stands for a message where else the owner talks to igor (Matrix): each event that carries it, and those of the owner's reactions to it (emoji)
  CREATE TABLE channel_event (event_id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE, emoji TEXT);
  CREATE INDEX channel_event_message ON channel_event(message_id);
  `,
  /* 14 */ `
  -- which of the message's texts the event carries: an assistant's paragraphs go out one by one
  ALTER TABLE channel_event ADD COLUMN part INTEGER;
  `,
  /* 15 */ `
  -- what it sounds like when they call; NULL: like everybody's
  ALTER TABLE agent ADD COLUMN ringtone TEXT;
  `,
]

/** Messages from before step 7, where what only the model reads stood in the text: who wrote to it, a helper's report, that they're done on the computer, what began a task. */
function tellApart(db: DatabaseSync) {
  const messages = db
    .prepare(
      `SELECT m.id, m.source, m.parts ->> '$[0].text' AS text, m.thread_id AS thread, t.kind FROM message m JOIN thread t ON t.id = m.thread_id
        WHERE m.role IN ('user', 'system') AND m.source IN ('agent', 'system', 'takeover', 'schedule', 'watch') AND text IS NOT NULL`,
    )
    .all() as { id: string; source: string; text: string; thread: string; kind: string }[]
  const tell = (id: string, context: string, text: string, from: string | null = null) =>
    db.prepare('UPDATE message SET context = ?, parts = ?, from_agent = ? WHERE id = ?').run(context, JSON.stringify(text ? [{ type: 'text', text }] : []), from, id)
  /** all of it is the assistant's: nobody is shown it */
  const tellAll = (id: string, text: string) => {
    tell(id, text, '')
    db.prepare("UPDATE message SET role = 'system' WHERE id = ?").run(id)
  }
  for (const { id, source, text, thread, kind } of messages) {
    if (source === 'takeover') tellAll(id, text)
    else if (source === 'system') {
      if (/^(Helper (finished|failed|was stopped)\b|Your request for .+ to use the computer expired)/.test(text)) tellAll(id, text)
    } else if (source === 'agent') {
      const [head, name] = /^\[message from (.+), another of .+'s agents\](?=\n)/.exec(text) ?? []
      if (!head) continue
      const agent = db.prepare('SELECT id FROM agent WHERE name = ?').get(name) as { id: string } | undefined
      // one that has another name now, or is gone, still isn't the owner
      tell(id, head, text.slice(head.length + 1), agent?.id ?? name)
    } else if (kind === 'task') {
      const of = /^\[(?:recurring schedule|one-off schedule|watch) (\S+) /.exec(text)?.[1] ?? null
      db.prepare('UPDATE thread SET source = ?, source_id = ? WHERE id = ?').run(source, of, thread)
      const plan = of && (db.prepare(`SELECT task, ${source === 'watch' ? 'on_timeout' : 'NULL'} AS late FROM ${source} WHERE id = ?`).get(of) as { task: string; late: string | null } | undefined)
      const task = plan && [plan.task, plan.late].find((t) => t && text.endsWith(`\n\n${t}`))
      if (task) tell(id, text.slice(0, -task.length - 1), task)
    }
  }
}

/** what this igor writes; the database says which one it is in `user_version` */
export const DATA_VERSION = MIGRATIONS.length

let db: DatabaseSync | null = null

/** An older igor doesn't know what a newer one wrote, and could ruin it. */
export class NewerDataError extends Error {
  override message = 'A newer igor has been used here, and this older one could damage what it saved. Install the newest igor.'
}

/** The igor that runs now couldn't start again after this one changed its database. */
export class DataInUseError extends Error {
  override message = 'igor is running, and this is another version of it. Stop igor first.'
}

export function openDb(file = paths.db): DatabaseSync {
  if (db) return db
  db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;')
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  if (version > DATA_VERSION) {
    db.close()
    db = null
    throw new NewerDataError()
  }
  if (version > 0 && version < DATA_VERSION && file === paths.db && !lockHome()) {
    db.close()
    db = null
    throw new DataInUseError()
  }
  for (let i = version; i < DATA_VERSION; i++) {
    db.exec('BEGIN')
    try {
      const step = MIGRATIONS[i]
      if (typeof step === 'string') db.exec(step)
      else step(db)
      db.exec(`PRAGMA user_version = ${i + 1}`)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  return db
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error('db not opened')
  return db
}

export function tx<T>(fn: () => T, d = getDb()): T {
  d.exec('BEGIN')
  try {
    const r = fn()
    d.exec('COMMIT')
    return r
  } catch (e) {
    // on a full disk SQLite has done that itself, and what went wrong is `e`
    if (d.isTransaction) d.exec('ROLLBACK')
    throw e
  }
}

/** something couldn't be written because the Mac has no room left */
export const diskFull = (e: unknown): boolean => e instanceof Error && ((e as NodeJS.ErrnoException).code === 'ENOSPC' || /database or disk is full|no space left/i.test(e.message))

export const DISK_FULL = 'This Mac’s disk is full.'

export const now = () => new Date().toISOString()

export function kvGet<T>(key: string): T | null {
  const row = getDb().prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
  return row ? (JSON.parse(row.value) as T) : null
}

export function kvDelete(key: string) {
  getDb().prepare('DELETE FROM kv WHERE key = ?').run(key)
}

export function kvSet(key: string, value: unknown) {
  getDb().prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))
}
