// Opening igor in the browser of this Mac, with its key (`pnpm open`, and `pnpm start` the first time).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { paths, settings } from './config'

/** igor's address on this Mac; the browser keeps the key in a cookie for this host name */
export const localUrl = () => `http://localhost:${settings().port}`

const readKey = (): string | null => {
  try {
    return fs.readFileSync(path.join(paths.secrets, 'local-key'), 'utf8').trim() || null
  } catch {
    return null
  }
}

/** Does igor answer on this Mac? (it talks to no local caller without its key) */
export async function answering(): Promise<boolean> {
  const key = readKey()
  if (!key) return false
  try {
    const res = await fetch(`http://127.0.0.1:${settings().port}/api/profile`, { headers: { 'x-igor-key': key }, signal: AbortSignal.timeout(3_000) })
    return res.ok
  } catch {
    return false
  }
}

export async function waitAnswering(ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (!(await answering())) {
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 500))
  }
  return true
}

/** Open igor in the default browser. The address has the key in it: never print or log it. */
export async function openBrowser(): Promise<boolean> {
  const key = readKey()
  if (!key) return false
  const child = spawn('open', [`${localUrl()}/?key=${encodeURIComponent(key)}`], { stdio: 'ignore' })
  return new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}
