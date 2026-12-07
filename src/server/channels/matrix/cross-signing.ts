// The account vouches for igor's device (cross-signing), so the owner's app shows it as trusted. A new account gets
// its first keys here. One that was ever open in an app like Element has keys already: they come with its recovery
// key, or its owner decides to start over with new ones.
import type { MatrixEncryption } from '@shared/api'
import { decodeRecoveryKey, deriveRecoveryKeyFromPassphrase } from 'matrix-js-sdk/lib/crypto-api'
import type { SecretStorageKeyDescriptionAesV1 } from 'matrix-js-sdk/lib/secret-storage'
import { logger } from '../../log'
import type { MatrixSession } from './client'
import { MatrixAccountError } from './errors'

const log = logger('matrix')
const SECRETS = ['m.cross_signing.master', 'm.cross_signing.self_signing', 'm.cross_signing.user_signing'] as const

export async function setupCrossSigning(session: MatrixSession, password: string, how?: MatrixEncryption): Promise<void> {
  const crypto = session.client.getCrypto()
  if (!crypto) throw new MatrixAccountError('Encryption is not available for this account.')
  const storage = session.client.secretStorage
  const hasKeys = await crypto.userHasCrossSigningKeys(session.userId, true)
  const hasStorage = await storage.hasKey()
  if (!hasKeys && !hasStorage) return newKeys(session, password)
  if (how && 'startOver' in how) {
    await newKeys(session, password)
    return forgetOldKeys(session)
  }
  const recoveryKey = hasKeys && hasStorage && (await Promise.all(SECRETS.map((s) => storage.isStored(s)))).every(Boolean)
  if (!how || !recoveryKey) throw new MatrixAccountError('This account was used in another app before, which set up its encryption.', 409, { kind: 'encryption', recoveryKey })
  await recover(session, how.recoveryKey)
}

/** New keys for the account, approved with its password, and this device signed with them. */
async function newKeys(session: MatrixSession, password: string) {
  // With a recovery key around, the SDK would first save the new keys under it and only then ask the server, which may
  // still say no. The old ones have to stay as they are until it has said yes.
  const storage = session.client.secretStorage as { hasKey?: unknown }
  storage.hasKey = async () => false
  try {
    await session.client.getCrypto()!.bootstrapCrossSigning({
      setupNewCrossSigning: true,
      authUploadDeviceSigningKeys: async (makeRequest) => {
        try {
          // first keys of an account: many servers take them without asking again
          await makeRequest(null)
        } catch (e: any) {
          if (e?.httpStatus !== 401) throw e
          const flows: { stages?: string[] }[] = e.data?.flows ?? []
          if (flows.length && !flows.some((f) => f.stages?.length === 1 && f.stages[0] === 'm.login.password')) {
            // e.g. matrix.org: new keys for an account that has some are approved on the server's own page
            const params = e.data?.params ?? {}
            const url: unknown = (params['m.oauth'] ?? params['org.matrix.cross_signing_reset'])?.url
            if (typeof url === 'string' && url.startsWith('https://')) throw new MatrixAccountError('The server wants your OK for new encryption keys.', 409, { kind: 'approval', url })
            throw new MatrixAccountError("This account's server doesn't let igor set up new encryption keys. Use a new account made just for your assistant.")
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
  } finally {
    delete storage.hasKey // the class's own again
  }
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

/** Take the account's keys from where its other app keeps them, opened with the recovery key, and sign this device. */
async function recover(session: MatrixSession, typed: string) {
  const storage = session.client.secretStorage
  const [keyId, info] = (await storage.getKey()) as [string, SecretStorageKeyDescriptionAesV1]
  const wrong = () => new MatrixAccountError("That isn't the recovery key of this account. Check it and try again.", 409, { kind: 'encryption', recoveryKey: true })
  let key: Uint8Array<ArrayBuffer>
  try {
    key = decodeRecoveryKey(typed.replace(/\s+/g, ''))
  } catch {
    // older apps let people choose a phrase instead
    if (!info.passphrase) throw wrong()
    key = await deriveRecoveryKeyFromPassphrase(typed.trim(), info.passphrase.salt, info.passphrase.iterations, info.passphrase.bits)
  }
  if (!(await storage.checkKey(key, info))) throw wrong()
  session.secretKeys.getSecretStorageKey = async ({ keys }) => (keys[keyId] ? [keyId, key] : null)
  try {
    await session.client.getCrypto()!.getUserDeviceInfo([session.userId], true) // the public halves, to compare with
    await session.client.getCrypto()!.bootstrapCrossSigning({})
  } catch (e) {
    log.warn('recovering the encryption keys of a Matrix account failed', e)
    throw new MatrixAccountError("The recovery key is right, but this account's keys couldn't be read with it. Start over with new ones.", 409, { kind: 'encryption', recoveryKey: true })
  } finally {
    delete session.secretKeys.getSecretStorageKey
  }
}
