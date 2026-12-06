// One server per home, whoever starts it: two would fight over the database, the computer and every bot.
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { paths } from '../server/config'

let held: DatabaseSync | null = null

/**
 * Take igor's home for this process, until it ends (however it ends). False: another server has it.
 * Node can't lock files itself; SQLite does, with a lock the system drops when the process is gone.
 */
export function lockHome(): boolean {
  if (held) return true
  const db = new DatabaseSync(path.join(paths.home, 'server.lock'))
  try {
    db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE')
  } catch (e) {
    db.close()
    if (/locked|busy/i.test(String(e))) return false
    throw e
  }
  held = db
  return true
}
