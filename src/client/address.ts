// igor's address: what somebody may type, and what answers there. The Mac app does the same (macos/Logic.swift), and both are
// tried on the one list in shared/address.json, which has the words, too.
import list from '@shared/address.json'
import type { ServiceStatus } from '@shared/types'

type Word = keyof typeof list.words

const orNull = <T>(f: () => T): T | null => {
  try {
    return f()
  } catch {
    return null
  }
}

export type Found =
  | { is: 'igor'; status: ServiceStatus }
  /** Cloudflare Access asks who this is */
  | { is: 'signIn' }
  /** igor, and it doesn't let this client in */
  | { is: 'closed' }
  | { is: 'moved'; to: string }
  /** silent: there is such an address, and no answer at all, not even from the tunnel in front of igor */
  | { is: 'other' | 'nobody' | 'silent' | 'offline' | 'unsafe' }

/** The address in what was typed, or what's wrong with it. igor is always at its top. */
export function typed(text: string): { address: string } | { problem: string } {
  const t = text.trim()
  const wrong = (word: Word) => ({ problem: list.words[word] })
  const url = orNull(() => new URL(t.includes('://') ? t : `https://${t}`))
  if (!url || /[\s\\]/.test(t) || !/^https?:$/.test(url.protocol) || !isHostName(url.hostname, t)) return wrong('notAnAddress')
  if (url.username || url.password) return wrong('hasPassword')
  if (isThisMachine(url.hostname) || (url.protocol === 'http:' && url.port)) return wrong('notHttps')
  // that port is http's: a left-over, as in http://igor.example.com:80
  return { address: `https://${url.port === '80' ? url.hostname : url.host}` }
}

/** Numbers are an address as everybody writes it (1.2.3.4), not one of the other ways a computer understands. */
const isHostName = (host: string, text: string) => (/^(\d+\.){3}\d+$/.test(host) ? text.includes(host) : /^\[.*\]$/.test(host) || /^([a-z0-9_-]+\.)*[a-z_-][a-z0-9_-]*\.?$/.test(host))
const isThisMachine = (host: string) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(host)

/** What GET /api/service said at an address */
export function answer(asked: string, status: number, headers: Headers, text: string): Found {
  const body = orNull(() => JSON.parse(text) as Record<string, unknown> | null)
  if (status === 200) return typeof body?.background === 'boolean' && typeof body.address === 'string' ? { is: 'igor', status: body as unknown as ServiceStatus } : { is: 'other' }
  const location = status >= 300 && status < 400 && headers.get('location')
  const to = location ? orNull(() => new URL(location, asked)) : null
  if (/cloudflare-access/i.test(headers.get('www-authenticate') ?? '') || to?.pathname.startsWith('/cdn-cgi/access/')) return { is: 'signIn' }
  if (status === 401 && (body?.code === 'sign-in' || body?.code === 'removed')) return { is: 'closed' }
  const here = new URL(asked)
  if (to?.protocol === 'https:' && to.origin !== here.origin && (to.hostname === here.hostname || to.pathname === here.pathname)) return { is: 'moved', to: to.origin }
  return { is: status >= 500 ? 'nobody' : 'other' }
}

export interface Looks {
  /** what lets this client in at that very address, and only there */
  headers(address: string): Record<string, string>
  isOnline(): Promise<boolean>
}

/** Who is at this address, or at the one it leads to? */
export async function look(address: string, { headers, isOnline }: Looks, hops = 3): Promise<{ address: string; found: Found }> {
  const asked = `${address}/api/service`
  const ctrl = new AbortController()
  const timeout = setTimeout(() => ctrl.abort(), 10_000)
  let found: Found
  try {
    // with that header Access says who it is, instead of leading to its page
    const res = await fetch(asked, { headers: { ...headers(address), 'x-requested-with': 'XMLHttpRequest' }, redirect: 'manual', credentials: 'omit', signal: ctrl.signal })
    found = answer(asked, res.status, res.headers, await res.text())
  } catch (e) {
    const isSilent = ctrl.signal.aborted || /SocketTimeout/.test(String(e))
    found = { is: /SSLHandshake|SSLPeerUnverified/.test(String(e)) ? 'unsafe' : !(await isOnline()) ? 'offline' : isSilent ? 'silent' : 'nobody' }
  } finally {
    clearTimeout(timeout)
  }
  if (found.is !== 'moved') return { address, found }
  return hops > 0 ? look(found.to, { headers, isOnline }, hops - 1) : { address, found: { is: 'other' } }
}

/** Why igor can't be shown at this address; null when it can, maybe after a sign-in. */
export const complaint = (address: string, { is }: Found): string | null =>
  is === 'igor' || is === 'signIn' ? null : list.words[is === 'moved' ? 'other' : is].replace('{name}', new URL(address).host)

/** One of igor's pages, at its address; null when that isn't what it is. Any app and any web page can ask the phone's app for one. */
export function pageAt(address: string, path: string): string | null {
  const url = orNull(() => new URL(path, `${address}/`))
  // there is nothing to look at, and a link to /cdn-cgi/access/logout signs the owner out everywhere
  const isPage = url?.origin === address && orNull(() => !/^\/+(api|cdn-cgi)(\/|$)/i.test(decodeURIComponent(url.pathname)))
  return isPage ? url.href : null
}
