// Enable Banking (read-only): accounts, balances and transactions of the banks the owner linked
// through Enable Banking. No payment capability exists.
// State: ~/.igor/connectors/bank/banking.json ({ app: { id, privateKey }, banks: [...], cursors }).
import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { builtin, connectorDir, fail, json, needsSetup, ready, type Health, type NativeTool } from './common'
import { ownerName } from '../owner'

const ID = 'bank'
const API = 'https://api.enablebanking.com'
const reconnectMessage = () => `Bank access needs reconnecting (the Enable Banking consent ended). Tell ${ownerName()} which bank; re-linking isn't available in igor yet.`

export class BankError extends Error {
  constructor(
    message: string,
    readonly code = 'BANK_ERROR',
    readonly retryAt?: string,
  ) {
    super(message)
  }
}

interface App {
  id: string
  privateKey: string
}
interface Account {
  uid: string
  name?: string
  currency?: string
  account_id?: { iban?: string }
}
interface Bank {
  id: string
  aspsp: { name: string; country: string }
  sessionId: string
  accounts: Account[]
  expiresAt: string
  needsReconnect?: boolean
  verifiedAt?: string
}
interface Cursor {
  bankId: string
  accountId: string
  sessionId: string
  dateFrom?: string
  dateTo?: string
  key: string
  seen: string[]
  expires: number
}
interface StoreData {
  app?: App
  banks: Bank[]
  retryAt?: string
  cursors?: Record<string, Cursor>
}

export function jwt(app: App, now = Date.now()) {
  const key = createPrivateKey(app.privateKey)
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new BankError('The Enable Banking key must be RSA, 2048 bits or more.')
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const head = enc({ typ: 'JWT', alg: 'RS256', kid: app.id })
  const iat = Math.floor(now / 1000)
  const body = enc({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + 3600 })
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`
}

/** banking.json, written under an mkdir lock so concurrent writers never interleave. */
export class Store {
  readonly file: string
  constructor(readonly dir: string) {
    this.file = path.join(dir, 'banking.json')
  }
  async read(): Promise<StoreData> {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { banks: [] }
      throw new BankError('Could not read the saved bank settings.')
    }
  }
  async update<T>(change: (d: StoreData) => T | Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const lock = `${this.file}.lock`
    for (let i = 0; ; i++) {
      try {
        await fs.mkdir(lock, { mode: 0o700 })
        break
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        const st = await fs.stat(lock).catch(() => null)
        if (st && Date.now() - st.mtimeMs > 60_000) {
          await fs.rm(lock, { recursive: true, force: true })
          continue
        }
        if (i >= 100) throw new BankError('Bank settings are busy. Try again.')
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    const tmp = `${this.file}.${randomUUID()}.tmp`
    try {
      const data = await this.read()
      const result = await change(data)
      await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 })
      await fs.rename(tmp, this.file)
      return result
    } finally {
      await fs.rm(tmp, { force: true })
      await fs.rm(lock, { recursive: true, force: true })
    }
  }
}

const reconnectCodes = new Set(['EXPIRED_SESSION', 'REVOKED_SESSION', 'CLOSED_SESSION', 'ASPSP_PSU_ACTION_REQUIRED', 'ASPSP_ACCOUNT_NOT_ACCESSIBLE'])
const hints: Record<string, string> = {
  NO_ACCOUNTS_ADDED: 'No accounts are linked to the Enable Banking application.',
  INVALID_SIGNATURE: "The Enable Banking application ID and private key don't match.",
  ACCESS_DENIED: 'Enable Banking denied access. Check the application and linked accounts.',
}

export class Banking {
  constructor(
    readonly store: Store,
    private fetcher: typeof fetch = fetch,
  ) {}

  async request(p: string, signal?: AbortSignal): Promise<any> {
    const saved = await this.store.read()
    const app = saved.app
    if (!app) throw new BankError("Banking isn't set up.", 'NOT_CONFIGURED')
    if (saved.retryAt && Date.parse(saved.retryAt) > Date.now()) throw new BankError('Bank rate limit reached. Wait until retryAt before fetching again.', 'RATE_LIMITED', saved.retryAt)
    let res: Response
    try {
      res = await this.fetcher(API + p, {
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${jwt(app)}`, Accept: 'application/json' },
      })
    } catch (e) {
      if (e instanceof BankError) throw e
      throw new BankError("The bank service couldn't be reached. Try again later.", 'CONNECTION_FAILED')
    }
    let data: any
    try {
      data = await res.json()
    } catch {
      throw new BankError('The bank service returned an invalid response.', 'INVALID_RESPONSE')
    }
    if (!res.ok) {
      const code = typeof data?.error === 'string' ? data.error : 'API_ERROR'
      if (res.status === 429 || code === 'ASPSP_RATE_LIMIT_EXCEEDED') {
        const header = res.headers.get('retry-after')
        const seconds = header && /^\d+$/.test(header) ? Number(header) : undefined
        const until = seconds !== undefined ? Date.now() + seconds * 1000 : Date.parse(header || '')
        const retryAt = new Date(Number.isFinite(until) ? Math.max(Date.now() + 1000, until) : Date.now() + 60_000).toISOString()
        await this.store.update((s) => {
          s.retryAt = retryAt
        })
        throw new BankError('Bank rate limit reached. Wait until retryAt before fetching again.', 'RATE_LIMITED', retryAt)
      }
      // never echo provider bodies: they may contain financial or authentication data
      if (reconnectCodes.has(code)) throw new BankError(reconnectMessage(), 'RECONNECT_REQUIRED')
      throw new BankError(hints[code] ?? `Bank request failed (HTTP ${res.status}). Try again later.`, hints[code] ? code : 'API_ERROR')
    }
    return data
  }

  async banks() {
    const data = await this.store.read()
    return {
      configured: !!data.app,
      banks: data.banks.map((b) => ({
        id: b.id,
        name: b.aspsp.name,
        country: b.aspsp.country,
        expiresAt: b.expiresAt,
        status: b.needsReconnect || Date.parse(b.expiresAt) <= Date.now() ? 'reconnect_required' : 'connected',
        accounts: b.accounts.map((a) => ({ id: a.uid, name: a.name, currency: a.currency, ibanLast4: a.account_id?.iban?.slice(-4) })),
      })),
    }
  }

  private async account(bankId: string, accountId: string): Promise<Bank> {
    const b = (await this.store.read()).banks.find((x) => x.id === bankId)
    if (!b) throw new BankError('Unknown bank connection. Call bank_list_accounts for current IDs.')
    if (b.needsReconnect || Date.parse(b.expiresAt) <= Date.now()) throw new BankError(reconnectMessage(), 'RECONNECT_REQUIRED')
    if (!b.accounts.some((a) => a.uid === accountId)) throw new BankError("That account doesn't belong to this bank connection.")
    return b
  }

  private async readAccount(bankId: string, accountId: string, suffix: string, signal?: AbortSignal) {
    const b = await this.account(bankId, accountId)
    try {
      return await this.request(`/accounts/${encodeURIComponent(accountId)}/${suffix}`, signal)
    } catch (e) {
      if ((e as BankError).code === 'RECONNECT_REQUIRED')
        await this.store.update((s) => {
          const cur = s.banks.find((x) => x.id === bankId && x.sessionId === b.sessionId)
          if (cur) cur.needsReconnect = true
        })
      throw e
    }
  }

  async balances(bankId: string, accountId: string, signal?: AbortSignal) {
    return { fetchedAt: new Date().toISOString(), ...(await this.readAccount(bankId, accountId, 'balances', signal)) }
  }

  async transactions(o: { bankId: string; accountId: string; dateFrom?: string; dateTo?: string; cursor?: string; maxPages?: number }, signal?: AbortSignal) {
    let { dateFrom, dateTo } = o
    const maxPages = o.maxPages ?? 3
    const b = await this.account(o.bankId, o.accountId)
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10) throw new BankError('maxPages must be 1–10.')
    let saved: Cursor | undefined
    if (o.cursor) {
      saved = (await this.store.read()).cursors?.[o.cursor]
      if (!saved || saved.bankId !== o.bankId || saved.accountId !== o.accountId || saved.sessionId !== b.sessionId || saved.expires < Date.now())
        throw new BankError('That cursor expired or belongs to another account. Restart the date range.')
      ;({ dateFrom, dateTo } = saved)
    }
    for (const d of [dateFrom, dateTo])
      if (d !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) throw new BankError('Use dates like 2026-12-01.')
    if ((dateTo && !dateFrom) || (dateFrom && dateTo && dateFrom > dateTo)) throw new BankError('Choose a valid date range, including dateFrom.')
    const seen = new Set(saved?.seen ?? [])
    const transactions: unknown[] = []
    const keys = new Set<string>()
    let key = saved?.key
    let pages = 0
    do {
      if (key && keys.has(key)) throw new BankError('The bank repeated a page cursor. Try again later.')
      if (key) keys.add(key)
      const params = new URLSearchParams()
      if (dateFrom) params.set('date_from', dateFrom)
      if (dateTo) params.set('date_to', dateTo)
      if (key) params.set('continuation_key', key)
      const r = await this.readAccount(o.bankId, o.accountId, `transactions?${params}`, signal)
      if (!Array.isArray(r.transactions)) throw new BankError('The bank returned an invalid transaction page.')
      for (const t of r.transactions) {
        // without a bank id, identical purchases must stay separate
        const id = t.transaction_id || t.entry_reference
        const identity = id
          ? createHash('sha256')
              .update(JSON.stringify([id, t.status]))
              .digest('hex')
          : null
        if (identity && seen.has(identity)) continue
        if (identity) seen.add(identity)
        transactions.push(t)
      }
      key = r.continuation_key || undefined
      pages++
    } while (key && pages < maxPages && seen.size < 10_000)
    let nextCursor: string | null = null
    if (key) {
      const id = randomUUID()
      nextCursor = id
      const k = key
      await this.store.update((s) => {
        s.cursors ??= {}
        for (const [cid, c] of Object.entries(s.cursors)) if (c.expires < Date.now()) delete s.cursors[cid]
        if (Object.keys(s.cursors).length >= 100) delete s.cursors[Object.keys(s.cursors)[0]]
        s.cursors[id] = { bankId: o.bankId, accountId: o.accountId, sessionId: b.sessionId, dateFrom, dateTo, key: k, seen: [...seen].slice(-10_000), expires: Date.now() + 3600_000 }
      })
    }
    return { transactions, nextCursor, complete: !key, pages, fetchedAt: new Date().toISOString() }
  }
}

const banking = () => new Banking(new Store(connectorDir(ID)))

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], fn: (a: any, signal: AbortSignal) => Promise<unknown>): NativeTool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    async run(args, ctx) {
      try {
        return json(await fn(args ?? {}, ctx.signal))
      } catch (e) {
        const be = e instanceof BankError ? e : null
        return fail(JSON.stringify({ error: be ? be.message : 'Bank read failed. Try again later.', code: be?.code ?? 'BANK_ERROR', ...(be?.retryAt ? { retryAt: be.retryAt } : {}) }))
      }
    },
  }
}

const account = { bankId: { type: 'string', description: 'from bank_list_accounts' }, accountId: { type: 'string', description: 'from bank_list_accounts' } }

const bankTools = (): NativeTool[] => [
  tool(
    'list_accounts',
    `List ${ownerName()}'s connected banks and accounts (ids, names, currencies, consent expiry). Get ids from here each time; they can change after a reconnect. Doesn't fetch balances.`,
    {},
    [],
    () => banking().banks(),
  ),
  tool(
    'get_balances',
    'Live balances of one account. Amounts are decimal strings with a currency; say which balance you mean (available vs booked) and when it was fetched if freshness matters.',
    account,
    ['bankId', 'accountId'],
    (a, signal) => banking().balances(String(a.bankId), String(a.accountId), signal),
  ),
  tool(
    'get_transactions',
    'Transactions of one account for a date range (dateFrom/dateTo YYYY-MM-DD). Follow nextCursor with the same account until complete=true before claiming the full history. Pending and booked records can be the same payment; identical payments without bank ids can both be real. On RATE_LIMITED wait until retryAt. Summarise; never save raw transaction lists to memory. Read-only: no payments.',
    { ...account, dateFrom: { type: 'string' }, dateTo: { type: 'string' }, cursor: { type: 'string' }, maxPages: { type: 'number', description: '1-10, default 3' } },
    ['bankId', 'accountId'],
    (a, signal) =>
      banking().transactions(
        { bankId: String(a.bankId), accountId: String(a.accountId), dateFrom: a.dateFrom, dateTo: a.dateTo, cursor: a.cursor, maxPages: a.maxPages === undefined ? 3 : Number(a.maxPages) },
        signal,
      ),
  ),
]

async function health(): Promise<Health> {
  let data: StoreData
  try {
    data = await banking().store.read()
  } catch {
    return needsSetup('The saved bank settings can’t be read.')
  }
  if (!data.app || data.banks.length === 0) return needsSetup('No bank is linked.')
  const expired = data.banks.filter((b) => b.needsReconnect || Date.parse(b.expiresAt) <= Date.now())
  if (expired.length === data.banks.length) return needsSetup(`Access ended for ${expired.map((b) => b.aspsp.name).join(', ')}, and igor can’t renew it yet.`)
  return ready
}

const manifest = {
  id: ID,
  version: '1.0.0',
  api: 1,
  name: 'Banks',
  about: 'Your bank accounts, to look at only.',
  category: 'money',
  via: 'Enable Banking',
  noun: 'the bank',
  builtin: true,
  tools: { list_accounts: 'read', get_balances: 'read', get_transactions: 'read' },
}
const icon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#0f766e"/><path fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M6 18h12M7.5 15v-4.5M10.5 15v-4.5M13.5 15v-4.5M16.5 15v-4.5M12 6l6 3H6z"/></svg>'

export const bank = builtin(manifest, icon, {
  health,
  available: () => existsSync(path.join(connectorDir(ID), 'banking.json')),
  // what's linked was linked elsewhere, so there's nothing to sign out of either
  async connect() {
    const { app, banks } = await banking().store.read()
    if (!app || !banks.length) throw new Error('No bank is linked, and igor can’t link one yet.')
    return { account: [...new Set(banks.map((b) => b.aspsp.name))].join(', ') }
  },
  native: { tools: bankTools },
})
