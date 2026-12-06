// igor's files can change under it: the app is updated, moved, or thrown away while this server runs. Whoever
// did it (the app's own update, Homebrew, somebody in the Finder), the server sees to the rest by itself.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { openApp } from '../service/install'
import { paths } from './config'
import { logger } from './log'

const log = logger('app')

export interface Change {
  /** another version is in its place: start again from it. Asked again and again, until it is a good moment. */
  updated(): void
  /** the app is somewhere else now: go on from there. Asked again, too. */
  moved(to: string): void
  /** the app is gone, or igor's own folder is: stop, turn the computer off, leave nothing behind */
  gone(): void
}

/** Where a folder is now, by its identity instead of its name; null when it was deleted. */
export function folderNow(id: { dev: number; ino: number }): string | null {
  try {
    return execFileSync('/bin/pwd', ['-P'], { cwd: `/.vol/${id.dev}/${id.ino}`, encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

const isTrash = (p: string) => /\/\.Trash(es)?\//.test(p)

/** While an app is replaced its place is empty for a moment, and the old one may be in some other folder. */
const PATIENCE_MS = 30_000

export function watchFiles(on: Change, o: { app?: string; home?: string; everyMs?: number; patienceMs?: number } = {}) {
  const app = o.app ?? paths.repo
  const home = o.home ?? paths.home
  const stat = (...file: string[]) => fs.statSync(path.join(...file), { throwIfNoEntry: false })
  const mine = stat(app, 'version.json')
  const folder = stat(app)
  let missingSince = 0

  const gone = () => {
    clearInterval(timer)
    on.gone()
  }
  const check = () => {
    if (!stat(home)) return gone()
    const now = stat(app, 'version.json')
    if (now && mine && now.ino === mine.ino && now.mtimeMs === mine.mtimeMs) {
      missingSince = 0
      return
    }
    // a copy in progress: what igor is started with is there, too
    if (now && stat(app, 'bin/bun') && stat(app, 'server/main.mjs')) return on.updated()
    missingSince ||= Date.now()
    if (Date.now() - missingSince < (o.patienceMs ?? PATIENCE_MS)) return
    const to = folder && folderNow(folder)
    if (to && to !== app && !isTrash(to) && stat(to, 'bin/igor')) on.moved(to)
    else gone()
  }
  const timer = setInterval(check, o.everyMs ?? 5_000)
  timer.unref()
  return () => clearInterval(timer)
}

/** Let the igor in `folder` take over as the background one: it ends this server and starts its own. */
export function handOver(folder: string) {
  log.info(`the app was moved to ${folder}: going on from there`)
  spawn(path.join(folder, 'bin/igor'), ['start'], { detached: true, stdio: 'ignore' }).unref()
}

const DAY_MS = 24 * 60 * 60_000

/**
 * Updates are the app's work (Sparkle, macos/Updates.swift), and nobody may open it for weeks. So igor opens it
 * once a day, out of sight and only for that. A new one (-n): one that is open has no use for this, and this one
 * ends at once then.
 */
export function lookForUpdates(app: string) {
  const look = () => spawn('/usr/bin/open', ['-n', '-g', '-j', ...openApp(app), '--args', '--look-for-update'], { stdio: 'ignore' }).on('error', (e) => log.warn("couldn't look for an update", e))
  // not with everything else that happens at login
  setTimeout(look, 15 * 60_000).unref()
  setInterval(look, DAY_MS).unref()
}
