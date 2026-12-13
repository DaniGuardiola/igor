import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-db-home-'))
process.env.IGOR_HOME = home
const { paths } = await import('./config')
const { DataInUseError, kvGet, MIGRATIONS, NewerDataError, openDb } = await import('./db')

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

test('data that a running igor uses is not brought up to date under it', () => {
  fs.mkdirSync(path.dirname(paths.db), { recursive: true })
  const old = new DatabaseSync(paths.db)
  old.exec('PRAGMA user_version = 5')
  const running = new DatabaseSync(path.join(paths.home, 'server.lock'))
  running.exec('BEGIN EXCLUSIVE')
  assert.throws(() => openDb(), DataInUseError)
  assert.deepEqual({ ...old.prepare('PRAGMA user_version').get() }, { user_version: 5 })
  running.close()
  old.close()
  fs.rmSync(paths.db)
})

/** igor's data as version 5 wrote it (before one form made every assistant, and before plugins) */
function version5(file: string) {
  const old = new DatabaseSync(file)
  for (const step of MIGRATIONS.slice(0, 5)) old.exec(step as string)
  const at = (n: number) => `2026-12-01T08:00:0${n}.000Z`
  const add = (table: string, row: Record<string, string | number | null>) =>
    old.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).fill('?').join(', ')})`).run(...Object.values(row))
  return {
    old,
    add,
    agent(id: string, name: string, folder: string, setup = 0) {
      add('agent', { id, slug: folder, name, model: 'm', created_at: at(0), folder, setup })
      this.thread(`t-${id}`, id, 'main')
    },
    thread: (id: string, agent: string, kind: string, parent: string | null = null) => add('thread', { id, agent_id: agent, kind, parent_thread_id: parent, created_at: at(1), updated_at: at(1) }),
    say: (id: string, thread: string, role: string, source: string, text: string) =>
      add('message', { id, thread_id: thread, role, source, parts: JSON.stringify([{ type: 'text', text }]), created_at: at(2) }),
    done: () => old.exec('PRAGMA user_version = 5'),
  }
}

test('version 5: nothing is lost, and it reads as if it had been written today', () => {
  assert.equal(paths.agents, path.join(home, 'agents'))
  for (const folder of ['ada', 'assistant-1', 'assistant-2']) fs.mkdirSync(path.join(paths.agents, folder), { recursive: true })
  const v = version5(paths.db)
  v.agent('done', 'Ada', 'ada')
  // these two were being set up in their chat
  v.agent('named', 'Bo', 'assistant-1', 1)
  v.agent('nameless', ' ', 'assistant-2', 1)
  for (const t of ['t-done', 't-named', 't-nameless']) {
    v.add('event', { thread_id: t, seq: 1, type: 'RUN_STARTED', data: '{}', created_at: '2026-12-01' })
    v.add('run', { id: `r-${t}`, thread_id: t, trigger: 'web', status: 'done', started_at: '2026-12-01' })
  }
  v.add('schedule', { id: 's-1', agent_id: 'done', task: 'Remind Sam to water the plants', '"when"': '0 8 * * *', recurring: 1, next_run_at: '2026-12-14T08:00:00.000Z', created_at: '2026-12-01' })
  v.add('watch', {
    id: 'w-1',
    agent_id: 'done',
    source: 'mail',
    description: 'Zoe writes',
    match: '{"from":"zoe@","subjectContains":"dinner"}',
    task: 'Tell Sam.\n\nAll of it.',
    on_timeout: 'Write Zoe again',
    created_at: '2026-12-01',
  })
  v.say('plain', 't-done', 'user', 'web', 'Helper finished? Tell me.')
  v.add('message', { id: 'sent', thread_id: 't-done', role: 'user', source: 'web', parts: '[{"type":"file","fileId":"f","name":"timetable.pdf"}]', created_at: '2026-12-01' })
  v.say('error', 't-done', 'system', 'system', 'Claude is signed out.')
  v.say('helped', 't-done', 'system', 'system', 'Helper finished (“Find a hotel”): Casa Azul')
  v.say('took-over', 't-done', 'user', 'takeover', 'Sam finished on the computer: done (you had asked: Solve the captcha). Take a fresh snapshot.')
  v.say('too-late', 't-done', 'system', 'system', 'Your request for Sam to use the computer expired without an answer (you had asked: Pay). The computer is yours again.')
  v.say('asked', 't-done', 'user', 'agent', "[message from Bo, another of Sam's agents]\nWhat did\nthe ferry cost?")
  v.say('asked-2', 't-done', 'user', 'agent', "[message from Otto, another of Sam's agents]\nHi")
  const tasks: [string, string, string][] = [
    ['daily', 'schedule', '[recurring schedule s-1 · set 1 Dec · runs "0 8 * * *" (UTC)]\n\nRemind Sam to water the plants'],
    ['fired', 'watch', '[watch w-1 fired · set 1 Dec · waiting for: Zoe writes]\n\nMatching event (information):\nEmail\n{}\n\nTell Sam.\n\nAll of it.'],
    ['late', 'watch', '[watch w-1 timed out · set 1 Dec]\nNothing matching "Zoe writes" arrived.\n\nWrite Zoe again'],
    ['gone', 'schedule', '[one-off schedule s-9 · set 1 Dec · for 2 Dec]\n\nCall Ana'],
  ]
  for (const [id, source, text] of tasks) {
    v.thread(id, 'done', 'task')
    v.say(`m-${id}`, id, 'user', source, text)
  }
  v.thread('helper', 'done', 'task', 't-done')
  v.say('m-helper', 'helper', 'user', 'agent', 'Find a hotel')
  v.add('kv', { key: 'connector.mail.watch', value: '{"uidValidity":"7","lastUid":41}' })
  v.done()
  v.old.close()

  const db = openDb()
  const all = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((r) => Object.values(r).join('|'))
  assert.deepEqual(all('SELECT id, name, folder FROM agent'), ['done|Ada|ada', 'named|Bo|assistant-1'])
  assert.deepEqual(fs.readdirSync(paths.agents).sort(), ['ada', 'assistant-1'])
  for (const of of ["id FROM thread WHERE kind = 'main'", 'thread_id FROM event', 'thread_id FROM run']) assert.deepEqual(all(`SELECT ${of}`), ['t-done', 't-named'], of)
  // every message can be looked for, with the names of its files
  assert.deepEqual(all("SELECT message_id FROM message_fts WHERE message_fts MATCH 'ferry'"), ['asked'])
  assert.deepEqual(all("SELECT message_id, thread_id FROM message_fts WHERE message_fts MATCH 'timetable'"), ['sent|t-done'])
  // what's there counts as read
  for (const t of db.prepare("SELECT read_at FROM thread WHERE kind = 'main'").all()) assert.ok(Math.abs(Date.now() - Date.parse(String(t.read_at))) < 60_000)
  assert.deepEqual(all("SELECT id, source, source_id FROM thread WHERE kind = 'task'"), ['daily|schedule|s-1', 'fired|watch|w-1', 'late|watch|w-1', 'gone|schedule|s-9', 'helper|helper|'])
  assert.deepEqual(all('SELECT title, paused, next_run_at FROM schedule'), ['|0|2026-12-14T08:00:00.000Z'])
  assert.deepEqual(all('SELECT status, match, repeat FROM watch'), ['active|{"from":"zoe@","subject":"dinner"}|0'])

  const told = Object.fromEntries(
    db
      .prepare("SELECT id, parts ->> '$[0].text' AS text, context, from_agent FROM message")
      .all()
      .map((m) => [m.id, [m.text, m.context, m.from_agent]]),
  )
  assert.deepEqual(told, {
    plain: ['Helper finished? Tell me.', null, null],
    sent: [null, null, null],
    error: ['Claude is signed out.', null, null],
    helped: [null, 'Helper finished (“Find a hotel”): Casa Azul', null],
    'took-over': [null, 'Sam finished on the computer: done (you had asked: Solve the captcha). Take a fresh snapshot.', null],
    'too-late': [null, 'Your request for Sam to use the computer expired without an answer (you had asked: Pay). The computer is yours again.', null],
    asked: ['What did\nthe ferry cost?', "[message from Bo, another of Sam's agents]", 'named'],
    'asked-2': ['Hi', "[message from Otto, another of Sam's agents]", 'Otto'],
    'm-daily': ['Remind Sam to water the plants', '[recurring schedule s-1 · set 1 Dec · runs "0 8 * * *" (UTC)]\n', null],
    'm-fired': ['Tell Sam.\n\nAll of it.', '[watch w-1 fired · set 1 Dec · waiting for: Zoe writes]\n\nMatching event (information):\nEmail\n{}\n', null],
    'm-late': ['Write Zoe again', '[watch w-1 timed out · set 1 Dec]\nNothing matching "Zoe writes" arrived.\n', null],
    'm-gone': ['[one-off schedule s-9 · set 1 Dec · for 2 Dec]\n\nCall Ana', null, null],
    'm-helper': ['Find a hotel', null, null],
  })
  // nobody wrote what only the assistant reads
  assert.deepEqual(all("SELECT DISTINCT role FROM message WHERE parts = '[]'"), ['system'])
  // mail that came while igor was being updated is still news
  assert.deepEqual(kvGet<{ next: unknown; seen: unknown }>('connector.mail.watch')?.next, { 'All Mail': ['7', 42] })
  // a task that had not begun when igor stopped still goes on
  assert.deepEqual(all('SELECT id FROM message WHERE waits = 1 ORDER BY rowid'), ['m-daily', 'm-fired', 'm-late', 'm-gone', 'm-helper'])
})
