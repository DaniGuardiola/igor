import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from './config'

function open(...args: string[]): Promise<boolean> {
  const child = spawn(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', args, { stdio: 'ignore' })
  return new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}

/** The browser of igor's own machine. An object, so that tests can be one. */
export const browser = { open: (url: string) => open(url) }

export interface MacApp {
  /** bundle id */
  id: string
  /** as its file is called, without .app */
  file: string
}

/** Apps on igor's own machine; an object for the same reason. */
export const apps = {
  /** start it, or bring it to the front */
  open: (app: MacApp) => open('-b', app.id),
  async installed(app: MacApp): Promise<boolean> {
    if (['/Applications', path.join(HOME, 'Applications')].some((dir) => fs.existsSync(path.join(dir, `${app.file}.app`)))) return true
    return new Promise((resolve) => execFile('/usr/bin/mdfind', [`kMDItemCFBundleIdentifier == '${app.id}'`], { timeout: 2000 }, (e, out) => resolve(!e && out.trim() !== '')))
  },
}
