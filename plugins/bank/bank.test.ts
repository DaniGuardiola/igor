import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type Connecting, SignedOut, type Step } from 'igor/plugin'
import plugin from './index'
import { type Bank, Store } from './banking'

const ID = '0b3c1a4e-1111-4222-8333-0123456789ab'
const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const BACK = 'https://localhost:8766/callback'
const DAY = 24 * 3600_000

const way = { name: 'app', psu_type: 'personal', approach: 'REDIRECT' }
const aspsp = (name: string, more: object = {}) => ({ name, country: 'FI', beta: false, psu_types: ['personal'], auth_methods: [way], maximum_consent_validity: 90 * 86_400, ...more })

/** Enable Banking: what's wrong with it, and what it was asked */
function service(t: TestContext) {
  const is = {
    application: { environment: 'PRODUCTION', active: true, redirect_urls: [BACK], countries: ['FI', 'ES'] } as Record<string, unknown>,
    aspsps: [aspsp('Other Bank'), aspsp('Example Bank'), aspsp('Beta Bank', { beta: true }), aspsp('Card Bank', { auth_methods: [{ ...way, credentials: [{ required: true }] }] })],
    accounts: [{ uid: 'acc1', details: 'Everyday', name: 'Sam', currency: 'EUR', account_id: { iban: 'FI00123456789' } }, { currency: 'EUR' }] as unknown[],
    /** answers by path, before any other */
    says: {} as Record<string, () => Response>,
    /** method, path, body */
    asked: [] as [string, string, any][],
    sessions: 0,
    state: '',
  }
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    const url = new URL(address)
    assert.equal(url.origin, 'https://api.enablebanking.com')
    const [head, body, signed] = (init.headers as Record<string, string>).Authorization.replace('Bearer ', '').split('.')
    const said = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString())
    assert.deepEqual([said(head).alg, said(body).aud], ['RS256', 'api.enablebanking.com'])
    if (said(head).kid !== ID) return Response.json({ code: 403, message: 'Application does not exist' }, { status: 403 })
    if (!verify('RSA-SHA256', Buffer.from(`${head}.${body}`), createPublicKey(KEY), Buffer.from(signed, 'base64url'))) return Response.json({ message: 'no' }, { status: 401 })
    const sent = init.body ? JSON.parse(String(init.body)) : undefined
    is.asked.push([init.method ?? 'GET', url.pathname + url.search, sent])
    const own = is.says[url.pathname]
    if (own) return own()
    if (url.pathname === '/application') return Response.json(is.application)
    if (url.pathname === '/aspsps') return Response.json({ aspsps: url.searchParams.get('country') === 'FI' ? is.aspsps : [] })
    if (url.pathname === '/auth') {
      is.state = sent.state
      return Response.json({ url: 'https://tilisy.enablebanking.com/welcome?x=1' })
    }
    if (url.pathname === '/sessions')
      return Response.json({
        session_id: `s${++is.sessions}`,
        accounts: is.accounts,
        aspsp: is.asked.findLast(([, p]) => p === '/auth')![2].aspsp,
        access: { valid_until: new Date(Date.now() + 90 * DAY).toISOString() },
      })
    return Response.json({ message: 'OK' })
  })
  return is
}
const fails = (status: number, error?: string, headers?: Record<string, string>) => () => Response.json({ error, message: 'account FI00123456789' }, { status, headers })

type Answer = Record<string, string> | ((step: Step) => Record<string, string>)
function owner(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-bank-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const igor = { values: {}, owner: { name: 'Sam', timezone: 'Europe/Lisbon' }, dir, signal: new AbortController().signal }
  const store = new Store(dir)
  return {
    igor,
    store,
    tool: (name: string, args = {}) => plugin.tools![name].run(args, igor) as Promise<any>,
    /** answers what it asks; returns its questions, with what was wrong */
    async connect(...answers: Answer[]) {
      const steps: Step[] = []
      const connecting: Connecting = {
        ...igor,
        working() {},
        async ask(step) {
          steps.push(step)
          const answer = answers.shift()
          if (!answer) throw new Error(`nobody answers “${step.title}” (${step.error})`)
          return typeof answer === 'function' ? answer(step) : answer
        },
        async until(step, done) {
          steps.push(step)
          while (!(await done()));
        },
      }
      await plugin.connect!(connecting)
      assert.deepEqual(answers, [])
      return steps
    },
  }
}
const file = { key: KEY, keyName: `${ID} (1).pem` }
const says = (steps: Step[]) => steps.map((s) => [s.title, s.error])
const bank = (name: string, more: Partial<Bank> = {}): Bank => ({
  id: name,
  aspsp: { name, country: 'FI' },
  sessionId: `old ${name}`,
  accounts: [{ uid: 'old' }],
  expiresAt: '2099-01-01T00:00:00Z',
  ...more,
})
const has = (store: Store, banks: Bank[]) => store.update((d) => void Object.assign(d, { app: { id: ID, privateKey: KEY }, banks }))

test('from a key file to a bank', async (t) => {
  const is = service(t)
  const sam = owner(t)
  const steps = await sam.connect(file, { choice: 'FI' }, { choice: 'Example Bank' }, () => ({ address: `${BACK}?state=${is.state}&code=c1` }))
  assert.deepEqual(says(steps), [
    ['The key of your application', undefined],
    ['Where is your bank?', undefined],
    ['Your bank', undefined],
    ['Sign in to Example Bank', undefined],
  ])
  assert.equal(steps[0].fields![0].kind, 'file')
  assert.deepEqual(
    steps[1].choices!.map((c) => c.label),
    ['Finland', 'Spain'],
  )
  assert.deepEqual(
    steps[2].choices!.map((c) => c.label),
    ['Example Bank', 'Other Bank', 'Another country'],
    'only those that work, by name',
  )
  assert.equal(steps[3].action!.url, 'https://tilisy.enablebanking.com/welcome?x=1')

  const [, , asked] = is.asked.find(([, p]) => p === '/auth')!
  assert.deepEqual([asked.aspsp, asked.psu_type, asked.auth_method, asked.redirect_url], [{ name: 'Example Bank', country: 'FI' }, 'personal', 'app', BACK])
  assert.ok(Math.abs(Date.parse(asked.access.valid_until) - Date.now() - 90 * DAY) < 120_000, 'as long as the bank allows')
  assert.deepEqual(is.asked.at(-1), ['POST', '/sessions', { code: 'c1' }])

  assert.equal(fs.statSync(sam.store.file).mode & 0o777, 0o600)
  const { app, banks } = await sam.store.read()
  assert.deepEqual(app, { id: ID, privateKey: KEY })
  assert.deepEqual(banks[0].accounts, [{ uid: 'acc1', name: 'Everyday', currency: 'EUR', account_id: { iban: 'FI00123456789' } }], 'one without an id can’t be looked at')
  const linked = (await plugin.check!(sam.igor))!
  assert.equal(linked.account, 'Example Bank')
  assert.deepEqual(linked.ends, [{ on: banks[0].expiresAt, what: 'Example Bank' }])
  assert.deepEqual((await sam.tool('list_accounts')).banks[0].accounts, [{ id: 'acc1', name: 'Everyday', currency: 'EUR', ibanLast4: '6789' }])
})

test('a key that isn’t right, and an application that isn’t ready', async (t) => {
  const is = service(t)
  const sam = owner(t)
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  is.says['/application'] = fails(403)
  const set = (more: object) => () => {
    delete is.says['/application']
    is.application = { ...is.application, environment: 'PRODUCTION', redirect_urls: [BACK], ...more }
    return file
  }
  let looks = 0
  const steps = await sam.connect(
    { key: KEY, keyName: 'key.pem' },
    { key: 'hello', keyName: `${ID}.pem` },
    { key: other, keyName: `${ID}.pem` },
    file,
    set({ environment: 'SANDBOX' }),
    set({ redirect_urls: ['https://example.com/back'] }),
    () => {
      const ready = (active: boolean) => Response.json({ ...is.application, redirect_urls: ['https://localhost/igor'], active })
      is.says['/application'] = () => (++looks === 2 ? fails(500)() : ready(looks > 2))
      return file
    },
    { choice: 'FI' },
    { choice: 'Other Bank' },
    (step) => {
      assert.match(step.fields![0].placeholder!, /^https:\/\/localhost\/igor/, 'the one it has will do')
      return { address: `localhost/igor?code=c&state=${is.state}#x` }
    },
  )
  const key = 'The key of your application'
  assert.deepEqual(says(steps).slice(0, 8), [
    [key, undefined],
    [key, 'The file’s name has to stay as it was: it’s the ID of the application.'],
    [key, 'That isn’t the key file of an application.'],
    [key, 'Enable Banking doesn’t take this key.'],
    [key, 'Enable Banking doesn’t take this key.'],
    [key, 'That application is only for trying out. Register one for production.'],
    [key, `Its redirect URLs need ${BACK}`],
    ['Link your accounts', undefined],
  ])
})

test('the address it ended on: pasted wrong, refused, used up, of another bank', async (t) => {
  const is = service(t)
  const sam = owner(t)
  const back = (query: string) => () => ({ address: `${BACK}?state=${is.state}&${query}` })
  let first = ''
  const steps = await sam.connect(
    file,
    { choice: 'ES' },
    { choice: 'FI' },
    { choice: 'Other Bank' },
    { choice: 'other' },
    { choice: 'FI' },
    { choice: 'country' },
    { choice: 'FI' },
    { choice: 'Example Bank' },
    () => ((first = is.state), { address: 'example.com' }),
    () => ({ address: `${BACK}?state=another&code=c` }),
    () => (assert.equal(is.state, first, 'the page that is open still counts'), back('error=access_denied&error_description=FI00123456789')()),
    () => (assert.notEqual(is.state, first), (is.says['/sessions'] = fails(422, 'EXPIRED_AUTHORIZATION_CODE')), back('code=c')()),
    () => ((is.says['/sessions'] = () => Response.json({ session_id: 'x', accounts: [], aspsp: { name: 'Example Bank', country: 'FI' } })), back('code=c')()),
    () => ((is.says['/sessions'] = () => Response.json({ session_id: 'y', accounts: is.accounts, aspsp: { name: 'Third Bank', country: 'FI' } })), back('code=c')()),
    () => (delete is.says['/sessions'], back('code=c')()),
  )
  const sign = 'Sign in to Example Bank'
  assert.deepEqual(says(steps).slice(2), [
    ['Where is your bank?', 'No bank in Spain works with this.'],
    ['Your bank', undefined],
    ['Sign in to Other Bank', undefined],
    ['Where is your bank?', undefined],
    ['Your bank', undefined],
    ['Where is your bank?', undefined],
    ['Your bank', undefined],
    [sign, undefined],
    [sign, 'That isn’t the address it ended on.'],
    [sign, 'That isn’t the address it ended on.'],
    [sign, 'You or the bank said no.'],
    [sign, 'That took too long.'],
    [sign, 'None of the accounts there is linked at Enable Banking.'],
    [sign, 'That was Third Bank.'],
  ])
  assert.deepEqual(
    is.asked.filter(([m]) => m === 'DELETE').map(([, p]) => p),
    ['/sessions/x', '/sessions/y'],
    'what isn’t kept is ended',
  )
  assert.equal((await sam.store.read()).banks.length, 1)
})

test('connecting again: renews, adds, removes', async (t) => {
  const is = service(t)
  const sam = owner(t)
  await has(sam.store, [bank('Other Bank', { accounts: [{ uid: 'old', account_id: { iban: 'FI99' } }] }), bank('Example Bank', { needsReconnect: true })])
  assert.equal((await plugin.check!(sam.igor))!.account, 'Other Bank, Example Bank')

  const back = () => ({ address: `${BACK}?code=c&state=${is.state}` })
  is.says['/auth'] = fails(400, 'ASPSP_ERROR')
  const steps = await sam.connect({ choice: 'Example Bank' }, () => (delete is.says['/auth'], { choice: 'Example Bank' }), back)
  assert.deepEqual(
    steps[0].choices!.map((c) => c.label),
    ['Renew Example Bank', 'Add a bank', 'Renew Other Bank', 'Remove a bank'],
  )
  assert.deepEqual(says(steps), [
    ['Your banks', undefined],
    ['Your banks', 'The bank has a problem. Try again later.'],
    ['Sign in to Example Bank', undefined],
  ])
  const then = (await sam.store.read()).banks
  assert.deepEqual(
    then.map((b) => [b.id, b.sessionId, b.needsReconnect]),
    [
      ['Other Bank', 'old Other Bank', undefined],
      ['Example Bank', 's1', undefined],
    ],
  )
  assert.deepEqual(is.asked.at(-1)!.slice(0, 2), ['DELETE', '/sessions/old%20Example%20Bank'], 'only once the new one is kept')

  // somebody else's sign-in there is one more; the same again isn't
  await sam.connect({ choice: 'add' }, { choice: 'FI' }, { choice: 'Other Bank' }, back)
  await sam.connect({ choice: 'add' }, { choice: 'FI' }, { choice: 'Other Bank' }, back)
  assert.deepEqual(
    (await sam.store.read()).banks.map((b) => [b.aspsp.name, b.sessionId]),
    [
      ['Other Bank', 'old Other Bank'],
      ['Example Bank', 's1'],
      ['Other Bank', 's3'],
    ],
  )

  // only one of them goes
  const [, them] = await sam.connect({ choice: 'remove' }, { choice: 'back' }, { choice: 'remove' }, { choice: 'Example Bank' })
  assert.deepEqual(
    them.choices!.map((c) => c.label),
    ['Other Bank ··FI99', 'Example Bank', 'Other Bank ··6789', 'Back'],
  )
  assert.deepEqual(is.asked.at(-1)!.slice(0, 2), ['DELETE', '/sessions/s1'])

  is.asked = []
  await plugin.disconnect!(sam.igor)
  assert.deepEqual(is.asked.map(([m, p]) => `${m} ${p}`).sort(), ['DELETE /sessions/old%20Other%20Bank', 'DELETE /sessions/s3'])
})

test('removing the last bank that works asks to renew what’s left', async (t) => {
  const is = service(t)
  const sam = owner(t)
  await has(sam.store, [bank('Other Bank'), bank('Example Bank', { needsReconnect: true })])
  const steps = await sam.connect({ choice: 'remove' }, { choice: 'Other Bank' }, { choice: 'Example Bank' }, () => ({ address: `${BACK}?code=c&state=${is.state}` }))
  assert.deepEqual(
    steps[2].choices!.map((c) => c.label),
    ['Renew Example Bank', 'Add a bank'],
  )
  assert.equal((await plugin.check!(sam.igor))!.account, 'Example Bank')
})

test('no internet isn’t the key’s fault; an application that’s gone is, and takes its banks with it', async (t) => {
  const is = service(t)
  const sam = owner(t)
  await has(sam.store, [bank('Example Bank')])
  is.says['/application'] = () => {
    throw new Error('offline')
  }
  await assert.rejects(sam.connect(), /can’t be reached/)
  await assert.rejects(Promise.resolve(plugin.check!(sam.igor)), (e: Error) => !(e instanceof SignedOut) && /can’t be reached/.test(e.message))
  delete is.says['/application']
  await sam.store.update((d) => void (d.app!.id = 'another'))
  await assert.rejects(Promise.resolve(plugin.check!(sam.igor)), SignedOut)
  is.aspsps.push(...Array.from({ length: 9 }, (_, i) => aspsp(`Bank ${i}`)))
  const choose = (step: Step) => (assert.equal(step.choices![0].id, 'country', 'nobody finds it under that many'), { choice: 'Other Bank' })
  const steps = await sam.connect(file, { choice: 'FI' }, choose, () => ({ address: `${BACK}?code=c&state=${is.state}` }))
  assert.equal(steps[0].error, 'Enable Banking doesn’t take this key.')
  assert.deepEqual(
    (await sam.store.read()).banks.map((b) => b.aspsp.name),
    ['Other Bank'],
  )
})

test('what banks refuse is said without what they sent', async (t) => {
  const is = service(t)
  const sam = owner(t)
  const ask = { bankId: 'Example Bank', accountId: 'old' }
  await has(sam.store, [bank('Example Bank'), bank('Other Bank')])
  is.says['/accounts/old/balances'] = () => Response.json({ balances: [{ balance_amount: { amount: '1.00', currency: 'EUR' } }] })
  assert.equal((await sam.tool('get_balances', ask)).balances.length, 1)

  is.says['/accounts/old/balances'] = fails(429, 'ASPSP_RATE_LIMIT_EXCEEDED', { 'retry-after': '120' })
  const wait = /asked too often. Wait until 20\d\d-/
  await assert.rejects(sam.tool('get_balances', ask), wait)
  const n = is.asked.length
  await assert.rejects(sam.tool('get_balances', ask), wait)
  assert.equal(is.asked.length, n, 'it isn’t asked again before that')
  assert.equal((await plugin.check!(sam.igor))!.account, 'Example Bank, Other Bank', 'which isn’t a reason to sign in again')
  is.says['/accounts/old/balances'] = () => Response.json({ balances: [] })
  assert.deepEqual((await sam.tool('get_balances', { ...ask, bankId: 'Other Bank' })).balances, [], 'another bank goes on')
  await sam.store.update((d) => void delete d.banks[0].retryAt)

  is.says['/accounts/old/balances'] = fails(401, 'EXPIRED_SESSION')
  await assert.rejects(sam.tool('get_balances', ask), (e: Error) => !(e instanceof SignedOut) && /^Example Bank doesn’t let igor in any more.*Ask Sam/.test(e.message) && !e.message.includes('FI00'))
  assert.deepEqual(
    (await sam.tool('list_accounts')).banks.map((b: any) => b.status),
    ['reconnect_required', 'connected'],
  )
  await assert.rejects(sam.tool('get_balances', { ...ask, bankId: 'Other Bank' }), SignedOut, 'that was the last one')
  await assert.rejects(sam.tool('list_accounts'), SignedOut)
  await assert.rejects(sam.tool('get_balances', { ...ask, bankId: 'x' }), SignedOut)
})

test('transactions come in pages, each once', async (t) => {
  const is = service(t)
  const sam = owner(t)
  await has(sam.store, [bank('Example Bank')])
  const pages: Record<string, unknown> = {
    '': {
      transactions: [
        { transaction_id: 't1', status: 'BOOK' },
        { transaction_id: 't2', status: 'BOOK' },
      ],
      continuation_key: 'k1',
    },
    k1: { transactions: [{ transaction_id: 't2', status: 'BOOK' }, { status: 'BOOK' }], continuation_key: 'k2' },
    k2: { transactions: [{ transaction_id: 't3', status: 'PDNG' }] },
  }
  is.says['/accounts/old/transactions'] = () => Response.json(pages[new URLSearchParams(is.asked.at(-1)![1].split('?')[1]).get('continuation_key') ?? ''])
  const ask = { bankId: 'Example Bank', accountId: 'old', maxPages: 2 }
  const first = await sam.tool('get_transactions', { ...ask, dateFrom: '2026-11-01' })
  assert.deepEqual([first.transactions.length, first.complete], [3, false], 't1, t2 once, and the one without an id')
  assert.match(is.asked.at(-1)![1], /date_from=2026-11-01&continuation_key=k1/)
  const rest = await sam.tool('get_transactions', { ...ask, cursor: first.nextCursor })
  assert.deepEqual([rest.transactions.length, rest.complete, rest.nextCursor], [1, true, null])
  await assert.rejects(sam.tool('get_transactions', { ...ask, dateFrom: '2026-13-01' }), /dates like/)
  await assert.rejects(sam.tool('get_transactions', { ...ask, dateTo: '2026-12-01' }), /with dateFrom/)
  await assert.rejects(sam.tool('get_transactions', { ...ask, accountId: 'nope' }), /doesn’t belong/)
  await assert.rejects(sam.tool('get_transactions', { ...ask, cursor: 'nope' }), /cursor expired/)
})
