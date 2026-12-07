// The real thing, offline: Rust crypto on the persisted store against a fake homeserver. Signing in
// with a password ends with a device that its own account cross-signed (what a bot channel requires).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MatrixAccountNeeds, MatrixEncryption } from '@shared/api'

// matrix-js-sdk keeps a long timer per /sync request alive after the client stops; don't let those
// hold this test process open
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
  const t = realSetTimeout(fn, ms, ...rest)
  if ((ms ?? 0) >= 10_000) t.unref()
  return t
}) as typeof setTimeout

const home = await mkdtemp(join(tmpdir(), 'igor-home-'))
process.env.IGOR_HOME = home
await import('../../config').then((c) => c.ensureHome())
const { signInAccount } = await import('./accounts')
const { openMatrixSession, deviceVerified } = await import('./client')
const { encodeRecoveryKey } = await import('matrix-js-sdk/lib/crypto-api')

test.after(() => rm(home, { recursive: true, force: true }))

const USER = '@helper:example.org'
const PASSWORD = 'pw-123456'
const APPROVE = 'https://account.example.org/account/?action=org.matrix.cross_signing_reset'

function fakeHomeserver() {
  const devices: Record<string, any> = {}
  const xsign: Record<string, any> = {}
  const auths: unknown[] = []
  const accountData: Record<string, any> = {}
  /** account data the next sync reports */
  const news = new Set<string>()
  /** 'password', or matrix.org's way: new keys for an account that has some need an OK on its website */
  const policy = { approval: false, approved: false }
  let device = 0
  let token = ''
  let syncs = 0
  /** users whose keys changed since the last sync (a real server reports them in device_lists) */
  const changed = new Set<string>()
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const handler = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : null
    const url = new URL(String(req ? req.url : input))
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    const raw = init?.body ?? (req && method !== 'GET' ? await req.text() : undefined)
    const body = raw ? JSON.parse(String(raw)) : null
    const p = url.pathname.replace(/^\/_matrix\/client\/(v3|r0|unstable|v1)/, '')
    if (p === '/login' && method === 'POST') {
      if (body.password !== PASSWORD) return json({ errcode: 'M_FORBIDDEN' }, 403)
      token = `tok-${++device}`
      return json({ user_id: USER, device_id: `DEV${device}`, access_token: token })
    }
    if (p === '/logout') return json({})
    if (p === '/account/whoami') return json({ user_id: USER, device_id: `DEV${/tok-(\d+)/.exec(new Headers(init?.headers ?? req?.headers).get('authorization') ?? '')?.[1] ?? device}` })
    if (p === '/versions') return json({ versions: ['v1.11'], unstable_features: {} })
    if (p === '/capabilities') return json({ capabilities: {} })
    if (p.startsWith('/pushrules')) return json({ global: {} })
    if (/\/user\/[^/]+\/filter$/.test(p)) return json({ filter_id: '1' })
    if (p.startsWith('/room_keys/version')) return json({ errcode: 'M_NOT_FOUND', error: 'No backup' }, 404)
    if (/\/account_data\//.test(p)) {
      const type = decodeURIComponent(p.split('/').at(-1)!)
      if (method === 'GET') return accountData[type] ? json(accountData[type]) : json({ errcode: 'M_NOT_FOUND' }, 404)
      accountData[type] = body
      news.add(type)
      return json({})
    }
    if (p === '/sync') {
      // a long poll that ends early when the client stops (as real fetch does)
      const signal = init?.signal ?? req?.signal
      if (syncs++ > 0)
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 50)
          signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true })
        })
      const device_lists = { changed: [...changed], left: [] }
      changed.clear()
      const events = [...(url.searchParams.has('since') ? news : Object.keys(accountData))].map((type) => ({ type, content: accountData[type] }))
      news.clear()
      return json({ next_batch: `s${syncs}`, rooms: {}, account_data: { events }, to_device: { events: [] }, device_lists, device_one_time_keys_count: { signed_curve25519: 50 } })
    }
    if (p === '/keys/upload') {
      if (body?.device_keys) devices[body.device_keys.device_id] = body.device_keys
      return json({ one_time_key_counts: { signed_curve25519: Object.keys(body?.one_time_keys ?? {}).length } })
    }
    if (p === '/keys/query') {
      return json({
        device_keys: { [USER]: devices },
        ...(xsign.master ? { master_keys: { [USER]: xsign.master }, self_signing_keys: { [USER]: xsign.self_signing }, user_signing_keys: { [USER]: xsign.user_signing } } : {}),
        failures: {},
      })
    }
    if (p === '/keys/device_signing/upload') {
      auths.push(body?.auth ?? null)
      if (policy.approval && xsign.master) {
        if (!policy.approved) return json({ flows: [{ stages: ['org.matrix.cross_signing_reset'] }], params: { 'org.matrix.cross_signing_reset': { url: APPROVE } }, session: 'uia-2' }, 401)
      } else if (body?.auth?.type !== 'm.login.password' || body.auth.password !== PASSWORD || body.auth.session !== 'uia-1')
        return json({ flows: [{ stages: ['m.login.password'] }], params: {}, session: 'uia-1' }, 401)
      xsign.master = body.master_key
      xsign.self_signing = body.self_signing_key
      xsign.user_signing = body.user_signing_key
      changed.add(USER)
      return json({})
    }
    if (p === '/keys/signatures/upload') {
      for (const [keyId, signed] of Object.entries<any>(body?.[USER] ?? {})) {
        const target = devices[keyId] ?? Object.values(xsign).find((k: any) => Object.keys(k.keys ?? {}).some((x) => x.endsWith(`:${keyId}`)))
        if (target) for (const [u, sigs] of Object.entries<any>(signed.signatures ?? {})) target.signatures = { ...target.signatures, [u]: { ...target.signatures?.[u], ...sigs } }
      }
      changed.add(USER)
      return json({ failures: {} })
    }
    if (p.startsWith('/keys/changes') || p.startsWith('/sendToDevice') || p.startsWith('/keys/claim')) return json({})
    return json({})
  }
  return { handler, devices, xsign, auths, accountData, policy, token: () => token }
}

test('a password sign-in ends with an encrypted, cross-signed device', { timeout: 60_000 }, async () => {
  const hs = fakeHomeserver()
  const original = globalThis.fetch
  globalThis.fetch = hs.handler as typeof fetch
  try {
    const { config } = await signInAccount(
      { username: 'helper', password: PASSWORD, homeserver: 'example.org' },
      {
        existing: () => [],
        ownerId: () => '@sam:example.org',
        fetch: hs.handler as typeof fetch,
      },
    )
    assert.equal(config.botUserId, USER)
    // the account's keys went up after a password check, and they signed this device
    assert.ok(hs.xsign.master && hs.xsign.self_signing)
    assert.deepEqual(hs.auths[0], null, 'first tried without asking again')
    assert.equal((hs.auths.at(-1) as any).password, PASSWORD)
    const dev = hs.devices.DEV1
    const ssk = Object.keys(hs.xsign.self_signing.keys)[0]
    assert.ok(dev.signatures[USER][ssk], 'the device is signed by the self-signing key')
    // the crypto store is on disk: a channel can open the same device again, verified
    assert.ok((await readdir(join(config.dataDir, 'crypto'))).some((f) => f.endsWith('.crypto')))
    const session = await openMatrixSession({ dataDir: config.dataDir, server: config.homeserver, token: 'tok-1' })
    try {
      assert.equal(await deviceVerified(session), true)
    } finally {
      await session.close()
    }
  } finally {
    globalThis.fetch = original
  }
})

test('an account with encryption from another app: its recovery key, or starting over', { timeout: 120_000 }, async () => {
  const hs = fakeHomeserver()
  const original = globalThis.fetch
  globalThis.fetch = hs.handler as typeof fetch
  const signIn = (encryption?: MatrixEncryption) =>
    signInAccount({ username: 'helper', password: PASSWORD, homeserver: 'example.org', encryption }, { existing: () => [], ownerId: () => null, fetch: hs.handler as typeof fetch })
  const needs =
    (want: MatrixAccountNeeds, message = /./) =>
    (e: any) => {
      assert.deepEqual(e.needs, want, e.message)
      assert.equal(e.status, 409)
      assert.match(e.message, message)
      return true
    }
  const trusted = async (dataDir: string, server: string) => {
    const session = await openMatrixSession({ dataDir, server, token: hs.token() })
    try {
      return await deviceVerified(session)
    } finally {
      await session.close()
    }
  }
  try {
    // the other app: it makes the account's keys, and later a recovery key to keep them under
    const other = (await signIn()).config
    const master = () => JSON.stringify(hs.xsign.master.keys)
    const first = master()
    await assert.rejects(signIn(), needs({ kind: 'encryption', recoveryKey: false }), 'keys, but nothing to recover them from')
    const session = await openMatrixSession({ dataDir: other.dataDir, server: other.homeserver, token: 'tok-1' })
    const key = crypto.getRandomValues(new Uint8Array(32))
    session.secretKeys.getSecretStorageKey = async ({ keys }) => [Object.keys(keys)[0], key]
    await session.client.getCrypto()!.bootstrapSecretStorage({ createSecretStorageKey: async () => ({ privateKey: key, keyInfo: {} }) as any })
    await session.close()
    assert.ok(hs.accountData['m.cross_signing.master'].encrypted)

    // nothing is replaced without a word
    await assert.rejects(signIn(), needs({ kind: 'encryption', recoveryKey: true }, /another app/))
    const wrong = encodeRecoveryKey(crypto.getRandomValues(new Uint8Array(32)))!
    for (const bad of ['nonsense', wrong]) await assert.rejects(signIn({ recoveryKey: bad }), needs({ kind: 'encryption', recoveryKey: true }, /isn't the recovery key/))
    assert.equal(master(), first)

    // the recovery key: the same keys sign the new device
    const joined = (await signIn({ recoveryKey: encodeRecoveryKey(key)! })).config
    assert.equal(master(), first)
    assert.equal(await trusted(joined.dataDir, joined.homeserver), true)

    // starting over waits for the OK on the server's page, and leaves everything as it was until then
    hs.policy.approval = true
    const before = JSON.stringify(hs.accountData)
    await assert.rejects(signIn({ startOver: true }), needs({ kind: 'approval', url: APPROVE }))
    assert.equal(master(), first)
    assert.equal(JSON.stringify(hs.accountData), before)
    hs.policy.approved = true
    const fresh = (await signIn({ startOver: true })).config
    assert.notEqual(master(), first)
    assert.deepEqual(hs.accountData['m.secret_storage.default_key'], {}, 'the old recovery key is forgotten')
    assert.deepEqual(hs.accountData['m.cross_signing.master'], {})
    assert.equal(await trusted(fresh.dataDir, fresh.homeserver), true)
  } finally {
    globalThis.fetch = original
  }
})
