// Folders on this Mac that outlive it: the ones some app keeps somewhere else too, and other disks. None of it is asked of
// those apps; macOS has them all in two places.
import fs from 'node:fs'
import path from 'node:path'
import type { BackupPlace } from '@shared/types'
import { HOME } from '../config'
import { short } from './archive'

const ICLOUD = path.join(HOME, 'Library/Mobile Documents/com~apple~CloudDocs')
const CLOUDS = path.join(HOME, 'Library/CloudStorage')
const DISKS = '/Volumes'
/** what the folders in CloudStorage start with. Google's has the files one further in. */
const NAMES: Record<string, string> = { ProtonDrive: 'Proton Drive', Dropbox: 'Dropbox', OneDrive: 'OneDrive', GoogleDrive: 'Google Drive', Box: 'Box' }

const inside = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`)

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
  const clouds = (await ls(CLOUDS)).filter((e) => e.isDirectory()).map((e) => path.join(CLOUDS, e.name, e.name.startsWith('GoogleDrive') ? 'My Drive' : ''))
  // this Mac's own disk is a link there, and an app's disk image can't be written to
  const disks = (await ls(DISKS)).filter((e) => e.isDirectory()).map((e) => path.join(DISKS, e.name))
  return (await Promise.all([ICLOUD, ...clouds, ...disks].map(writable))).flat()
}
