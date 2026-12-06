// Adding and removing Matrix accounts against a fake homeserver (no network).
import { makeServices, testHome, waitFor } from '../../threads/testkit'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { updateSettings } from '../../config'
import { getDb } from '../../db'
import { getChannel, listChannels } from './store'
import { MatrixAccountError, loginUser, normalizeHomeserver, signInAccount, type AddAccountDeps } from './accounts'
import { createMatrix } from './matrix'
import type { MatrixSession } from './client'

const PASSWORD = 'correct horse battery staple'

/** A fake homeserver: /login, /logout and the calls a retired bot makes. */
function homeserver(opts: { users?: Record<string, string>; status?: number; errcode?: string; down?: boolean } = {}) {
  const users = opts.users ?? { helper: '@helper:example.org' }
  const calls: { method: string; path: string; body: any; auth: string | null }[] = []
  let devices = 0
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, body, auth: (init?.headers as any)?.Authorization ?? null })
    if (opts.down) throw new TypeError('fetch failed')
    if (url.pathname === '/_matrix/client/v3/login') {
      if (opts.status) return Response.json({ errcode: opts.errcode ?? 'M_FORBIDDEN' }, { status: opts.status })
      const who = String(body.identifier.user).replace(/^@/, '').replace(/:.*$/, '')
      if (!users[who] || body.password !== PASSWORD) return Response.json({ errcode: 'M_FORBIDDEN' }, { status: 403 })
      return Response.json({
        user_id: users[who],
        device_id: `DEV${++devices}`,
        access_token: `token-${devices}`,
        well_known: { 'm.homeserver': { base_url: 'https://matrix-client.example.org/' } },
      })
    }
    if (url.pathname === '/_matrix/client/v3/joined_rooms') return Response.json({ joined_rooms: ['!dm:example.org'] })
    return Response.json({})
  }) as typeof fetch
  return { fetch: fetchImpl, calls }
}

function fakeSession(userId = '@helper:example.org') {
  const s = { closed: 0 }
  const session = { client: {} as any, userId, deviceId: 'DEV1', flush: async () => {}, close: async () => void s.closed++ } as MatrixSession
  return { session, s }
}

function deps(hs: ReturnType<typeof homeserver>, over: Partial<AddAccountDeps> = {}) {
  const fake = fakeSession()
  const crossSigned: string[] = []
  const d: AddAccountDeps = {
    fetch: hs.fetch,
    openSession: async (o) => {
      assert.equal(fs.readFileSync(path.join(o.dataDir, 'token'), 'utf8'), o.token, 'the token is on disk before the session opens')
      return fake.session
    },
    crossSign: async (_s, password) => void crossSigned.push(password),
    verified: async () => true,
    existing: () => [],
    ownerId: () => '@sam:example.org',
    ...over,
  }
  return { d, fake, crossSigned }
}

test('homeserver and username are normalized or refused in plain words', () => {
  assert.equal(normalizeHomeserver(undefined), 'https://matrix-client.matrix.org')
  assert.equal(normalizeHomeserver('  '), 'https://matrix-client.matrix.org')
  assert.equal(normalizeHomeserver('matrix.org'), 'https://matrix.org')
  assert.equal(normalizeHomeserver('https://hs.example.org:8448/'), 'https://hs.example.org:8448')
  for (const bad of ['http://matrix.org', 'https://x.org/path', 'https://u:p@x.org', 'not a url at all']) assert.throws(() => normalizeHomeserver(bad), MatrixAccountError, bad)
  assert.equal(loginUser(' helper '), 'helper')
  assert.equal(loginUser('@helper:example.org'), '@helper:example.org')
  for (const bad of ['', '@nope', 'a b', 'x@y']) assert.throws(() => loginUser(bad), MatrixAccountError, bad)
})

test('signing in stores the session, sets up cross-signing with the password, and never keeps the password', async () => {
  const hs = homeserver()
  const { d, fake, crossSigned } = deps(hs)
  const { id, config } = await signInAccount({ username: 'helper', password: PASSWORD, homeserver: 'example.org' }, d)
  assert.match(id, /^matrix-[a-z0-9]{8}$/)
  assert.deepEqual(config, {
    homeserver: 'https://matrix-client.example.org',
    botUserId: '@helper:example.org',
    ownerUserId: '@sam:example.org',
    roomId: '',
    dataDir: path.join(testHome, 'channels', id),
  })
  const login = hs.calls.find((c) => c.path.endsWith('/login'))!
  assert.deepEqual(login.body, {
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: 'helper' },
    password: PASSWORD,
    initial_device_display_name: 'igor',
  })
  assert.deepEqual(crossSigned, [PASSWORD])
  assert.equal(fake.s.closed, 1, 'the setup session is closed again (the channel opens its own)')
  assert.equal(fs.statSync(config.dataDir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(config.dataDir, 'token')).mode & 0o777, 0o600)
  for (const f of fs.readdirSync(config.dataDir, { recursive: true }) as string[]) {
    const p = path.join(config.dataDir, f)
    if (fs.statSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'utf8').includes(PASSWORD), `${f} has no password`)
  }
  assert.ok(!hs.calls.some((c) => c.path.endsWith('/logout')))
})

test('a failed encryption setup signs the new device out and leaves nothing behind', async () => {
  const hs = homeserver()
  const { d, fake } = deps(hs, {
    crossSign: async () => {
      throw Object.assign(new Error('M_FORBIDDEN: Invalid password'), { httpStatus: 401 })
    },
  })
  const before = fs.existsSync(path.join(testHome, 'channels')) ? fs.readdirSync(path.join(testHome, 'channels')) : []
  await assert.rejects(signInAccount({ username: 'helper', password: PASSWORD }, d), (e: any) => {
    assert.ok(e instanceof MatrixAccountError)
    assert.match(e.message, /didn't accept the password/)
    return true
  })
  assert.equal(fake.s.closed, 1)
  const logout = hs.calls.find((c) => c.path.endsWith('/logout'))!
  assert.equal(logout.auth, 'Bearer token-1')
  assert.deepEqual(fs.readdirSync(path.join(testHome, 'channels')), before)

  const unverified = deps(homeserver(), { verified: async () => false })
  await assert.rejects(signInAccount({ username: 'helper', password: PASSWORD }, unverified.d), /Couldn't set up encryption/)
})

test('login problems come back in plain words', async () => {
  const cases: [Parameters<typeof homeserver>[0], RegExp][] = [
    [{}, /username and password didn't work/],
    [{ status: 429, errcode: 'M_LIMIT_EXCEEDED' }, /Too many tries/],
    [{ status: 400, errcode: 'M_UNKNOWN' }, /doesn't allow signing in with a password/],
    [{ status: 404 }, /doesn't look like a Matrix server/],
    [{ status: 502 }, /couldn't sign in \(M_FORBIDDEN\)/],
    [{ down: true }, /Couldn't reach matrix-client\.matrix\.org/],
  ]
  for (const [o, re] of cases) {
    const hs = homeserver(o)
    await assert.rejects(signInAccount({ username: 'helper', password: o === cases[0][0] ? 'wrong' : PASSWORD }, deps(hs).d), re)
  }
  await assert.rejects(signInAccount({ username: 'helper', password: '' }, deps(homeserver()).d), /Enter the password/)
})

test("an account already added (409) or the owner's own is refused", async () => {
  const hs = homeserver({ users: { helper: '@helper:example.org', sam: '@sam:example.org' } })
  const existing = () => ['@helper:example.org']
  await assert.rejects(signInAccount({ username: '@helper:example.org', password: PASSWORD }, deps(hs, { existing }).d), (e: any) => e.status === 409)
  assert.equal(hs.calls.length, 0, 'a full Matrix ID is checked before signing in')
  await assert.rejects(signInAccount({ username: 'helper', password: PASSWORD }, deps(hs, { existing }).d), (e: any) => e.status === 409)
  assert.ok(
    hs.calls.some((c) => c.path.endsWith('/logout')),
    'the extra device is signed out again',
  )
  await assert.rejects(signInAccount({ username: '@sam:example.org', password: PASSWORD }, deps(hs).d), /your own Matrix account/)
  await assert.rejects(signInAccount({ username: 'sam', password: PASSWORD, homeserver: 'example.org' }, deps(hs).d), /your own Matrix account/)
})

test('the Matrix service: add, list, attach to a draft (not started), follow the owner ID, detach, remove', async () => {
  const k = makeServices()
  const hs = homeserver()
  const { d } = deps(hs)
  const global = globalThis.fetch
  const requests: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input instanceof Request ? input.url : input))
    return Response.json({})
  }) as typeof fetch
  const { existing: _e, ownerId: _o, ...accountDeps } = d
  const matrix = createMatrix(k.s, { accountDeps })
  k.s.matrix = matrix
  try {
    updateSettings({ owner: { name: 'Sam', timezone: 'UTC' } })
    const added = await matrix.addAccount({ username: 'helper', password: PASSWORD })
    assert.equal(added.userId, '@helper:example.org')
    assert.equal(added.agentId, null)
    assert.equal(added.state, 'off')
    assert.equal(added.detail, 'Add your Matrix ID in Settings first.')
    assert.deepEqual(matrix.accounts(), [added])
    await assert.rejects(matrix.addAccount({ username: '@helper:example.org', password: PASSWORD }), (e: any) => e.status === 409)

    const draft = await k.s.agents.createDraft({ setup: true, brain: 'claude' })
    await waitFor(() => !k.s.conversation.isRunning(draft.mainThreadId))
    await k.s.agents.update(draft.id, { matrixBotId: added.id }, { by: 'owner' })
    let acc = matrix.accounts()[0]
    assert.equal(acc.agentId, draft.id)
    assert.equal(acc.inUseBy, 'New assistant')
    assert.match(Object.values(k.s.agents.takeNotes(draft.id)).join('\n'), /connected you to Matrix as @helper:example\.org/)

    // another assistant can't take it (a stale page, or a direct API call): refused, nothing changes
    const other = await k.s.agents.create({ name: 'Otto', description: '', instructions: '', brain: 'claude' })
    await assert.rejects(k.s.agents.update(other.id, { name: 'Otto B', matrixBotId: added.id }, { by: 'owner' }), (e: any) => e.status === 409 && /New assistant already uses/.test(e.message))
    assert.equal(k.s.agents.get(other.id)!.name, 'Otto', 'refused before anything was saved')
    await assert.rejects(matrix.attach(added.id, other.id), /already uses that Matrix account/)
    assert.equal(matrix.accounts()[0].agentId, draft.id)
    await k.s.agents.remove(other.id)

    // the owner's Matrix ID reaches every account; a draft's account doesn't start
    updateSettings({ owner: { name: 'Sam', timezone: 'UTC', matrixUserId: '@sam:example.org' } })
    await matrix.start()
    assert.equal(getChannel(getDb(), added.id)!.config.ownerUserId, '@sam:example.org')
    acc = matrix.accounts()[0]
    assert.equal(acc.detail, 'Starts once setup is done.')
    assert.equal(requests.filter((u) => u.includes('whoami')).length, 0, 'not started for a draft')
    assert.equal(matrix.bots()[0].inUseBy, 'New assistant')

    await k.s.agents.update(draft.id, { matrixBotId: null }, { by: 'owner' })
    assert.equal(matrix.accounts()[0].agentId, null)
    assert.match(Object.values(k.s.agents.takeNotes(draft.id)).join('\n'), /disconnected you from Matrix/)
    await matrix.stop()

    const dataDir = getChannel(getDb(), added.id)!.config.dataDir
    await matrix.removeAccount(added.id)
    assert.deepEqual(listChannels(getDb()), [])
    assert.equal(fs.existsSync(dataDir), false)
    assert.ok(hs.calls.some((c) => c.path.endsWith('/logout') && c.auth === 'Bearer token-1'))
    assert.ok(
      hs.calls.some((c) => c.path.includes('/displayname')),
      'the profile is reset before signing out',
    )
    await assert.rejects(matrix.removeAccount(added.id), /not found/)
  } finally {
    globalThis.fetch = global
    updateSettings({ owner: { name: '', timezone: '', matrixUserId: '' } })
    await k.dispose()
  }
})
