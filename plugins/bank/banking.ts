// The banks the owner let igor look at (banking.json in the plugin's folder), and what's in them.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type App, BankError, call, tooOften } from './api'

export interface Account {
  uid: string
  name?: string
  currency?: string
  account_id?: { iban?: string }
}
export interface Bank {
  id: string
  aspsp: { name: string; country: string }
  sessionId: string
  accounts: Account[]
  /** when the consent ends */
  expiresAt: string
  needsReconnect?: boolean
  /** it was asked too often, and answers again then */
  retryAt?: string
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
  cursors?: Record<string, Cursor>
}

export const works = (b: Bank) => !b.needsReconnect && Date.parse(b.expiresAt) > Date.now()

/** banking.json, written under an mkdir lock: while the owner connects a bank, the tools run in another process. */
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
      throw new BankError('The saved banks can’t be read.')
    }
  }
  async update<T>(change: (d: StoreData) => T | Promise<T>): Promise<T> {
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
        if (i >= 100) throw new BankError('The saved banks are busy. Try again.')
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

export class Banking {
  constructor(
    readonly store: Store,
    /** for whoever reads the errors */
    readonly owner: string,
    readonly signal: AbortSignal,
  ) {}

  async list() {
    const { banks } = await this.store.read()
    return banks.map((b) => ({
      id: b.id,
      name: b.aspsp.name,
      country: b.aspsp.country,
      expiresAt: b.expiresAt,
      status: works(b) ? 'connected' : 'reconnect_required',
      accounts: b.accounts.map((a) => ({ id: a.uid, name: a.name, currency: a.currency, ibanLast4: a.account_id?.iban?.slice(-4) })),
    }))
  }

  private over = (b: Bank) => new BankError(`${b.aspsp.name} doesn’t let igor in any more: its consent is over. Ask ${this.owner} to connect Banks again and renew it.`, 'RECONNECT_REQUIRED')

  private async bankOf(bankId: string, accountId: string): Promise<Bank> {
    const b = (await this.store.read()).banks.find((x) => x.id === bankId)
    if (!b) throw new BankError('There’s no such bank. bank_list_accounts has the current ids.')
    if (!works(b)) throw this.over(b)
    if (!b.accounts.some((a) => a.uid === accountId)) throw new BankError('That account doesn’t belong to this bank. bank_list_accounts has the current ids.')
    return b
  }

  private async readAccount(bankId: string, accountId: string, what: string) {
    const b = await this.bankOf(bankId, accountId)
    const { app } = await this.store.read()
    if (!app) throw new BankError('No bank is connected.', 'KEY_REFUSED')
    if (b.retryAt && Date.parse(b.retryAt) > Date.now()) throw tooOften(b.retryAt)
    const note = (what: Partial<Bank>) =>
      this.store.update((s) => {
        s.banks = s.banks.map((x) => (x.sessionId === b.sessionId ? { ...x, ...what } : x))
      })
    try {
      return await call(app, `/accounts/${encodeURIComponent(accountId)}/${what}`, this.signal)
    } catch (e) {
      const { code, retryAt } = e as BankError
      if (code === 'RATE_LIMITED') await note({ retryAt })
      if (code !== 'RECONNECT_REQUIRED') throw e
      await note({ needsReconnect: true, expiresAt: new Date().toISOString() })
      throw this.over(b)
    }
  }

  async balances(bankId: string, accountId: string) {
    return { fetchedAt: new Date().toISOString(), ...(await this.readAccount(bankId, accountId, 'balances')) }
  }

  async transactions(o: { bankId: string; accountId: string; dateFrom?: string; dateTo?: string; cursor?: string; maxPages: number }) {
    let { dateFrom, dateTo } = o
    const b = await this.bankOf(o.bankId, o.accountId)
    let saved: Cursor | undefined
    if (o.cursor) {
      saved = (await this.store.read()).cursors?.[o.cursor]
      if (!saved || saved.bankId !== o.bankId || saved.accountId !== o.accountId || saved.sessionId !== b.sessionId || saved.expires < Date.now())
        throw new BankError('That cursor expired or belongs to another account. Start the date range again.')
      ;({ dateFrom, dateTo } = saved)
    }
    for (const d of [dateFrom, dateTo])
      if (d !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) throw new BankError('Use dates like 2026-12-01.')
    if ((dateTo && !dateFrom) || (dateFrom && dateTo && dateFrom > dateTo)) throw new BankError('Choose a valid date range, with dateFrom.')
    const seen = new Set(saved?.seen ?? [])
    const transactions: unknown[] = []
    const keys = new Set<string>()
    let key = saved?.key
    let pages = 0
    do {
      if (key && keys.has(key)) throw new BankError('The bank sent the same page twice. Try again later.')
      if (key) keys.add(key)
      const params = new URLSearchParams()
      if (dateFrom) params.set('date_from', dateFrom)
      if (dateTo) params.set('date_to', dateTo)
      if (key) params.set('continuation_key', key)
      const r = await this.readAccount(o.bankId, o.accountId, `transactions?${params}`)
      if (!Array.isArray(r.transactions)) throw new BankError('The bank sent something that can’t be read.')
      for (const t of r.transactions) {
        // without an id of the bank's, two that look the same are two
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
    } while (key && pages < o.maxPages && seen.size < 10_000)
    let nextCursor: string | null = null
    if (key) {
      const id = randomUUID()
      nextCursor = id
      const next: Cursor = { bankId: o.bankId, accountId: o.accountId, sessionId: b.sessionId, dateFrom, dateTo, key, seen: [...seen].slice(-10_000), expires: Date.now() + 3600_000 }
      await this.store.update((s) => {
        const going = Object.entries(s.cursors ?? {}).filter(([, c]) => c.expires > Date.now())
        s.cursors = { ...Object.fromEntries(going.slice(-99)), [id]: next }
      })
    }
    return { transactions, nextCursor, complete: !key, pages, fetchedAt: new Date().toISOString() }
  }
}
