// Going back to a backup. It is unpacked and looked at while igor goes on as ever, and takes the place of what is there when
// igor starts the next time, before anything is open. Whatever was there is moved aside, never deleted.
//
//   restore/opening   being unpacked; without the rest it is only a leftover
//   restore/next      ready to take its place
//   restore/old       what is there goes here first; there until all of it has, then it is before-restore/<when>
//
// So it can be cut short anywhere, and the next start goes on from there.
import fs from 'node:fs'
import path from 'node:path'
import { ensureHome, paths, rereadSettings, savedSettings, settings } from '../config'
import { openBackup, stays, withDb } from './archive'

const opening = path.join(paths.restore, 'opening')
const next = path.join(paths.restore, 'next')
const old = path.join(paths.restore, 'old')

/** Open a backup and have it ready for the next start. Throws a BackupError, and then nothing has changed. */
export async function prepareRestore(file: string, key: string): Promise<void> {
  ensureHome()
  fs.rmSync(paths.restore, { recursive: true, force: true })
  fs.mkdirSync(opening, { recursive: true, mode: 0o700 })
  try {
    const { home } = await openBackup(file, key, opening)
    moveIn(home)
    fs.mkdirSync(old)
    fs.renameSync(opening, next)
  } catch (e) {
    fs.rmSync(paths.restore, { recursive: true, force: true })
    throw e
  }
}

/** What says where it came from, says this home instead. */
function moveIn(from: string) {
  const start = [...from].length + 1
  withDb(path.join(opening, 'igor.db'), (db) => {
    const dataDir = `json_extract(config, '$.dataDir')`
    db.prepare(`UPDATE file SET path = ? || substr(path, ${start}) WHERE substr(path, 1, ${start}) = ?`).run(paths.home, `${from}/`)
    db.prepare(`UPDATE channel SET config = json_set(config, '$.dataDir', ? || substr(${dataDir}, ${start})) WHERE substr(${dataDir}, 1, ${start}) = ?`).run(paths.home, `${from}/`)
  })
  // the port is this machine's, and so is the computer, but for where it comes from and where it can be seen
  const file = path.join(opening, 'settings.json')
  const theirs = savedSettings(file)
  const { port, computer } = settings()
  const { imageRepo, viewHost, viewOrigin } = theirs.computer ?? {}
  // the same synced folder, in the home of who is here now
  const [was, is] = [`${path.dirname(from)}/`, `${path.dirname(paths.home)}/`]
  const folder = theirs.backups?.folder ?? ''
  const backups = { folder: folder.startsWith(was) ? is + folder.slice(was.length) : folder }
  fs.writeFileSync(file, JSON.stringify({ ...theirs, backups, port, computer: { ...computer, imageRepo, viewHost, viewOrigin } }, null, 2))
}

/** With igor's home to itself (service/lock.ts) and nothing open: put a backup that is ready in place. Was there one? */
export function finishRestore(): boolean {
  if (!fs.existsSync(next)) return false
  if (fs.existsSync(old)) {
    move(paths.home, old, stays)
    const when = new Date().toISOString().slice(0, 19).replaceAll(':', '-')
    fs.mkdirSync(paths.beforeRestore, { recursive: true, mode: 0o700 })
    fs.renameSync(old, path.join(paths.beforeRestore, when))
  }
  move(next, paths.home)
  fs.rmSync(paths.restore, { recursive: true, force: true })
  rereadSettings()
  ensureHome()
  return true
}

/** Folders stay, and what is in them moves: the computer's VM shares some of these very folders. */
function move(from: string, to: string, except: (rel: string) => boolean = () => false) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (except(e.name)) continue
    if (!e.isDirectory()) fs.renameSync(path.join(from, e.name), path.join(to, e.name))
    else {
      fs.mkdirSync(path.join(to, e.name), { recursive: true, mode: 0o700 })
      for (const n of fs.readdirSync(path.join(from, e.name))) if (!except(`${e.name}/${n}`)) fs.renameSync(path.join(from, e.name, n), path.join(to, e.name, n))
    }
  }
}
