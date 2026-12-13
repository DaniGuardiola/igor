// From the key of the owner's application at Enable Banking to a bank that lets igor look. Connecting again renews a bank
// or adds one, or removes one.
import { randomUUID } from 'node:crypto'
import type { Connecting } from 'igor/plugin'
import { type App, BankError, call } from './api'
import { type Account, type Bank, Store, works } from './banking'

const PANEL = { label: 'Open Enable Banking', url: 'https://enablebanking.com/cp/applications' }
/** Nothing runs there: the owner copies the address from the page that doesn't load. */
const BACK = 'https://localhost:8766/callback'
const MAX_CONSENT = 180 * 24 * 3600_000

type Aspsp = Bank['aspsp']
interface Offered extends Aspsp {
  beta: boolean
  psu_types: string[]
  auth_methods: { name?: string; psu_type: string; approach: string; credentials?: { required: boolean }[] }[]
  /** seconds */
  maximum_consent_validity: number
}
interface Application {
  app: App
  /** where its banks send the browser */
  back: string
  countries: string[]
}

const isLocal = (url: string) => URL.canParse(url) && new URL(url).hostname === 'localhost'

/** Runs it, and returns what was wrong when that's something to say. */
async function attempt<T>(run: () => Promise<T>): Promise<T | string> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof BankError) return e.message
    throw e
  }
}

/** Leaves the new bank in `store`; until then everything is as it was. */
export async function connect(igor: Connecting): Promise<void> {
  const store = new Store(igor.dir)
  const { app, banks } = await store.read()
  const is = await application(igor, app)
  // another application can't use these
  const mine = banks.filter(() => is.app.id === app?.id)
  for (let error: string | undefined; ;) {
    const renew = mine.length ? await yours(igor, mine, error) : null
    if (renew === 'keep') return
    if (renew === 'remove') {
      const gone = await which(igor, mine)
      if (!gone) continue
      igor.working(`Removing ${gone.aspsp.name}`)
      await end(is.app, gone, igor.signal)
      return store.update((s) => void (s.banks = s.banks.filter((b) => b.id !== gone.id)))
    }
    const done = await attempt(async () => {
      const to = await find(igor, is, renew, mine.length ? undefined : error)
      const bank = await signIn(igor, is, to)
      if (!bank) return undefined
      // added once more it's the same one, unless it's somebody else's sign-in there
      const ibans = new Set(bank.accounts.map((a) => a.account_id?.iban).filter(Boolean))
      const old = renew ?? mine.find((b) => b.aspsp.name === to.name && b.accounts.some((a) => ibans.has(a.account_id?.iban)))
      await store.update((s) => {
        if (s.app?.id !== is.app.id) s.banks = []
        s.app = is.app
        const next = { ...bank, id: old?.id ?? bank.id }
        s.banks = old ? s.banks.map((b) => (b.id === old.id ? next : b)) : [...s.banks, next]
      })
      if (old) await end(is.app, old, igor.signal)
      return null
    })
    if (done === null) return
    error = done
  }
}

/** Takes the consent back. When that doesn't work, it runs out by itself. */
export const end = (app: App, { sessionId }: Bank, signal: AbortSignal) => call(app, `/sessions/${encodeURIComponent(sessionId)}`, signal, { method: 'DELETE' }).catch(() => {})

/** The one that's there as long as it's good, else the one of the key file the owner gives. */
async function application(igor: Connecting, had: App | undefined): Promise<Application> {
  let app = had
  for (let error: string | undefined; ;) {
    if (!app) {
      const { key, keyName = '' } = await igor.ask({
        title: 'The key of your application',
        detail: `Register one for production at Enable Banking, with the redirect URL ${BACK}`,
        action: PANEL,
        fields: [{ key: 'key', label: 'Key file', kind: 'file', placeholder: '….pem' }],
        error,
      })
      const id = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.exec(keyName)?.[0].toLowerCase()
      if (!id) {
        error = 'The file’s name has to stay as it was: it’s the ID of the application.'
        continue
      }
      app = { id, privateKey: key }
    }
    const mine = app
    try {
      igor.working('Checking your application')
      const ask = () => call(mine, '/application', igor.signal)
      const { environment, redirect_urls, countries, active } = await ask()
      if (environment !== 'PRODUCTION') throw new BankError('That application is only for trying out. Register one for production.', 'KEY_REFUSED')
      const back = redirect_urls.includes(BACK) ? BACK : redirect_urls.find(isLocal)
      if (!back) throw new BankError(`Its redirect URLs need ${BACK}`, 'KEY_REFUSED')
      if (!active)
        await igor.until({ title: 'Link your accounts', detail: 'Activate by linking accounts, on the application’s page.', action: PANEL }, async () => {
          const now = await attempt(ask)
          return typeof now !== 'string' && now.active
        })
      return { app: mine, back, countries }
    } catch (e) {
      // another key doesn't help when there's no internet
      if (!(e instanceof BankError) || e.code !== 'KEY_REFUSED') throw e
      error = e.message
      app = undefined
    }
  }
}

/** by its name, and one of its accounts when two have the same */
const called = (b: Bank, banks: Bank[]) =>
  [b.aspsp.name, banks.filter((x) => x.aspsp.name === b.aspsp.name).length > 1 && b.accounts.map((a) => a.account_id?.iban?.slice(-4)).find(Boolean)].filter(Boolean).join(' ··')

const SOON = 14 * 24 * 3600_000

/** one of them to renew, null for another bank, or 'remove' or 'keep' */
async function yours(igor: Connecting, banks: Bank[], error?: string): Promise<Bank | null | 'remove' | 'keep'> {
  const renew = (b: Bank) => ({ id: b.id, label: `Renew ${called(b, banks)}` })
  const isDue = (b: Bank) => !works(b) || Date.parse(b.expiresAt) < Date.now() + SOON
  const { choice } = await igor.ask({
    title: 'Your banks',
    error,
    choices: [
      ...banks.filter(isDue).map(renew),
      { id: 'add', label: 'Add a bank' },
      ...banks.filter((b) => !isDue(b)).map(renew),
      // the last one goes by disconnecting
      ...(banks.length > 1 ? [{ id: 'remove', label: 'Remove a bank' }] : []),
      ...(banks.some(works) ? [{ id: 'keep', label: 'Keep them as they are' }] : []),
    ],
  })
  return choice === 'keep' || choice === 'remove' ? choice : (banks.find((b) => b.id === choice) ?? null)
}

/** the one to remove, or null */
async function which(igor: Connecting, banks: Bank[]): Promise<Bank | null> {
  const { choice } = await igor.ask({ title: 'Remove a bank', choices: [...banks.map((b) => ({ id: b.id, label: called(b, banks) })), { id: 'back', label: 'Back' }] })
  return banks.find((b) => b.id === choice) ?? null
}

const signInWay = (b: Offered) => b.auth_methods.find((m) => m.psu_type === 'personal' && m.approach === 'REDIRECT' && !m.credentials?.some((c) => c.required))

/** the bank to renew, or the one the owner picks */
async function find(igor: Connecting, { app, countries }: Application, renew: Bank | null, error?: string): Promise<Offered> {
  const inWords = new Intl.DisplayNames(['en'], { type: 'region' })
  const all = countries.map((id) => ({ id, label: inWords.of(id) ?? id })).sort((a, b) => a.label.localeCompare(b.label, 'en'))
  for (;;) {
    const country = renew?.aspsp.country ?? (all.length === 1 && !error ? all[0].id : (await igor.ask({ title: 'Where is your bank?', choices: all, error })).choice)
    igor.working('Getting the banks')
    const { aspsps } = (await call(app, `/aspsps?${new URLSearchParams({ country, psu_type: 'personal', service: 'AIS' })}`, igor.signal)) as { aspsps: Offered[] }
    const banks = aspsps.filter((b) => !b.beta && b.psu_types.includes('personal') && signInWay(b))
    if (renew) {
      const same = banks.find((b) => b.name === renew.aspsp.name)
      if (!same) throw new BankError(`${renew.aspsp.name} isn’t at Enable Banking any more.`)
      return same
    }
    if (!banks.length) {
      error = `No bank in ${inWords.of(country)} works with this.`
      continue
    }
    const choices = banks.map((b) => ({ id: b.name, label: b.name })).sort((a, b) => a.label.localeCompare(b.label, 'en'))
    const other = all.length > 1 ? [{ id: 'country', label: 'Another country' }] : []
    // the end of a long list is far away
    const { choice } = await igor.ask({ title: 'Your bank', choices: choices.length > 8 ? [...other, ...choices] : [...choices, ...other] })
    const bank = banks.find((b) => b.name === choice)
    if (bank) return bank
    error = undefined
  }
}

/** null: the owner would rather have another bank */
async function signIn(igor: Connecting, { app, back }: Application, to: Offered): Promise<Bank | null> {
  const { name, country } = to
  for (let error: string | undefined; ;) {
    igor.working(`Connecting ${name}`)
    const state = randomUUID()
    const expiresAt = new Date(Date.now() + Math.min(MAX_CONSENT, to.maximum_consent_validity * 1000) - 60_000).toISOString()
    const { url } = await call(app, '/auth', igor.signal, {
      method: 'POST',
      body: { access: { valid_until: expiresAt, balances: true, transactions: true }, aspsp: { name, country }, psu_type: 'personal', auth_method: signInWay(to)!.name, redirect_url: back, state },
    })
    if (!/^https:\/\/([a-z0-9-]+\.)*enablebanking\.com\//.test(url)) throw new BankError('Enable Banking sent something that can’t be read.')

    let came: URLSearchParams
    do {
      const { choice, address } = await igor.ask({
        title: `Sign in to ${name}`,
        detail: 'The last page won’t load. That’s fine: paste its address here.',
        action: { label: 'Open the sign-in', url },
        // empty: an address only works once
        fields: [{ key: 'address', label: 'The address it ended on', kind: 'text', value: '', placeholder: `${back}…` }],
        choices: [{ id: 'other', label: 'Another bank' }],
        error,
      })
      if (choice) return null
      came = new URLSearchParams(address.slice(address.indexOf('?') + 1).replace(/#.*/, ''))
      error = 'That isn’t the address it ended on.'
    } while (came.get('state') !== state || !(came.get('code') || came.get('error')))

    const bank = await attempt(async () => {
      const code = came.get('code')
      if (!code) throw new BankError(came.get('error') === 'access_denied' ? 'You or the bank said no.' : 'The bank didn’t finish the sign-in.')
      igor.working(`Connecting ${name}`)
      const s = await call(app, '/sessions', igor.signal, { method: 'POST', body: { code } })
      const is: Bank = {
        id: randomUUID(),
        aspsp: { name, country },
        sessionId: s.session_id,
        accounts: (s.accounts as any[]).flatMap((a): Account[] =>
          a.uid ? [{ uid: a.uid, name: a.details || a.product || a.name || undefined, currency: a.currency, ...(a.account_id?.iban && { account_id: { iban: a.account_id.iban } }) }] : [],
        ),
        expiresAt: s.access?.valid_until ?? expiresAt,
      }
      const wrong = s.aspsp.name !== name || s.aspsp.country !== country ? `That was ${s.aspsp.name}.` : is.accounts.length ? null : 'None of the accounts there is linked at Enable Banking.'
      if (!wrong) return is
      await end(app, is, igor.signal)
      throw new BankError(wrong)
    })
    if (typeof bank !== 'string') return bank
    error = bank
  }
}
