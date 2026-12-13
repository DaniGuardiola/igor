// Where backups are. Folders on this Mac that outlive it are the ones some app keeps somewhere else too, and other disks:
// macOS has them all in two places, so none of it is asked of those apps.
import fs from 'node:fs'
import path from 'node:path'
import type { BackupPlace, FoundBackup } from '@shared/types'
import { HOME, readSecret, settings } from '../config'
import { BackupError, explain, parseName, short, tagOf } from './archive'

/** the secret with the recovery key */
export const KEY = 'backup-key'
/** igor makes this one in whatever folder the owner picks */
export const FOLDER = 'igor backups'
const ENDING = '.tar.gz.age'

const ICLOUD = path.join(HOME, 'Library/Mobile Documents/com~apple~CloudDocs')
const CLOUDS = path.join(HOME, 'Library/CloudStorage')
const DISKS = '/Volumes'
/** what the folders in CloudStorage start with. Google's has the files one further in. */
const NAMES: Record<string, string> = { ProtonDrive: 'Proton Drive', Dropbox: 'Dropbox', OneDrive: 'OneDrive', GoogleDrive: 'Google Drive', Box: 'Box' }

const inside = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`)

/** "Dropbox (9-13-26 10:29 PM)": what macOS leaves of one that was signed out. Nothing in it goes anywhere any more. */
const LEFT_OVER = / \(\d+\D\d.*\)$/

/** What to call the place a folder is in. */
export function placeOf(folder: string): Omit<BackupPlace, 'path'> {
  if (inside(ICLOUD, folder)) return { name: 'iCloud Drive', icon: 'cloud', detail: null }
  if (inside(CLOUDS, folder) && folder !== CLOUDS) {
    // "ProtonDrive-sam@proton.me-folder"
    const [app, ...account] = path.relative(CLOUDS, folder).split('/')[0]!.split('-')
    return { name: NAMES[app!] ?? app!, icon: 'cloud', detail: account.find((a) => a.includes('@')) ?? null }
  }
  if (inside(DISKS, folder) && folder !== DISKS) return { name: path.relative(DISKS, folder).split('/')[0]!, icon: 'hard-drive', detail: null }
  return { name: short(folder), icon: 'folder', detail: null }
}

export async function places(): Promise<BackupPlace[]> {
  const ls = (dir: string) => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
  const writable = async (p: string) =>
    (await fs.promises.access(p, fs.constants.W_OK).then(
      () => true,
      () => false,
    ))
      ? [{ path: p, ...placeOf(p) }]
      : []
  const clouds = (await ls(CLOUDS)).filter((e) => e.isDirectory() && !LEFT_OVER.test(e.name)).map((e) => path.join(CLOUDS, e.name, e.name.startsWith('GoogleDrive') ? 'My Drive' : ''))
  // this Mac's own disk is a link there, and an app's disk image can't be written to
  const disks = (await ls(DISKS)).filter((e) => e.isDirectory()).map((e) => path.join(DISKS, e.name))
  return (await Promise.all([ICLOUD, ...clouds, ...disks].map(writable))).flat()
}

export function wholePath(typed: string): string {
  const p = typed.trim().replace(/^~(?=\/|$)/, HOME)
  if (!path.isAbsolute(p)) throw new BackupError('Enter the whole path, like ~/Backups.')
  return path.resolve(p)
}

/** The backups there are, newest first: in the folder igor uses and the usual places, or in this folder, or just this file. */
export async function found(typed?: string): Promise<FoundBackup[]> {
  const saved = settings().backups.folder
  const where = typed ? wholePath(typed) : null
  const folders = where ? [where, path.join(where, FOLDER)] : [...new Set([...(saved ? [saved] : []), ...(await places()).map((p) => path.join(p.path, FOLDER))])]
  const own = readSecret(KEY)
  const files: string[] = where?.endsWith(ENDING) ? [where] : []
  for (const dir of files.length ? [] : folders) {
    const names = await fs.promises.readdir(dir).catch((e) => {
      // the one they named has to be there; the others are only guesses
      if (dir === where) throw explain(e, dir)
      return []
    })
    files.push(...names.filter((n) => n.endsWith(ENDING)).map((n) => path.join(dir, n)))
  }
  const all = await Promise.all(
    files.map(async (file): Promise<FoundBackup> => {
      const { size, mtime } = await fs.promises.stat(file).catch((e) => Promise.reject(explain(e, file)))
      const named = parseName(path.basename(file))
      return { file, place: placeOf(path.dirname(file)).name, at: (named?.at ?? mtime).toISOString(), sizeBytes: size, needsKey: !own || named?.tag !== tagOf(own) }
    }),
  )
  return all.sort((a, b) => b.at.localeCompare(a.at))
}
