// `igor backup` asks the igor that runs for one. `igor restore` does it itself, as there may be no igor yet.
import path from 'node:path'
import { request, type Connection } from '@shared/client'
import type { BackupStatus } from '@shared/types'
import { paths, readSecret } from '../server/config'
import { BackupError, readKey, short } from '../server/backups/archive'
import { found, KEY } from '../server/backups/places'
import { finishRestore, prepareRestore } from '../server/backups/restore'
import { COMMAND } from '../service/install'
import { lockHome } from '../service/lock'
import * as service from '../service/service'
import { askText, askYesNo, canAsk, CliError, during, note, plain, print, readStdin } from './terminal'

const megabytes = (n: number) => `${Math.max(0.1, n / 1e6).toLocaleString('en', { maximumFractionDigits: n < 1e7 ? 1 : 0 })} MB`
const when = (at: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' }).format(new Date(at))

export async function backup(c: Connection, o: { to?: string }): Promise<void> {
  if (o.to !== undefined) {
    const folder = o.to.startsWith('~') ? o.to : path.resolve(o.to)
    const { key } = await request<{ key: string | null }>(c, '/api/backups', { method: 'PUT', body: { folder } })
    if (key) print(`Recovery key: ${key}\nKeep it somewhere else. Without it nobody can open your backups, and it isn't shown again.\n`)
  } else {
    if (!(await request<BackupStatus>(c, '/api/backups')).folder) throw new CliError(`There is no folder for backups yet. Choose one: ${COMMAND} backup --to <folder>`, 2)
    await request(c, '/api/backups/run', { method: 'POST' })
  }
  const status = await during('Backing up…', async () => {
    for (;;) {
      const s = await request<BackupStatus>(c, '/api/backups')
      if (!s.running) return s
      await new Promise((r) => setTimeout(r, 300))
    }
  })
  if (status.error) throw new CliError(status.error)
  print(`Backed up to ${plain(short(status.folder!.path))} (${megabytes(status.last!.sizeBytes)}).`)
}

export async function restore(which: string | undefined, o: { yes: boolean }): Promise<void> {
  try {
    const [newest] = await found(which === undefined || which.startsWith('~') ? which : path.resolve(which))
    if (!newest) throw new CliError(which ? `There is no backup in ${plain(which)}.` : `No backup found. Say where it is: ${COMMAND} restore <folder or backup>`)
    print(`${plain(short(newest.file))}\n${when(newest.at)}, ${megabytes(newest.sizeBytes)}`)
    const key = newest.needsKey ? readKey((await readStdin(false)) || (await askText('Recovery key:')) || '') : readSecret(KEY)
    if (!key) throw new CliError('It needs its recovery key: type it here, or pipe it in.', 2)
    if (!o.yes) {
      if (!canAsk()) throw new CliError('Nothing was restored. Add --yes to do it without a question.', 2)
      if (!(await askYesNo(`\nGo back to it? What igor has now is moved to ${short(paths.beforeRestore)}.`))) return note('Nothing was restored.')
    }
    await during('Opening it…', () => prepareRestore(newest.file, key))
  } catch (e) {
    if (e instanceof BackupError) throw new CliError(e.message)
    throw e
  }
  if (lockHome()) {
    finishRestore()
    return print(`It's back. Start igor with "${COMMAND} start".`)
  }
  const running = await service.ask()
  if (running && !running.background) return print("It's ready. Stop the igor that runs in a terminal and start it again: it comes back with it.")
  await during('Starting igor with it…', () => service.restart())
  print("It's back, and igor is running.")
}
