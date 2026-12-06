// Adding a Matrix account for the assistants: sign in with a password, set up end-to-end encryption
// the way every bot channel needs it (a device of its own, cross-signed by its account, so the owner's
// app trusts it), store the session (token + crypto store) under channels/<id>/, and forget the
// password. Removing one signs it out and deletes its data.
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { customAlphabet } from 'nanoid'
import type { AddMatrixAccountInput } from '@shared/api'
import { paths } from '../../config'
import { logger } from '../../log'
import { ChannelError, deviceVerified, openMatrixSession, type MatrixSession } from './client'
import type { MatrixChannelConfig } from './store'
import { MatrixAccountError } from './errors'

const log = logger('matrix')
const TIMEOUT_MS = 20_000

export const DEFAULT_HOMESERVER = 'https://matrix-client.matrix.org'

/** A problem the owner can act on, in plain words. 409 = that account is already added. */
export { MatrixAccountError } from './errors'

/** "matrix.org" → "https://matrix.org"; rejects anything but a plain https origin. */
export function normalizeHomeserver(input: string | undefined): string {
  let raw = (input ?? '').trim() || DEFAULT_HOMESERVER
  if (!/^[a-z]+:\/\//i.test(raw)) raw = `https://${raw}`
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new MatrixAccountError(`"${input}" isn't a server address. It looks like matrix.org or https://matrix-client.matrix.org.`)
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/'))
    throw new MatrixAccountError('The server address has to be a plain https:// address, like https://matrix-client.matrix.org.')
  return url.origin
}

/** "@helper:matrix.org" or "helper" → what /login takes as the user */
export function loginUser(username: string): string {
  const u = (username ?? '').trim()
  if (!u) throw new MatrixAccountError('Enter the username of the Matrix account.')
  if (u.startsWith('@')) {
    if (!/^@[^\s:@]+:[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(u)) throw new MatrixAccountError(`"${u}" doesn't look like a Matrix ID (it looks like @name:matrix.org).`)
    return u
  }
  if (/[\s:@]/.test(u)) throw new MatrixAccountError('Enter just the username (like my-helper) or the full Matrix ID (like @my-helper:matrix.org).')
  return u
}

type Fetch = typeof fetch

async function call(fetchImpl: Fetch, url: string, init: RequestInit, host: string): Promise<{ status: number; body: any }> {
  let res: Response
  try {
    res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new MatrixAccountError(`Couldn't reach ${host}. Check the server address and try again.`)
  }
  const body = await res.json().catch(() => ({}))
  return { status: res.status, body }
}

export interface LoginResult {
  homeserver: string
  userId: string
  deviceId: string
  token: string
}

/** POST /login with a password. Errors become plain messages; the password is never kept. */
export async function passwordLogin(homeserver: string, username: string, password: string, fetchImpl: Fetch = fetch): Promise<LoginResult> {
  if (!password) throw new MatrixAccountError('Enter the password of the Matrix account.')
  const host = new URL(homeserver).host
  const { status, body } = await call(
    fetchImpl,
    `${homeserver}/_matrix/client/v3/login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: loginUser(username) },
        password,
        initial_device_display_name: 'igor',
      }),
    },
    host,
  )
  if (status === 403) throw new MatrixAccountError("That username and password didn't work on " + host + '.')
  if (status === 429) throw new MatrixAccountError('Too many tries. Wait a minute, then try again.')
  if (status === 400 && body?.errcode === 'M_UNKNOWN')
    throw new MatrixAccountError(`${host} doesn't allow signing in with a password. Use an account on a server that does, like matrix.org.`)
  if (status === 404) throw new MatrixAccountError(`${host} doesn't look like a Matrix server. Check the address.`)
  if (status < 200 || status >= 300) throw new MatrixAccountError(`${host} couldn't sign in (${body?.errcode ?? status}). Try again in a moment.`)
  if (!body?.access_token || !body?.user_id || !body?.device_id) throw new MatrixAccountError(`${host} answered the sign-in in a way igor doesn't understand.`)
  // the server may name its real client address (e.g. matrix.org → matrix-client.matrix.org)
  let server = homeserver
  const wk = body.well_known?.['m.homeserver']?.base_url
  if (typeof wk === 'string') {
    try {
      server = normalizeHomeserver(wk.replace(/\/+$/, ''))
    } catch {}
  }
  return { homeserver: server, userId: body.user_id, deviceId: body.device_id, token: body.access_token }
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

/**
 * New cross-signing keys for the account, approved with its password, and this device signed with
 * them: the account vouches for igor's device, so the owner's app shows it as trusted. An account
 * made just for an assistant has no other devices to lose trust in.
 */
export async function setupCrossSigning(session: MatrixSession, password: string): Promise<void> {
  const crypto = session.client.getCrypto()
  if (!crypto) throw new MatrixAccountError('Encryption is not available for this account.')
  await crypto.bootstrapCrossSigning({
    setupNewCrossSigning: true,
    authUploadDeviceSigningKeys: async (makeRequest) => {
      try {
        // first keys of an account: many servers take them without asking again
        await makeRequest(null)
      } catch (e: any) {
        if (e?.httpStatus !== 401) throw e
        const flows: { stages?: string[] }[] = e.data?.flows ?? []
        if (flows.length && !flows.some((f) => f.stages?.length === 1 && f.stages[0] === 'm.login.password')) {
          // e.g. an account whose encryption was set up elsewhere, on a server that wants a reset approved in the browser
          const url = e.data?.params?.['org.matrix.cross_signing_reset']?.url
          throw new MatrixAccountError(
            `This account's encryption was set up somewhere else.${url ? ` Allow a reset at ${url} and try again, or` : ''} use a new account made just for your assistant.`,
          )
        }
        await makeRequest({
          type: 'm.login.password',
          identifier: { type: 'm.id.user', user: session.userId },
          password,
          ...(e.data?.session ? { session: e.data.session } : {}),
        } as any)
      }
    },
  })
}

/**
 * The device shows as cross-signed once the client has fetched its own keys again (the server lists
 * the account as changed in the next sync after the signatures went up).
 */
export async function waitUntilVerified(session: MatrixSession, timeoutMs = 20_000): Promise<boolean> {
  const end = Date.now() + timeoutMs
  while (true) {
    if (await deviceVerified(session).catch(() => false)) return true
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 300))
  }
}

export interface AddAccountDeps {
  fetch?: Fetch
  openSession?: typeof openMatrixSession
  crossSign?: typeof setupCrossSigning
  verified?: (session: MatrixSession) => Promise<boolean>
  /** Matrix IDs already added (409) */
  existing: () => string[]
  /** the owner's own Matrix ID (refused: the assistant needs an account of its own) */
  ownerId: () => string | null
}

const channelSuffix = customAlphabet('abcdefghijkmnpqrstuvwxyz23456789', 8)

/** Sign in and set up encryption. Returns the channel row to store. Cleans up after itself on failure. */
export async function signInAccount(input: AddMatrixAccountInput, deps: AddAccountDeps): Promise<{ id: string; config: MatrixChannelConfig }> {
  const fetchImpl = deps.fetch ?? fetch
  const homeserver = normalizeHomeserver(input.homeserver)
  const user = loginUser(input.username)
  const owner = deps.ownerId()
  if (owner && (user === owner || (!user.startsWith('@') && owner.startsWith(`@${user}:`) && owner.endsWith(`:${new URL(homeserver).host}`))))
    throw new MatrixAccountError('That is your own Matrix account. Your assistant needs one of its own, made just for it.')
  if (user.startsWith('@') && deps.existing().includes(user)) throw new MatrixAccountError(`${user} is already added.`, 409)

  const login = await passwordLogin(homeserver, user, input.password, fetchImpl)
  if (owner && login.userId === owner) {
    await logout(login.homeserver, login.token, fetchImpl)
    throw new MatrixAccountError('That is your own Matrix account. Your assistant needs one of its own, made just for it.')
  }
  if (deps.existing().includes(login.userId)) {
    await logout(login.homeserver, login.token, fetchImpl)
    throw new MatrixAccountError(`${login.userId} is already added.`, 409)
  }

  const id = `matrix-${channelSuffix()}`
  const dataDir = path.join(paths.channels, id)
  let session: MatrixSession | null = null
  try {
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    await chmod(dataDir, 0o700)
    await writeFile(path.join(dataDir, 'token'), login.token, { mode: 0o600 })
    session = await (deps.openSession ?? openMatrixSession)({ dataDir, server: login.homeserver, token: login.token })
    await (deps.crossSign ?? setupCrossSigning)(session, input.password)
    if (!(await (deps.verified ?? waitUntilVerified)(session))) throw new MatrixAccountError("Couldn't set up encryption for this account. Try again in a moment.")
    await session.close()
    session = null
  } catch (e) {
    if (session) await session.close().catch(() => {})
    await logout(login.homeserver, login.token, fetchImpl)
    await rm(dataDir, { recursive: true, force: true }).catch(() => {})
    if (e instanceof MatrixAccountError) throw e
    const msg = e instanceof ChannelError ? e.message : (e as Error)?.message ?? String(e)
    log.warn(`adding Matrix account ${login.userId} failed: ${msg}`)
    if (/M_FORBIDDEN|401|403|password/i.test(msg)) throw new MatrixAccountError("The server didn't accept the password for setting up encryption. Check it and try again.")
    throw new MatrixAccountError(`Signed in, but setting up encryption failed: ${msg.slice(0, 200)}`)
  }
  log.info(`added Matrix account ${login.userId}`)
  return {
    id,
    config: { homeserver: login.homeserver, botUserId: login.userId, ownerUserId: owner ?? '', roomId: '', dataDir },
  }
}
