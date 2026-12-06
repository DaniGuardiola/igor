// Access control: a request needs a valid Cloudflare Access JWT, or the local key
// (~/.igor/secrets/local-key) in the x-igor-key header or the igor_key cookie.
//
// Being "local" proves nothing: the agents' computer reaches 127.0.0.1:7420 through Colima's host
// forwarding and can send any Host header, and cloudflared connects from 127.0.0.1 too.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { paths, settings } from '../config'
import { logger } from '../log'

const log = logger('auth')

type HeaderGetter = (name: string) => string | undefined | null

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** Hostname part of a Host header ("127.0.0.1:7420" → "127.0.0.1", "[::1]:7420" → "[::1]"). */
export function hostName(host: string | undefined | null): string {
  if (!host) return ''
  const h = host.trim().toLowerCase()
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1)
  return h.split(':')[0]
}

/**
 * Host is localhost and there are no Cloudflare headers. NOT proof of anything on its own (the
 * computer container can send this); use it only to narrow what an already-authorized request gets.
 */
export function isLocalRequest(get: HeaderGetter): boolean {
  if (!LOCAL_HOSTS.has(hostName(get('host')))) return false
  return !get('cf-ray') && !get('cf-connecting-ip') && !get('cf-access-jwt-assertion')
}

export const isLoopback = (addr: string | undefined | null) =>
  !!addr && (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1')

/** Every value of a cookie in a Cookie header (a page of another port can add one of the same name). */
export function cookieValues(cookieHeader: string | undefined | null, name: string): string[] {
  const values: string[] = []
  for (const part of (cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() !== name) continue
    try {
      values.push(decodeURIComponent(part.slice(i + 1).trim()))
    } catch {}
  }
  return values
}

/** The CF_Authorization cookie value, if any. */
export const accessCookie = (cookieHeader: string | undefined | null) => cookieValues(cookieHeader, 'CF_Authorization')[0] ?? null

export const LOCAL_KEY_FILE = 'local-key'
export const LOCAL_KEY_HEADER = 'x-igor-key'
export const LOCAL_KEY_COOKIE = 'igor_key'

let localKeyCache: { file: string; key: string } | null = null

/**
 * The local key: random, created on first use at ~/.igor/secrets/local-key (0600). Local tools send it
 * as `x-igor-key`; a browser on this machine gets it as the igor_key cookie through a sign-in link
 * (sign-in-link.ts).
 */
export function localKey(): string {
  const file = path.join(paths.secrets, LOCAL_KEY_FILE)
  if (localKeyCache?.file === file) return localKeyCache.key
  fs.mkdirSync(paths.secrets, { recursive: true, mode: 0o700 })
  let key = ''
  try {
    key = fs.readFileSync(file, 'utf8').trim()
  } catch {}
  if (key.length < 32) {
    key = crypto.randomBytes(32).toString('base64url')
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, key, { mode: 0o600 })
    fs.renameSync(tmp, file)
  }
  try {
    fs.chmodSync(file, 0o600)
  } catch {}
  localKeyCache = { file, key }
  return key
}

/** Constant-time comparison against the local key. */
export function isLocalKey(candidate: string | null | undefined, key = localKey()): boolean {
  if (!candidate) return false
  const a = crypto.createHash('sha256').update(candidate).digest()
  const b = crypto.createHash('sha256').update(key).digest()
  return crypto.timingSafeEqual(a, b)
}

/** Does the request present the local key (header or cookie)? */
export const hasLocalKey = (get: HeaderGetter) => {
  const header = get(LOCAL_KEY_HEADER)
  return header ? isLocalKey(header) : cookieValues(get('cookie'), LOCAL_KEY_COOKIE).some((v) => isLocalKey(v))
}

export interface AccessVerifier {
  /** resolves to the signed-in email (or 'ok'), or null when the token is missing or invalid */
  verify(token: string | null): Promise<string | null>
}

export function createAccessVerifier(opts?: { teamDomain: string; aud: string; jwks?: JWTVerifyGetKey }): AccessVerifier {
  let jwks: JWTVerifyGetKey | null = opts?.jwks ?? null
  let jwksFor = ''
  return {
    async verify(token) {
      if (!token) return null
      const { teamDomain, aud } = opts ?? settings().access
      if (!teamDomain || !aud) return null // Access isn't set up: only the local key gets in
      const issuer = teamDomain.replace(/\/+$/, '')
      if (!jwks || (!opts?.jwks && jwksFor !== issuer)) {
        jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), { timeoutDuration: 5000, cooldownDuration: 30_000 })
        jwksFor = issuer
      }
      try {
        const { payload } = await jwtVerify(token, jwks, { audience: aud, issuer })
        return typeof payload.email === 'string' ? payload.email : 'ok'
      } catch (e) {
        log.debug('access token rejected', e instanceof Error ? e.message : e)
        return null
      }
    },
  }
}

/** A valid Cloudflare Access JWT in the header or the CF_Authorization cookie? */
export async function hasAccessToken(get: HeaderGetter, verifier: AccessVerifier): Promise<boolean> {
  const token = get('cf-access-jwt-assertion') || accessCookie(get('cookie'))
  return (await verifier.verify(token ?? null)) !== null
}

/** How a request got in: 'key' (presented the local key), 'access' (valid Access JWT), or null. */
export async function authenticate(get: HeaderGetter, verifier: AccessVerifier): Promise<'key' | 'access' | null> {
  if (hasLocalKey(get)) return 'key'
  return (await hasAccessToken(get, verifier)) ? 'access' : null
}

/** Is this request allowed in? (the local key, or a valid Access token in the header or cookie) */
export async function isAuthorized(get: HeaderGetter, verifier: AccessVerifier): Promise<boolean> {
  return (await authenticate(get, verifier)) !== null
}

/** The live view's host (settings().computer.viewHost)? Only the live view is served there. */
export const isViewHost = (host: string | undefined | null) => {
  const h = hostName(host)
  return !!h && h === settings().computer.viewHost.toLowerCase()
}

/**
 * A page of another site or port asking for igor's data with the owner's cookies. The local live view
 * shares igor's host name, so a same-site cookie reaches igor from there. Following a link is fine.
 */
export function fromElsewhere(get: HeaderGetter): boolean {
  const site = get('sec-fetch-site')
  return (site === 'same-site' || site === 'cross-site') && get('sec-fetch-mode') !== 'navigate'
}

/** Cross-site request guard for state-changing requests: an Origin, when sent, must match Host. */
export function sameOrigin(get: HeaderGetter): boolean {
  const origin = get('origin')
  if (!origin || origin === 'null') return !origin
  try {
    return new URL(origin).host.toLowerCase() === (get('host') ?? '').toLowerCase()
  } catch {
    return false
  }
}
