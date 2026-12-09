// Signing in to a Matrix account for an assistant: which server an ID belongs to, how one gets in there, and what a
// channel needs afterwards: end-to-end encryption on a device of its own, cross-signed by its account so the owner's app
// trusts it, and the session (token + crypto store) under channels/<id>/. A password is used once and never kept.
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { customAlphabet } from 'nanoid'
import { paths } from '../../config'
import { FlowStopped, type ConnectFlow } from '../../flow'
import { logger } from '../../log'
import { ChannelError, deviceVerified, openMatrixSession, type MatrixSession } from './client'
import { setupCrossSigning } from './cross-signing'
import { MatrixAccountError } from './errors'
import type { MatrixChannelConfig } from './store'

const log = logger('matrix')
const TIMEOUT_MS = 20_000

type Fetch = typeof fetch

/** `name`: as its people know it ("matrix.org"); `base`: where it answers */
export interface Homeserver {
  name: string
  base: string
}

/** "@helper:matrix.org" → "matrix.org" */
export const serverName = (userId: string) => userId.slice(userId.indexOf(':') + 1)

/** The server behind an ID: where it says it is at its own name, else right there. */
export async function findServer(name: string, fetchImpl: Fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<Homeserver> {
  let base: unknown
  try {
    // the one request that follows redirects: some servers keep this at www (nothing secret goes along)
    const res = await fetchImpl(`https://${name.replace(/:\d+$/, '')}/.well-known/matrix/client`, { signal: AbortSignal.timeout(timeoutMs) })
    if (res.ok) base = ((await res.json()) as { 'm.homeserver'?: { base_url?: unknown } })?.['m.homeserver']?.base_url
  } catch {}
  const url = typeof base === 'string' && URL.canParse(base) ? new URL(base) : null
  const plain = url?.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
  return { name, base: plain ? url.origin : `https://${name}` }
}

/** redirects are refused: these carry passwords and tokens */
async function call(server: Homeserver, p: string, init: RequestInit = {}, fetchImpl: Fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<{ status: number; body: any }> {
  let res: Response
  try {
    res = await fetchImpl(`${server.base}/_matrix/client/v3${p}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    throw new MatrixAccountError(`${server.name} doesn’t answer. Try again in a moment.`)
  }
  if (res.status >= 500) throw new MatrixAccountError(`${server.name} doesn’t answer. Try again in a moment.`)
  return { status: res.status, body: await res.json().catch(() => null) }
}

/** How one can sign in there: on its own page, or with a password typed in igor. */
export async function signInWays(server: Homeserver, fetchImpl?: Fetch): Promise<{ browser: boolean; password: boolean }> {
  const { body } = await call(server, '/login', {}, fetchImpl)
  if (!Array.isArray(body?.flows)) throw new MatrixAccountError(`${server.name} isn’t a Matrix server.`)
  const has = (type: string) => body.flows.some((f: { type?: unknown }) => f?.type === type)
  return { browser: has('m.login.sso'), password: has('m.login.password') }
}

/** The server's own sign-in page. It sends the browser to `back` with a `loginToken`. */
export function signInPage(server: Homeserver, back: string, action: 'login' | 'register'): string {
  return `${server.base}/_matrix/client/v3/login/sso/redirect?${new URLSearchParams({ redirectUrl: back, action })}`
}

/** false: the server knows its people, and not this one. A server that doesn't say (or doesn't answer) is no reason to doubt it. */
export async function personExists(userId: string, fetchImpl: Fetch = fetch): Promise<boolean> {
  try {
    const server = await findServer(serverName(userId), fetchImpl, 5_000)
    const { status, body } = await call(server, `/profile/${encodeURIComponent(userId)}`, {}, fetchImpl, 5_000)
    return !(status === 404 && (body?.errcode === 'M_NOT_FOUND' || body?.errcode === 'M_UNKNOWN'))
  } catch {
    return true
  }
}

export interface LoginResult {
  server: Homeserver
  userId: string
  token: string
}

/** With what the sign-in page came back with (good for half a minute, once), or with a password. */
export async function logIn(server: Homeserver, as: { loginToken: string } | { userId: string; password: string }, fetchImpl?: Fetch): Promise<LoginResult> {
  const how = 'loginToken' in as ? { type: 'm.login.token', token: as.loginToken } : { type: 'm.login.password', identifier: { type: 'm.id.user', user: as.userId }, password: as.password }
  const { status, body } = await call(
    server,
    '/login',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...how, initial_device_display_name: 'igor' }) },
    fetchImpl,
  )
  if (status === 429) throw new MatrixAccountError('Too many tries. Wait a minute, then try again.')
  if (status === 403) throw new MatrixAccountError('loginToken' in as ? 'That took too long. Try again.' : 'That password didn’t work.')
  if (status !== 200 || !body?.access_token || !body.user_id || !body.device_id) {
    log.warn(`signing in at ${server.name} failed (${status} ${body?.errcode ?? ''})`)
    throw new MatrixAccountError(`${server.name} didn’t let igor sign in.`)
  }
  return { server, userId: body.user_id, token: body.access_token }
}

/** How many chats it's in. */
export async function chatCount({ server, token }: LoginResult, fetchImpl?: Fetch): Promise<number> {
  const { body } = await call(server, '/joined_rooms', { headers: { Authorization: `Bearer ${token}` } }, fetchImpl)
  return Array.isArray(body?.joined_rooms) ? body.joined_rooms.length : 0
}

/** Sign the device out (best effort): its token stops working. */
export async function logout(homeserver: string, token: string, fetchImpl: Fetch = fetch): Promise<void> {
  try {
    await fetchImpl(`${homeserver}/_matrix/client/v3/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (e) {
    log.debug('matrix logout failed', e)
  }
}

export const savedToken = async (dataDir: string) => (dataDir ? (await readFile(path.join(dataDir, 'token'), 'utf8').catch(() => '')).trim() : '')

/** Is igor still signed in to an account it has? (Yes, when its server doesn't answer.) */
export async function stillSignedIn(config: MatrixChannelConfig, fetchImpl?: Fetch): Promise<boolean> {
  const token = await savedToken(config.dataDir)
  if (!token) return false
  try {
    const { status } = await call({ name: serverName(config.botUserId), base: config.homeserver }, '/account/whoami', { headers: { Authorization: `Bearer ${token}` } }, fetchImpl)
    return status !== 401
  } catch {
    return true
  }
}

/**
 * The device shows as cross-signed once the client has fetched its own keys again (the server lists
 * the account as changed in the next sync after the signatures went up).
 */
async function waitUntilVerified(session: MatrixSession, timeoutMs = 20_000): Promise<boolean> {
  const end = Date.now() + timeoutMs
  while (true) {
    if (await deviceVerified(session).catch(() => false)) return true
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 300))
  }
}

/** stood in for in tests */
export interface AccountDeps {
  fetch?: Fetch
  openSession?: typeof openMatrixSession
  crossSign?: typeof setupCrossSigning
  verified?: (session: MatrixSession) => Promise<boolean>
}

export interface NewAccount {
  id: string
  userId: string
  homeserver: string
  dataDir: string
}

const channelSuffix = customAlphabet('abcdefghijkmnpqrstuvwxyz23456789', 8)

/**
 * Set up encryption for a fresh sign-in and store its session. What has to be decided is asked along the way, with the
 * session open: the sign-in page isn't needed twice. Signs out and leaves nothing behind when it fails or is cancelled.
 */
export async function keepSession(login: LoginResult, password: string | null, flow: ConnectFlow, deps: AccountDeps = {}): Promise<NewAccount> {
  const id = `matrix-${channelSuffix()}`
  const dataDir = path.join(paths.channels, id)
  let session: MatrixSession | null = null
  try {
    flow.working('Setting up encryption')
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    await chmod(dataDir, 0o700)
    await writeFile(path.join(dataDir, 'token'), login.token, { mode: 0o600 })
    session = await (deps.openSession ?? openMatrixSession)({ dataDir, server: login.server.base, token: login.token })
    await (deps.crossSign ?? setupCrossSigning)(session, password, flow)
    if (!(await (deps.verified ?? waitUntilVerified)(session))) throw new Error('the device never showed as verified')
    await session.close()
    session = null
    if (flow.signal.aborted) throw new FlowStopped()
  } catch (e) {
    await session?.close().catch(() => {})
    await logout(login.server.base, login.token, deps.fetch)
    await rm(dataDir, { recursive: true, force: true }).catch(() => {})
    if (e instanceof MatrixAccountError || e instanceof FlowStopped) throw e
    log.warn(`setting up encryption for ${login.userId} failed: ${(e instanceof ChannelError && e.why) || (e as Error)?.message || String(e)}`)
    throw new MatrixAccountError('Setting up encryption didn’t work. Try again.')
  }
  return { id, userId: login.userId, homeserver: login.server.base, dataDir }
}
