// Matrix session = authenticated matrix-js-sdk client + Rust crypto on the persisted store.
// Safety checks:
//  - whoami gives user + device; the crypto file is crypto/<sha256(JSON([server,user,device]))>.crypto
//  - query the server for this device's keys BEFORE crypto starts: if the server has keys but we have
//    no local store, refuse (never publish replacement keys for an existing device)
//  - after crypto starts, local ed25519 must match the server's
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { createClient, ClientEvent, SyncState, type MatrixClient } from 'matrix-js-sdk'
import type { CryptoCallbacks } from 'matrix-js-sdk/lib/crypto-api'
import { logger as sdkLogger, type Logger as SdkLogger } from 'matrix-js-sdk/lib/logger.js'
import { logger } from '../../log'
import { openCryptoStore, storedCryptoPrefix } from './crypto-store'
import { matrixFetch } from './fetch'

const log = logger('matrix-sdk')

/** Lines the SDK logs at warn level all day long that mean nothing for us. */
const NOISE = [/Missing default global override push rule/i, /AbortError/i, /sync.*abort/i, /Unable to introspect the access token/i]
function sdkLine(level: 'warn' | 'error', args: unknown[]) {
  const text = args
    .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : safe(a)))
    .join(' ')
    .slice(0, 2000)
  if (NOISE.some((r) => r.test(text))) return log.debug(text)
  log[level](text)
}
function safe(v: unknown) {
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

// Many SDK modules log routine sync chatter through the shared loglevel logger at info level. Child
// loggers copy this factory when created, so set it before any client starts.
type MethodFactory = (method: string, level: unknown, name: unknown) => (...args: unknown[]) => void
const shared = sdkLogger as typeof sdkLogger & { methodFactory: MethodFactory; rebuild(): void }
shared.methodFactory = (method) => (method === 'warn' || method === 'error' ? (...args) => sdkLine(method, args) : () => {})
shared.rebuild()

const quietLogger: SdkLogger = {
  trace() {},
  debug() {},
  info() {},
  warn: (...args) => sdkLine('warn', args),
  error: (...args) => sdkLine('error', args),
  getChild: () => quietLogger,
}

/**
 * Why a channel could not connect, as the owner sees it (`why`: more, for the log). `signed_out` = signing in again puts
 * it right; `config` = needs the owner's attention; `transient` = retry soon.
 */
export class ChannelError extends Error {
  constructor(
    message: string,
    readonly kind: 'signed_out' | 'config' | 'transient',
    readonly why?: string,
  ) {
    super(message)
  }
}

const SIGNED_OUT = 'Its Matrix sign-in doesn’t work any more.'
const NO_ANSWER = 'Its Matrix server doesn’t answer. igor keeps trying.'

export interface MatrixSession {
  client: MatrixClient
  userId: string
  deviceId: string
  /** who gives the SDK the key to the account's stored secrets; empty, so it can't get at them (see cross-signing.ts) */
  secretKeys: Pick<CryptoCallbacks, 'getSecretStorageKey'>
  /** write the crypto snapshot now */
  flush(): Promise<void>
  /** stop the client, final flush, drop in-memory crypto dbs, release the lock. Safe to call twice. */
  close(): Promise<void>
}

export function cryptoFile(dataDir: string, server: string, userId: string, deviceId: string) {
  const hash = createHash('sha256')
    .update(JSON.stringify([server, userId, deviceId]))
    .digest('hex')
  return { hash, file: path.join(dataDir, 'crypto', `${hash}.crypto`) }
}

async function getJson(url: string, init: RequestInit, what: string) {
  let res: Response
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) })
  } catch (e) {
    throw new ChannelError(NO_ANSWER, 'transient', `${what}: ${(e as Error).message}`)
  }
  if (res.status === 401 || res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { errcode?: string }
    throw new ChannelError(SIGNED_OUT, 'signed_out', `${what}: ${body.errcode ?? res.status}`)
  }
  if (!res.ok) throw new ChannelError(NO_ANSWER, 'transient', `${what}: ${res.status}`)
  return res.json() as Promise<any>
}

export async function openMatrixSession(opts: { dataDir: string; server: string; token: string; syncTimeoutMs?: number }): Promise<MatrixSession> {
  const { dataDir, server, token } = opts
  const auth = { Authorization: `Bearer ${token}` }
  const account = await getJson(`${server}/_matrix/client/v3/account/whoami`, { headers: auth }, 'whoami')
  if (!account.user_id || !account.device_id) throw new ChannelError(SIGNED_OUT, 'signed_out', 'the token has no device')
  const { hash, file } = cryptoFile(dataDir, server, account.user_id, account.device_id)
  const prefix = await storedCryptoPrefix(file, `igor-${hash}-`)
  const existing = await access(file).then(
    () => true,
    () => false,
  )
  // Query before crypto starts: never publish replacement keys for an existing device.
  const remote = await getJson(
    `${server}/_matrix/client/v3/keys/query`,
    {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_keys: { [account.user_id]: [account.device_id] } }),
    },
    'key check',
  )
  if (Object.keys(remote.failures || {}).length) throw new ChannelError(NO_ANSWER, 'transient', "the server couldn't retrieve this device's keys")
  const remoteKey = remote.device_keys?.[account.user_id]?.[account.device_id]?.keys?.[`ed25519:${account.device_id}`]
  if (!existing && remoteKey) throw new ChannelError(SIGNED_OUT, 'signed_out', 'this device has encryption keys but their local store is missing; not replacing them')

  let store: Awaited<ReturnType<typeof openCryptoStore>>
  try {
    store = await openCryptoStore(file, prefix)
  } catch (e) {
    throw new ChannelError('Its encryption keys can’t be opened. Is another igor running?', 'config', (e as Error).message)
  }
  const secretKeys: MatrixSession['secretKeys'] = {}
  const client = createClient({
    cryptoCallbacks: secretKeys,
    baseUrl: server,
    accessToken: token,
    userId: account.user_id,
    deviceId: account.device_id,
    verificationMethods: ['m.sas.v1'],
    logger: quietLogger,
    fetchFn: async (input, init) => {
      await store.flush()
      return matrixFetch(input, init)
    },
  })
  let closed: Promise<void> | null = null
  const close = () =>
    (closed ??= (async () => {
      try {
        client.stopClient()
      } catch {}
      client.removeAllListeners()
      await store.close()
    })())
  try {
    await client.initRustCrypto({ useIndexedDB: true, cryptoDatabasePrefix: prefix })
    if (remoteKey && (await client.getCrypto()!.getOwnDeviceKeys()).ed25519 !== remoteKey)
      throw new ChannelError(SIGNED_OUT, 'signed_out', "the local keys don't match the server's for this device; kept them")
    await waitForSync(client, opts.syncTimeoutMs ?? 45_000)
    await store.flush()
  } catch (error) {
    await close().catch(() => {})
    if (error instanceof ChannelError) throw error
    throw new ChannelError(NO_ANSWER, 'transient', (error as Error).message)
  }
  return { client, userId: account.user_id, deviceId: account.device_id, secretKeys, flush: () => store.flush(), close }
}

function waitForSync(client: MatrixClient, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new ChannelError(NO_ANSWER, 'transient', 'sync timed out'))
    }, timeoutMs)
    const listener = (state: SyncState, _old: SyncState | null, data?: { error?: Error }) => {
      if (state === SyncState.Prepared) {
        cleanup()
        resolve()
      } else if (state === SyncState.Error) {
        cleanup()
        reject(new ChannelError(NO_ANSWER, 'transient', data?.error?.message || 'sync failed'))
      }
    }
    const cleanup = () => {
      clearTimeout(timer)
      client.off(ClientEvent.Sync, listener)
    }
    client.on(ClientEvent.Sync, listener)
    client.startClient({ initialSyncLimit: 0, lazyLoadMembers: true }).catch((e) => {
      cleanup()
      reject(e)
    })
  })
}

/** The device must be cross-signing verified by its own account (done once when the bot was set up). */
export async function deviceVerified(session: MatrixSession): Promise<boolean> {
  const crypto = session.client.getCrypto()!
  await crypto.getUserDeviceInfo([session.userId], true)
  const status = await crypto.getDeviceVerificationStatus(session.userId, session.deviceId)
  return !!(status?.crossSigningVerified && status.signedByOwner)
}
