// Enable Banking's API, with an application of the owner's own.
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'

export interface App {
  /** also the name of its key file */
  id: string
  privateKey: string
}

export class BankError extends Error {
  constructor(
    message: string,
    /** KEY_REFUSED: the application is the problem; RECONNECT_REQUIRED: a bank's consent is over */
    readonly code = 'BANK_ERROR',
    readonly retryAt?: string,
  ) {
    super(message)
  }
}

export function jwt(app: App, now = Date.now()) {
  let key: KeyObject | null = null
  try {
    key = createPrivateKey(app.privateKey)
  } catch {}
  if (key?.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new BankError('That isn’t the key file of an application.', 'KEY_REFUSED')
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const head = enc({ typ: 'JWT', alg: 'RS256', kid: app.id })
  const iat = Math.floor(now / 1000)
  const body = enc({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + 3600 })
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`
}

export const tooOften = (retryAt: string) => new BankError(`The bank was asked too often. Wait until ${retryAt} before you ask again.`, 'RATE_LIMITED', retryAt)

const CONSENT_OVER = new Set(['EXPIRED_SESSION', 'REVOKED_SESSION', 'CLOSED_SESSION', 'SESSION_DOES_NOT_EXIST', 'ASPSP_PSU_ACTION_REQUIRED', 'ASPSP_ACCOUNT_NOT_ACCESSIBLE'])
const IN_WORDS: Record<string, string> = {
  NO_ACCOUNTS_ADDED: 'No accounts are linked to the application at Enable Banking.',
  ACCESS_DENIED: 'Enable Banking denied access. Check the application and the accounts linked to it.',
  REDIRECT_URI_NOT_ALLOWED: 'The application has another redirect URL.',
  EXPIRED_AUTHORIZATION_CODE: 'That took too long.',
  WRONG_AUTHORIZATION_CODE: 'That address was used before.',
  ASPSP_ERROR: 'The bank has a problem. Try again later.',
  ASPSP_TIMEOUT: 'The bank didn’t answer. Try again later.',
}

/** What it answers. What a bank says when something is wrong is never repeated: it may be about the owner's money or sign-in. */
export async function call(app: App, path: string, signal: AbortSignal, send?: { method: 'POST' | 'DELETE'; body?: unknown }): Promise<any> {
  const token = jwt(app)
  let res: Response
  try {
    res = await fetch(`https://api.enablebanking.com${path}`, {
      method: send?.method,
      body: send?.body === undefined ? undefined : JSON.stringify(send.body),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(send?.body !== undefined && { 'Content-Type': 'application/json' }) },
    })
  } catch {
    throw new BankError('Enable Banking can’t be reached. Try again later.', 'CONNECTION_FAILED')
  }
  const data = await res.json().catch(() => null)
  if (res.ok) {
    if (!data || typeof data !== 'object') throw new BankError('Enable Banking sent something that can’t be read.')
    return data
  }
  const code = typeof data?.error === 'string' ? data.error : ''
  if (res.status === 429 || code === 'ASPSP_RATE_LIMIT_EXCEEDED') {
    const after = res.headers.get('retry-after') ?? ''
    const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after)
    const retryAt = new Date(Number.isFinite(until) ? Math.max(Date.now() + 1000, until) : Date.now() + 60_000).toISOString()
    throw tooOften(retryAt)
  }
  if (CONSENT_OVER.has(code)) throw new BankError('The bank’s consent is over.', 'RECONNECT_REQUIRED')
  // of an application it doesn't know it says only 403
  if (res.status === 401 || (res.status === 403 && !code) || code === 'INVALID_SIGNATURE') throw new BankError('Enable Banking doesn’t take this key.', 'KEY_REFUSED')
  throw new BankError(IN_WORDS[code] ?? `Enable Banking answered ${res.status}. Try again later.`, code || 'BANK_ERROR')
}
