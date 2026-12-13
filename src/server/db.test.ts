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
    CREATE TABLE thread (id TEXT PRIMARY KEY, agent_id TEXT REFERENCES agent(id) ON DELETE CASCADE);
    CREATE TABLE message_fts (thread_id TEXT);
    CREATE TABLE event (thread_id TEXT);
    CREATE TABLE run (thread_id TEXT);
    INSERT INTO agent VALUES ('done', 'Ada', 'ada', 0, 0, NULL), ('named', 'Bo', 'assistant-1', 1, 0, NULL), ('nameless', ' ', 'assistant-2', 1, 0, NULL);
    INSERT INTO thread SELECT 't-' || id, id FROM agent;
    INSERT INTO message_fts SELECT id FROM thread;
    INSERT INTO event SELECT id FROM thread;
    INSERT INTO run SELECT id FROM thread;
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
  for (const of of ['id FROM thread', 'thread_id FROM message_fts', 'thread_id FROM event', 'thread_id FROM run'])
    assert.deepEqual(
      db
        .prepare(`SELECT ${of}`)
        .all()
        .map((r) => Object.values(r)[0]),
      ['t-done', 't-named'],
      of,
    )
  assert.deepEqual(fs.readdirSync(paths.agents).sort(), ['ada', 'assistant-1'])
})
