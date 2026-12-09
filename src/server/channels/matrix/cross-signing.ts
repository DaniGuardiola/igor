// The account vouches for igor's device (cross-signing), so the owner's app shows it as trusted. A new account gets
// its first keys here. One that was ever open in an app like Element has keys already: they come with its recovery
// key, or its owner decides on new ones.
import { decodeRecoveryKey, deriveRecoveryKeyFromPassphrase } from 'matrix-js-sdk/lib/crypto-api'
import type { SecretStorageKeyDescriptionAesV1 } from 'matrix-js-sdk/lib/secret-storage'
import type { ConnectFlow } from '../../flow'
import { logger } from '../../log'
import { MatrixAccountError } from './errors'
import type { MatrixSession } from './client'

const log = logger('matrix')
const SECRETS = ['m.cross_signing.master', 'm.cross_signing.self_signing', 'm.cross_signing.user_signing'] as const
const WORKING = 'Setting up encryption'

/** `password`: null when it was signed in on its server's page */
export async function setupCrossSigning(session: MatrixSession, password: string | null, flow: ConnectFlow): Promise<void> {
  const crypto = session.client.getCrypto()
  if (!crypto) throw new Error('no encryption in this client')
  const storage = session.client.secretStorage
  const hasKeys = await crypto.userHasCrossSigningKeys(session.userId, true)
  const hasStorage = await storage.hasKey()
  if (!hasKeys && !hasStorage) return newKeys(session, password, flow)

  if (hasKeys && hasStorage && (await Promise.all(SECRETS.map((s) => storage.isStored(s)))).every(Boolean)) {
    let error: string | undefined
    for (;;) {
      const a = await flow.ask({
        title: 'This account was used before',
        detail: 'Enter its recovery key.',
        fields: [{ key: 'key', label: 'Recovery key', kind: 'secret' }],
        choices: [{ id: 'none', label: 'I don’t have it' }],
        error,
      })
      if (a.choice) break
      flow.working(WORKING)
      error = await recover(session, a.key)
      if (!error) return
    }
  }
  await flow.ask({ title: 'It needs new keys', detail: 'This account was used before. Its old messages can’t be read any more.', choices: [{ id: 'new', label: 'Make new keys' }] })
  flow.working(WORKING)
  await newKeys(session, password, flow)
  await forgetOldKeys(session)
}

/** what a server wants before it takes the keys (user-interactive authentication) */
interface Wants {
  flows: { stages?: string[] }[]
  params?: Record<string, { url?: unknown } | undefined>
  session?: string
}

/** New keys for the account, once its server takes them, and this device signed with them. */
async function newKeys(session: MatrixSession, password: string | null, flow: ConnectFlow) {
  // With a recovery key around, the SDK would first save the new keys under it and only then ask the server, which may
  // still say no. The old ones have to stay as they are until it has said yes.
  const storage = session.client.secretStorage as { hasKey?: unknown }
  storage.hasKey = async () => false
  try {
    await session.client.getCrypto()!.bootstrapCrossSigning({
      setupNewCrossSigning: true,
      authUploadDeviceSigningKeys: async (makeRequest) => {
        const upload = async (auth: object | null): Promise<Wants | null> => {
          try {
            await makeRequest(auth as any)
            return null
          } catch (e: any) {
            if (e?.httpStatus !== 401 || !e.data?.flows) throw e
            return e.data
          }
        }
        // first keys of an account: many servers take them without asking again
        const wants = await upload(null)
        if (wants) await allow(session, wants, password, flow, upload)
      },
    })
  } finally {
    delete storage.hasKey // the class's own again
  }
}

async function allow(session: MatrixSession, wants: Wants, password: string | null, flow: ConnectFlow, upload: (auth: object) => Promise<Wants | null>) {
  const server = session.userId.slice(session.userId.indexOf(':') + 1)
  const takes = (stage: string) => wants.flows.some((f) => f.stages?.length === 1 && f.stages[0] === stage)
  const again = wants.session ? { session: wants.session } : {}

  if (takes('m.login.password')) {
    let error: string | undefined
    for (;;) {
      password ??= (await flow.ask({ title: 'Its password', detail: `${server} wants it for the new keys.`, fields: [{ key: 'password', label: 'Password', kind: 'secret' }], error })).password
      flow.working(WORKING)
      if (!(await upload({ type: 'm.login.password', identifier: { type: 'm.id.user', user: session.userId }, password, ...again }))) return
      password = null
      error = 'That password didn’t work.'
    }
  }

  // on its website: matrix.org's way for an account that has keys, and that of servers without passwords
  const url =
    (wants.params?.['m.oauth'] ?? wants.params?.['org.matrix.cross_signing_reset'])?.url ??
    (takes('m.login.sso') && wants.session ? `${session.client.baseUrl}/_matrix/client/v3/auth/m.login.sso/fallback/web?session=${encodeURIComponent(wants.session)}` : null)
  if (typeof url !== 'string' || !url.startsWith('https://')) throw new MatrixAccountError(`${server} doesn’t let igor make new keys. Use a new account.`)
  await flow.until({ title: `Allow it on ${server}`, detail: 'If that page shows your own account, use a private window.', action: { label: `Open ${server}`, url } }, async () => {
    try {
      return !(await upload(again))
    } catch (e: any) {
      // not answering for a moment is no answer
      if (e?.httpStatus && e.httpStatus < 500 && e.httpStatus !== 429) throw e
      return false
    }
  })
  flow.working(WORKING)
}

/** The old recovery key opens nothing any more: without this, apps would go on asking for it. */
async function forgetOldKeys({ client }: MatrixSession) {
  try {
    const keyId = await client.secretStorage.getDefaultKeyId()
    const crypto = client.getCrypto()!
    const backup = await crypto.getKeyBackupInfo()
    if (backup?.version) await crypto.deleteKeyBackupVersion(backup.version)
    for (const type of [...SECRETS, 'm.megolm_backup.v1', ...(keyId ? [`m.secret_storage.key.${keyId}`] : []), 'm.secret_storage.default_key']) await client.setAccountDataRaw(type as any, {} as any)
  } catch (e) {
    log.warn("couldn't clear the old encryption keys of a Matrix account", e)
  }
}

/** Take the account's keys from where its other app keeps them, opened with the recovery key, and sign this device. What was wrong, if anything. */
async function recover(session: MatrixSession, typed: string): Promise<string | undefined> {
  const wrong = 'That isn’t its recovery key.'
  const storage = session.client.secretStorage
  const [keyId, info] = (await storage.getKey()) as [string, SecretStorageKeyDescriptionAesV1]
  let key: Uint8Array<ArrayBuffer>
  try {
    key = decodeRecoveryKey(typed.replace(/\s+/g, ''))
  } catch {
    // older apps let people choose a phrase instead
    if (!info.passphrase) return wrong
    key = await deriveRecoveryKeyFromPassphrase(typed.trim(), info.passphrase.salt, info.passphrase.iterations, info.passphrase.bits)
  }
  if (!(await storage.checkKey(key, info))) return wrong
  session.secretKeys.getSecretStorageKey = async ({ keys }) => (keys[keyId] ? [keyId, key] : null)
  try {
    await session.client.getCrypto()!.getUserDeviceInfo([session.userId], true) // the public halves, to compare with
    await session.client.getCrypto()!.bootstrapCrossSigning({})
  } catch (e) {
    log.warn('recovering the encryption keys of a Matrix account failed', e)
    return 'It’s the right key, but it doesn’t open this account any more.'
  } finally {
    delete session.secretKeys.getSecretStorageKey
  }
}
