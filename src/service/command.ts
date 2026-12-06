// The `igor` command, for people who installed the app without Homebrew (its cask makes the same link): a link
// in a folder terminals look in, to the command inside the app. Never with an administrator's password.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { CommandStatus } from '@shared/types'
import { HOME, IS_APP, paths } from '../server/config'

export class CommandError extends Error {}

/** what the links point to, whichever folder the app is in */
const OURS = /\.app\/Contents\/Resources\/igor\/bin\/igor$/
const LOCAL_BIN = path.join(HOME, '.local/bin')
/** the first two are where every terminal looks (Homebrew's, where there is one) */
const FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', LOCAL_BIN]

const linkTarget = (file: string): string | null => {
  try {
    return fs.readlinkSync(file)
  } catch {
    return null
  }
}
const exists = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined
const isOurs = (file: string) => OURS.test(linkTarget(file) ?? '')

function canWrite(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Do new terminals look in this folder? Asks the person's own shell. */
function isOnPath(dir: string): boolean {
  if (dir !== LOCAL_BIN) return true
  try {
    const env = execFileSync(process.env.SHELL || '/bin/zsh', ['-l', '-c', '/usr/bin/env'], {
      encoding: 'utf8',
      timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    })
    return (/^PATH=(.*)$/m.exec(env)?.[1] ?? '').split(':').includes(dir)
  } catch {
    return false
  }
}

function pathHint(shell = path.basename(process.env.SHELL || 'zsh')): string {
  if (shell === 'fish') return 'fish_add_path ~/.local/bin'
  return `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/${shell === 'bash' ? '.bash_profile' : '.zprofile'}`
}

/** The links there are, also ones whose app has moved. */
export const commandLinks = (folders = FOLDERS) => folders.map((d) => path.join(d, 'igor')).filter(isOurs)

/** Null from source, where it is `bun igor`. */
export function commandStatus(folders = FOLDERS): CommandStatus | null {
  if (!IS_APP) return null
  const working = commandLinks(folders).find((f) => fs.existsSync(f)) ?? null
  const target = working ?? path.join(folders.slice(0, -1).find(canWrite) ?? folders.at(-1)!, 'igor')
  return { path: working, target, pathHint: isOnPath(path.dirname(target)) ? null : pathHint() }
}

export function linkCommand(folders = FOLDERS): CommandStatus {
  const status = commandStatus(folders)
  if (!status) throw new CommandError('From source the command is "bun igor".')
  if (exists(status.target) && !isOurs(status.target)) throw new CommandError(`There is already another program called igor at ${status.target}. Remove it first if you want this one there.`)
  fs.mkdirSync(path.dirname(status.target), { recursive: true })
  fs.rmSync(status.target, { force: true })
  fs.symlinkSync(path.join(paths.repo, 'bin/igor'), status.target)
  return { ...status, path: status.target }
}

/** The app was moved: links that led to where it was lead to where it is. */
export function repairLinks(folders = FOLDERS) {
  if (!IS_APP) return
  for (const file of commandLinks(folders)) {
    if (fs.existsSync(file) || !canWrite(path.dirname(file))) continue
    fs.rmSync(file)
    fs.symlinkSync(path.join(paths.repo, 'bin/igor'), file)
  }
}
