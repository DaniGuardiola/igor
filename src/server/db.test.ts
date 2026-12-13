import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-db-home-'))
process.env.IGOR_HOME = home
const { paths } = await import('./config')
const { NewerDataError, openDb } = await import('./db')

test("an older igor leaves a newer one's data alone", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-db-')), 'igor.db')
  const newer = new DatabaseSync(file)
  newer.exec('CREATE TABLE later (x); PRAGMA user_version = 10000')
  newer.close()
  assert.throws(() => openDb(file), NewerDataError)
  const after = new DatabaseSync(file)
  assert.deepEqual(
    after
      .prepare('SELECT name FROM sqlite_master')
      .all()
      .map((r) => r.name),
    ['later'],
  )
  after.close()
})

test('an assistant that was being set up in its chat: finished if it has a name, gone if it has none', () => {
  assert.equal(paths.agents, path.join(home, 'agents'))
  for (const folder of ['ada', 'assistant-1', 'assistant-2']) fs.mkdirSync(path.join(paths.agents, folder), { recursive: true })
  const old = new DatabaseSync(paths.db)
  old.exec(`
    CREATE TABLE agent (id TEXT PRIMARY KEY, name TEXT, folder TEXT, setup INTEGER, setup_ready INTEGER, self_edited_at TEXT);
    CREATE TABLE thread (id TEXT PRIMARY KEY, agent_id TEXT REFERENCES agent(id) ON DELETE CASCADE, kind TEXT, parent_thread_id TEXT, created_at TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, run_id TEXT, created_at TEXT);
    CREATE TABLE approval (id TEXT PRIMARY KEY, agent_id TEXT, created_at TEXT);
    CREATE TABLE schedule (id TEXT PRIMARY KEY, task TEXT);
    CREATE TABLE watch (id TEXT PRIMARY KEY);
    CREATE TABLE message_fts (thread_id TEXT);
    CREATE TABLE event (thread_id TEXT);
    CREATE TABLE run (thread_id TEXT);
    INSERT INTO agent VALUES ('done', 'Ada', 'ada', 0, 0, NULL), ('named', 'Bo', 'assistant-1', 1, 0, NULL), ('nameless', ' ', 'assistant-2', 1, 0, NULL);
    INSERT INTO thread SELECT 't-' || id, id, 'main', NULL, '2026-12-01T08:00:00.000Z' FROM agent;
    INSERT INTO message_fts SELECT id FROM thread;
    INSERT INTO event SELECT id FROM thread;
    INSERT INTO run SELECT id FROM thread;
    INSERT INTO thread VALUES ('later', 'done', 'task', NULL, '2026-12-01T08:00:00.000Z');
    INSERT INTO message VALUES ('asked', 't-done', 'user', NULL, ''), ('never begun', 'later', 'user', NULL, '');
    INSERT INTO schedule VALUES ('s-1', 'Remind Sam to water the plants');
    PRAGMA user_version = 5;
  `)
  old.close()
  const db = openDb()
  assert.deepEqual(
    db
      .prepare('SELECT * FROM agent')
      .all()
      .map((a) => ({ ...a })),
    [
      { id: 'done', name: 'Ada', folder: 'ada' },
      { id: 'named', name: 'Bo', folder: 'assistant-1' },
    ],
  )
  for (const of of ["id FROM thread WHERE kind = 'main'", 'thread_id FROM message_fts', 'thread_id FROM event', 'thread_id FROM run'])
    assert.deepEqual(
      db
        .prepare(`SELECT ${of}`)
        .all()
        .map((r) => Object.values(r)[0]),
      ['t-done', 't-named'],
      of,
    )
  assert.deepEqual(fs.readdirSync(paths.agents).sort(), ['ada', 'assistant-1'])
  // what igor didn't keep before: what's there counts as read, and has no title
  for (const t of db.prepare("SELECT read_at, source FROM thread WHERE kind = 'main'").all()) {
    assert.ok(Math.abs(Date.now() - Date.parse(String(t.read_at))) < 60_000)
    assert.equal(t.source, null)
  }
  assert.deepEqual({ ...db.prepare('SELECT title, paused FROM schedule').get() }, { title: '', paused: 0 })
  db.prepare('SELECT context, from_agent FROM message').all()
  assert.deepEqual({ ...db.prepare('SELECT id FROM message WHERE waits = 1').get() }, { id: 'never begun' })
  db.prepare('SELECT repeat, last_fired_at FROM watch').all()
})
