// Opening igor in a browser on its own machine without the key ever being in an address, a command line or the
// browser's history: a link that works once, within a minute, and gives the browser its cookie.
import crypto from 'node:crypto'
import { runningServer } from '../../service/local'
import { settings } from '../config'

const VALID_MS = 60_000
const codes = new Map<string, number>()

/** igor's address for a browser on its own machine; the cookie is for this host name */
export const localAddress = () => runningServer()?.address ?? `http://localhost:${settings().port}`

export function signInLink(now = Date.now()): string {
  for (const [code, until] of codes) if (until < now) codes.delete(code)
  const code = crypto.randomBytes(24).toString('base64url')
  codes.set(code, now + VALID_MS)
  return `${localAddress()}/?code=${code}`
}

export function takeCode(code: string, now = Date.now()): boolean {
  const until = codes.get(code) ?? 0
  codes.delete(code)
  return until >= now
}
