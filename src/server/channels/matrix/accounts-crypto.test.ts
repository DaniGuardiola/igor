// The real thing, offline: Rust crypto on the persisted store against a fake homeserver. A fresh sign-in
// ends with a device that its own account cross-signed (what a bot channel requires).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
const { keepSession, logIn } = await import('./accounts')
const { Flow } = await import('../../flow')
const { openMatrixSession, deviceVerified } = await import('./client')
const { encodeRecoveryKey } = await import('matrix-js-sdk/lib/crypto-api')

test.after(() => rm(home, { recursive: true, force: true }))

const USER = '@helper:example.org'
const ROOM = '!chat:example.org'
const PASSWORD = 'pw-123456'
const SERVER = { name: 'example.org', base: 'https://matrix.example.org' }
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
  /** what the next sync says about its room, and who is in there */
  const room: unknown[] = []
  const members: Record<string, string> = {}
  const happened = (type: string, state_key: string, content: Record<string, unknown>, sender: string) => {
    if (type === 'm.room.member') members[state_key] = content.membership as string
    room.push({ type, state_key, content, sender, event_id: `$${crypto.randomUUID()}`, origin_server_ts: Date.now() })
  }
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
      const join = room.length ? { [ROOM]: { timeline: { events: room.splice(0), limited: false, prev_batch: 'p' } } } : {}
      return json({ next_batch: `s${syncs}`, rooms: { join }, account_data: { events }, to_device: { events: [] }, device_lists, device_one_time_keys_count: { signed_curve25519: 50 } })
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
    if (p === '/createRoom') {
      happened('m.room.create', '', {}, USER)
      happened('m.room.member', USER, { membership: 'join' }, USER)
      for (const e of body.initial_state) happened(e.type, e.state_key, e.content, USER)
      for (const u of body.invite) happened('m.room.member', u, { membership: 'invite' }, USER)
      return json({ room_id: ROOM })
    }
    if (p.endsWith('/joined_members')) return json({ joined: Object.fromEntries(Object.keys(members).flatMap((u) => (members[u] === 'join' ? [[u, {}]] : []))) })
    if (p.includes('/state/m.room.member/')) return json({ membership: members[decodeURIComponent(p.split('/').at(-1)!)] })
    if (p.endsWith('/messages')) return json({ start: 'm', end: 'm', chunk: [] })
    if (p.startsWith('/keys/changes') || p.startsWith('/sendToDevice') || p.startsWith('/keys/claim')) return json({})
    return json({})
  }
  return { handler, devices, xsign, auths, accountData, policy, happened, token: () => token }
}

/** Signs in and sets up encryption; `answers` are given in order, each to the step of that title. */
async function signIn(hs: ReturnType<typeof fakeHomeserver>, answers: [title: string, values: Record<string, string> | (() => void)][], password: string | null = PASSWORD) {
  const login = await logIn(SERVER, { userId: USER, password: PASSWORD }, hs.handler as typeof fetch)
  const errors: (string | null)[] = []
  const flow: InstanceType<typeof Flow> = new Flow(
    0,
    () => {
      const step = flow.step!
      if (step.kind === 'working') return
      errors.push(step.error)
      const [title, does] = answers.shift() ?? ['nothing']
      assert.equal(step.title, title)
      // once whoever asks is listening
      setTimeout(() => (typeof does === 'function' ? does() : flow.answer(step.n, does!)))
    },
    '',
    50,
  )
  const account = await keepSession(login, password, flow, { fetch: hs.handler as typeof fetch })
  assert.deepEqual(answers, [], 'everything was asked')
  return { ...account, errors }
}

async function online<T>(hs: ReturnType<typeof fakeHomeserver>, run: () => Promise<T>) {
  const original = globalThis.fetch
  globalThis.fetch = hs.handler as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

const trusted = async (hs: ReturnType<typeof fakeHomeserver>, dataDir: string) => {
  const session = await openMatrixSession({ dataDir, server: SERVER.base, token: hs.token() })
  try {
    return await deviceVerified(session)
  } finally {
    await session.close()
  }
}

test('a new account ends with an encrypted, cross-signed device, with the password or asking for it', { timeout: 60_000 }, async () => {
  for (const password of [PASSWORD, null]) {
    const hs = fakeHomeserver()
    await online(hs, async () => {
      const asked: Parameters<typeof signIn>[1] = password
        ? []
        : [
            ['Its password', { password: 'wrong' }],
            ['Its password', { password: PASSWORD }],
          ]
      const { dataDir, userId } = await signIn(hs, asked, password)
      assert.equal(userId, USER)
      // the account's keys went up after a password check, and they signed this device
      assert.deepEqual(hs.auths[0], null, 'first tried without asking again')
      assert.equal((hs.auths.at(-1) as any).password, PASSWORD)
      const ssk = Object.keys(hs.xsign.self_signing.keys)[0]
      assert.ok(hs.devices.DEV1.signatures[USER][ssk], 'the device is signed by the self-signing key')
      // the crypto store is on disk: a channel can open the same device again, verified
      assert.ok((await readdir(join(dataDir, 'crypto'))).some((f) => f.endsWith('.crypto')))
      assert.equal(await trusted(hs, dataDir), true)
    })
  }
})

test('an account with encryption from another app: its recovery key, or new keys', { timeout: 120_000 }, async () => {
  const hs = fakeHomeserver()
  await online(hs, async () => {
    const master = () => JSON.stringify(hs.xsign.master.keys)
    // the other app: it makes the account's keys, and a recovery key to keep them under
    const other = await signIn(hs, [])
    const first = master()
    const session = await openMatrixSession({ dataDir: other.dataDir, server: other.homeserver, token: 'tok-1' })
    const key = crypto.getRandomValues(new Uint8Array(32))
    session.secretKeys.getSecretStorageKey = async ({ keys }) => [Object.keys(keys)[0], key]
    await session.client.getCrypto()!.bootstrapSecretStorage({ createSecretStorageKey: async () => ({ privateKey: key, keyInfo: {} }) as any })
    await session.close()
    assert.ok(hs.accountData['m.cross_signing.master'].encrypted)

    // the recovery key: the same keys sign the new device
    const USED = 'This account was used before'
    const joined = await signIn(hs, [
      [USED, { key: 'nonsense' }],
      [USED, { key: encodeRecoveryKey(crypto.getRandomValues(new Uint8Array(32)))! }],
      [USED, { key: encodeRecoveryKey(key)! }],
    ])
    assert.deepEqual(joined.errors, [null, 'That isn’t its recovery key.', 'That isn’t its recovery key.'])
    assert.equal(master(), first)
    assert.equal(await trusted(hs, joined.dataDir), true)

    // new keys wait for the OK on the server's page, and leave everything as it was until then
    hs.policy.approval = true
    const before = JSON.stringify(hs.accountData)
    const fresh = await signIn(
      hs,
      [
        [USED, { choice: 'none' }],
        ['It needs new keys', { choice: 'new' }],
        [
          'Allow it on example.org',
          () => {
            assert.equal(master(), first)
            assert.equal(JSON.stringify(hs.accountData), before)
            hs.policy.approved = true
          },
        ],
      ],
      null,
    )
    assert.notEqual(master(), first)
    assert.deepEqual(hs.accountData['m.secret_storage.default_key'], {}, 'the old recovery key is forgotten')
    assert.deepEqual(hs.accountData['m.cross_signing.master'], {})
    assert.equal(await trusted(hs, fresh.dataDir), true)

    // keys, but nothing to recover them from
    await signIn(hs, [['It needs new keys', { choice: 'new' }]])
  })
})

test('its chat: waiting until the owner accepts, and it shows when they leave', { timeout: 60_000 }, async () => {
  const { openDb } = await import('../../db')
  const { MatrixChannel } = await import('./channel')
  const hs = fakeHomeserver()
  const SAM = '@sam:beeper.com'
  await online(hs, async () => {
    const { dataDir, homeserver } = await signIn(hs, [])
    const agent = { id: 'a1', name: 'Ada', avatar: null, mainThreadId: 'm1' }
    const s = { agents: { get: () => agent, helloOnMatrix: async () => {} }, conversation: { isRunning: () => false }, approvals: { pending: () => [] } } as any
    const row = { id: 'matrix-1', agentId: 'a1', enabled: true, config: { homeserver, botUserId: USER, ownerUserId: SAM, roomId: '', dataDir } }
    const channel = new MatrixChannel(row, agent, { s, db: openDb(), saveFile: () => ({ id: '', path: '' }), publicUrl: () => '' })
    const becomes = async (state: string) => {
      const end = Date.now() + 10_000
      while (channel.status().state !== state) {
        assert.ok(Date.now() < end, `${state}, not ${JSON.stringify(channel.status())}`)
        await new Promise((r) => setTimeout(r, 20))
      }
    }
    channel.start()
    try {
      await becomes('waiting')
      assert.equal(channel.status().detail, 'Accept the invite in Beeper.')
      hs.happened('m.room.member', SAM, { membership: 'join' }, SAM)
      await becomes('connected')
      hs.happened('m.room.member', SAM, { membership: 'leave' }, SAM)
      await becomes('left')
    } finally {
      await channel.stop()
    }
  })
})
