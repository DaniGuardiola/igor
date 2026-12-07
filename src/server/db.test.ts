import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { NewerDataError, openDb } from './db'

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
