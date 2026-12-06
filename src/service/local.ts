// The one place where a client on igor's own machine finds it without being told: the running server leaves
// its address in igor's home, and the key is beside it. Anywhere else a connection needs both given to it.
import fs from 'node:fs'
import path from 'node:path'
import type { Connection } from '@shared/client'
import { paths } from '../server/config'

/** <home>/server.json, written by the server that runs */
export interface RunningServer {
  pid: number
  /** its web app, for a browser on this machine */
  address: string
  /** its API. Not "localhost", which another program could answer on its other address (::1) */
  api: string
  /** what keeps it from starting, in plain words */
  problem: string | null
}

const FILE = path.join(paths.home, 'server.json')

/** The server says where it is, or why it can't be anywhere yet. */
export function announce(port: number, problem: string | null = null) {
  const me: RunningServer = { pid: process.pid, address: `http://localhost:${port}`, api: `http://127.0.0.1:${port}`, problem }
  const tmp = `${FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(me)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, FILE)
}

export function unannounce() {
  if (runningServer()?.pid === process.pid) fs.rmSync(FILE, { force: true })
}

/** What the last server said; it may be gone since. */
export function runningServer(): RunningServer | null {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch {
    return null
  }
}

/** The connection to the igor on this machine; null when it doesn't run. */
export function thisMachine(): Connection | null {
  const server = runningServer()
  // the key is for igor: not for whoever has its port after it
  if (!server || !isAlive(server.pid)) return null
  try {
    const key = fs.readFileSync(path.join(paths.secrets, 'local-key'), 'utf8').trim()
    return key ? { name: process.platform === 'darwin' ? 'This Mac' : 'This computer', address: server.api, key } : null
  } catch {
    return null
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}
