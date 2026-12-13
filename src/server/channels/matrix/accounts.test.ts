// Adding Matrix accounts step by step, and what becomes of them, against fake homeservers (no network).
import { makeServices, testHome, waitFor } from '../../threads/testkit'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { FlowStep } from '@shared/types'
import { settings, updateSettings } from '../../config'
import { writeLinked } from '../../connectors/common'
import { getDb } from '../../db'
import { createMatrix } from './matrix'
import type { MatrixSession } from './client'
import { BACK_PATH } from './setup'
import { getChannel, listChannels } from './store'

const PASSWORD = 'correct horse battery staple'
const ORIGIN = 'http://localhost:7420'

/** Two servers: matrix.org (its own page, or a password) and example.org, which answers at another address. */
function homeservers(opts: { ways?: string[] } = {}) {
  const at: Record<string, string> = { 'matrix.org': 'matrix-client.matrix.org', 'example.org': 'matrix.example.org' }
  const people = new Set(['@sam:example.org', '@helper:example.org'])
  const calls: { method: string; url: URL; host: string; path: string; body: any; auth: string | null }[] = []
  /** who the sign-in page says it is: login token → user */
  const signedIn = new Map<string, string>()
  const tokens = new Set<string>()
  const down = new Set<string>()
  const chats: string[] = []
  let devices = 0
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const body = init?.body ? JSON.parse(String(init.body)) : null
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization?.replace('Bearer ', '') ?? null
    const p = url.pathname.replace('/_matrix/client/v3', '')
    calls.push({ method: init?.method ?? 'GET', url, host: url.host, path: p, body, auth })
    if (down.has(url.host)) throw new TypeError('fetch failed')
    if (p === '/.well-known/matrix/client') return at[url.host] ? Response.json({ 'm.homeserver': { base_url: `https://${at[url.host]}/` } }) : new Response('no', { status: 404 })
    const domain = Object.keys(at).find((d) => at[d] === url.host)
    if (!domain) return new Response('a website', { status: 404 })
    if (p.startsWith('/profile/') && !init?.method) return people.has(decodeURIComponent(p.slice(9))) ? Response.json({}) : Response.json({ errcode: 'M_NOT_FOUND' }, { status: 404 })
    if (p === '/login' && !body) return Response.json({ flows: (opts.ways ?? ['m.login.password', 'm.login.sso', 'm.login.token']).map((type) => ({ type })) })
    if (p === '/login') {
      const user = body.type === 'm.login.token' ? signedIn.get(body.token) : body.password === PASSWORD ? body.identifier.user : undefined
      signedIn.delete(body.token)
      if (!user) return Response.json({ errcode: 'M_FORBIDDEN' }, { status: 403 })
      const token = `token-${++devices}`
      tokens.add(token)
      return Response.json({ user_id: user, device_id: `DEV${devices}`, access_token: token })
    }
    if (p === '/account/whoami') return tokens.has(auth!) ? Response.json({}) : Response.json({ errcode: 'M_UNKNOWN_TOKEN' }, { status: 401 })
    if (p === '/joined_rooms') return Response.json({ joined_rooms: chats })
    if (p === '/logout') tokens.delete(auth!)
    return Response.json({})
  }) as typeof fetch
  return { fetch: fetchImpl, calls, signedIn, tokens, down, chats, gone: () => calls.filter((c) => c.path === '/logout').map((c) => c.auth) }
}

function setup(hs = homeservers(), crossSign: (password: string | null) => void = () => {}) {
  const k = makeServices()
  const closed = { n: 0 }
  const matrix = createMatrix(k.s, {
    accountDeps: {
      fetch: hs.fetch,
      openSession: async (o) => {
        assert.equal(fs.readFileSync(path.join(o.dataDir, 'token'), 'utf8'), o.token, 'the token is on disk before the session opens')
        return { client: {}, userId: '', deviceId: '', flush: async () => {}, close: async () => void closed.n++ } as unknown as MatrixSession
      },
      crossSign: async (_s, password) => crossSign(password),
      verified: async () => true,
    },
  })
  k.s.matrix = matrix
  /** the step that asks or waits for something, once it's there */
  const step = async (title: string): Promise<FlowStep> => {
    const now = () => matrix.setup.current().step
    await waitFor(() => now()?.title === title && now()?.kind !== 'working', 3000, `"${title}" (now: ${JSON.stringify(now())})`)
    return now()!
  }
  const answer = async (title: string, values: Record<string, string>) => matrix.setup.answer((await step(title)).n, values)
  /** what its browser does with the page: signs in as `user` and comes back */
  const onPage = async (title: string, user: string) => {
    const url = new URL((await step(title)).action!.url!)
    const back = new URL(url.searchParams.get('redirectUrl')!)
    assert.ok(back.href.startsWith(`${ORIGIN}${BACK_PATH}/`))
    const key = back.pathname.split('/').at(-1)!
    hs.signedIn.set('once', user)
    assert.equal(matrix.setup.back('guessed', 'once'), false)
    assert.equal(matrix.setup.back(key, ''), false)
    assert.equal(matrix.setup.back(key, 'once'), true)
    assert.equal(matrix.setup.back(key, 'once'), false, 'it works once')
    return url
  }
  const ended = async () => {
    await waitFor(() => !matrix.setup.current().step)
    return matrix.setup.current().added!
  }
  const add = async (user: string) => {
    matrix.setup.start(ORIGIN)
    await answer('An account for your assistant', { choice: 'make' })
    await onPage('Make the account', user)
    return ended()
  }
  return {
    k,
    hs,
    matrix,
    closed,
    step,
    answer,
    onPage,
    ended,
    add,
    async done() {
      matrix.setup.cancel()
      for (const r of listChannels(getDb())) await matrix.removeAccount(r.id)
      updateSettings({ owner: { name: '', timezone: '', matrixUserId: '' } })
      await k.dispose()
    },
  }
}
const iAmSam = () => updateSettings({ owner: { name: 'Sam', timezone: 'UTC', matrixUserId: '@sam:example.org' } })
const folders = () => (fs.existsSync(path.join(testHome, 'channels')) ? fs.readdirSync(path.join(testHome, 'channels')) : [])

test('the first time: whose ID it is, then an account made on matrix.org', async () => {
  const t = setup()
  writeLinked('beeper', { account: null, matrixId: '@sma:example.org' })
  try {
    t.matrix.setup.start(ORIGIN)
    const ID = 'Your Matrix ID'
    const first = await t.step(ID)
    assert.deepEqual([first.fields[0].value, first.fields[0].help], ['@sma:example.org', 'From Beeper'])
    await t.answer(ID, { choice: 'none' })
    assert.equal((await t.step('Get a Matrix app')).action!.url, 'https://element.io/download')
    await t.answer('Get a Matrix app', { choice: 'done' })
    await t.answer(ID, { id: 'a@b@c' })
    assert.equal((await t.step(ID)).error, 'It looks like @name:server.com')
    // no server: matrix.org's, and it says so
    await t.answer(ID, { id: 'Sam' })
    const guessed = await t.step(ID)
    assert.deepEqual([guessed.fields[0].value, guessed.error], ['@sam:matrix.org', 'Nobody has this ID. Check the spelling.'])
    await t.answer(ID, { id: '@sma:example.org' })
    assert.equal((await t.step(ID)).error, 'Nobody has this ID. Check the spelling.')
    await t.answer(ID, { id: 'sam:example.org' })

    await t.answer('An account for your assistant', { choice: 'make' })
    assert.deepEqual([settings().owner!.name, settings().owner!.matrixUserId], ['', '@sam:example.org'], 'saved without a name')
    // signed in on that page as themselves
    const page = await t.onPage('Make the account', '@Sam:example.org')
    assert.equal(page.origin + page.pathname, 'https://matrix-client.matrix.org/_matrix/client/v3/login/sso/redirect')
    assert.equal(page.searchParams.get('action'), 'register')
    assert.equal((await t.step('That’s your own account')).detail, 'Choose another one on that page.')
    assert.deepEqual(t.hs.gone(), ['token-1'])
    await t.onPage('That’s your own account', '@helper:matrix.org')

    const added = await t.ended()
    const { id, ...rest } = added
    assert.match(id, /^matrix-[a-z0-9]{8}$/)
    assert.deepEqual(rest, { userId: '@helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: null, inUseBy: null, state: 'ready', detail: null })
    const { config } = getChannel(getDb(), id)!
    assert.equal(config.ownerUserId, '@sam:example.org')
    assert.equal(t.closed.n, 1, 'the channel opens a session of its own')
    assert.equal(fs.statSync(config.dataDir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(path.join(config.dataDir, 'token')).mode & 0o777, 0o600)
  } finally {
    await t.done()
  }
})

test('one they have: its own server is asked, on its page or with the password, and nobody else gets that', async () => {
  const passwords: (string | null)[] = []
  const t = setup(homeservers(), (p) => void passwords.push(p))
  iAmSam()
  try {
    t.matrix.setup.start(ORIGIN, { name: 'Wren' })
    await t.answer('An account for Wren', { choice: 'have' })
    const ID = 'Its Matrix ID'
    for (const [id, error] of [
      ['@sam:example.org', 'That’s your own account.'],
      ['@helper:nowhere.net', 'nowhere.net isn’t a Matrix server.'],
    ]) {
      await t.answer(ID, { id })
      assert.equal((await t.step(ID)).error, error)
    }
    t.hs.down.add('matrix.example.org')
    await t.answer(ID, { id: '@helper:example.org' })
    assert.equal((await t.step(ID)).error, 'example.org doesn’t answer. Try again in a moment.')
    t.hs.down.clear()

    await t.answer(ID, { id: '@helper:example.org' })
    const page = await t.onPage('Sign in on example.org', '@other:example.org')
    assert.equal(page.host, 'matrix.example.org')
    assert.equal(page.searchParams.get('action'), 'login')
    await t.answer('That was @other:example.org', { choice: 'password' })
    await t.answer('Its password', { password: 'wrong' })
    assert.equal((await t.step('Its password')).error, 'That password didn’t work.')
    await t.answer('Its password', { password: PASSWORD })
    const added = await t.ended()
    assert.equal(added.homeserver, 'https://matrix.example.org')
    assert.deepEqual(passwords, [PASSWORD], 'new keys may need it')
    assert.deepEqual([...new Set(t.hs.calls.filter((c) => c.body?.password).map((c) => c.host))], ['matrix.example.org'])
    const dir = getChannel(getDb(), added.id)!.config.dataDir
    for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes(PASSWORD))
  } finally {
    await t.done()
  }
})

test('a server with passwords only asks for it right away', async () => {
  const t = setup(homeservers({ ways: ['m.login.password'] }))
  iAmSam()
  try {
    t.matrix.setup.start(ORIGIN)
    await t.answer('An account for your assistant', { choice: 'make' })
    assert.equal((await t.step('An account for your assistant')).error, 'matrix.org doesn’t let igor sign in.')
    await t.answer('An account for your assistant', { choice: 'have' })
    await t.answer('Its Matrix ID', { id: '@helper:example.org' })
    assert.deepEqual((await t.step('Its password')).choices, [])
  } finally {
    await t.done()
  }
})

test('one that is there already: taken as it is, refused when an assistant has it, signed in again when it was signed out', async () => {
  const t = setup()
  iAmSam()
  try {
    const first = await t.add('@helper:matrix.org')
    assert.equal((await t.add('@helper:matrix.org')).id, first.id)
    assert.deepEqual([...t.hs.tokens], ['token-1'], 'the second sign-in is undone')

    const ada = await t.k.s.agents.create({ name: 'Ada', description: '', instructions: '', brain: 'claude', matrixBotId: first.id })
    t.matrix.setup.start(ORIGIN)
    await t.answer('An account for your assistant', { choice: 'make' })
    await t.onPage('Make the account', '@helper:matrix.org')
    await t.step('Ada already uses that one')
    t.matrix.setup.cancel()
    assert.deepEqual(t.matrix.setup.current(), { step: null, added: null })

    // signed out from the server's side: the same account and assistant, with a new session
    t.hs.tokens.clear()
    const old = getChannel(getDb(), first.id)!.config.dataDir
    assert.throws(() => t.matrix.setup.start(ORIGIN, { again: 'gone' }), /not found/)
    t.matrix.setup.start(ORIGIN, { again: first.id })
    await t.onPage('Sign in on matrix.org', '@helper:matrix.org')
    const back = await t.ended()
    assert.deepEqual([back.id, back.agentId], [first.id, ada.id])
    assert.equal(listChannels(getDb()).length, 1)
    assert.equal(fs.existsSync(old), false)
    assert.ok(fs.existsSync(getChannel(getDb(), first.id)!.config.dataDir))
    await t.k.s.agents.remove(ada.id)
  } finally {
    await t.done()
  }
})

test('one that is in chats is only taken when they say so: it leaves them', async () => {
  const t = setup()
  iAmSam()
  t.hs.chats.push('!family:matrix.org', '!work:matrix.org')
  const sign = async () => {
    await t.answer('An account for your assistant', { choice: 'make' })
    await t.onPage('Make the account', '@sam.private:matrix.org')
    assert.equal((await t.step('It’s in 2 chats already')).detail, '@sam.private:matrix.org will leave them all.')
  }
  try {
    t.matrix.setup.start(ORIGIN)
    await sign()
    await t.answer('It’s in 2 chats already', { choice: 'other' })
    await t.step('An account for your assistant')
    assert.deepEqual(t.hs.gone(), ['token-1'])
    await sign()
    t.matrix.setup.cancel()
    await waitFor(() => t.hs.gone().length === 2)
    assert.deepEqual(listChannels(getDb()), [])
    t.matrix.setup.start(ORIGIN)
    await sign()
    await t.answer('It’s in 2 chats already', { choice: 'go' })
    assert.equal((await t.ended()).userId, '@sam.private:matrix.org')
  } finally {
    await t.done()
  }
})

test('started again it goes on, unless it is about another account or assistant or the page would come back to the wrong address', async () => {
  const AWAY = 'https://igor.example.org'
  const t = setup()
  iAmSam()
  try {
    const { id } = await t.add('@helper:matrix.org')
    t.hs.tokens.clear()
    const back = async (title: string) => new URL(new URL((await t.step(title)).action!.url!).searchParams.get('redirectUrl')!)

    t.matrix.setup.start(ORIGIN)
    const { n } = await t.step('An account for your assistant')
    assert.equal(t.matrix.setup.start(AWAY).step!.n, n, 'the same question, on the phone')
    await t.answer('An account for your assistant', { choice: 'make' })
    const there = await back('Make the account')
    assert.equal(there.origin, AWAY)
    assert.equal(t.matrix.setup.start(AWAY).step!.title, 'Make the account')

    t.matrix.setup.start(ORIGIN)
    await t.answer('An account for your assistant', { choice: 'make' })
    assert.equal((await back('Make the account')).origin, ORIGIN)
    assert.equal(t.matrix.setup.back(there.pathname.split('/').at(-1)!, 'once'), false, 'the old page is over')

    t.matrix.setup.start(ORIGIN, { name: 'Wren' })
    await t.step('An account for Wren')
    t.matrix.setup.start(ORIGIN, { name: 'Otto' })
    await t.step('An account for Otto')

    t.matrix.setup.start(ORIGIN, { again: id })
    assert.equal((await t.step('Sign in on matrix.org')).detail, '@helper:matrix.org')
  } finally {
    await t.done()
  }
})

test('failed or cancelled, it is signed out again and nothing is left behind', async () => {
  const before = folders()
  let cancel: (() => void) | null = null
  const t = setup(homeservers(), () => {
    if (cancel) return cancel()
    throw new Error('M_UNKNOWN: secret details')
  })
  iAmSam()
  try {
    const go = async () => {
      t.matrix.setup.start(ORIGIN)
      await t.answer('An account for your assistant', { choice: 'make' })
      await t.onPage('Make the account', '@helper:matrix.org')
    }
    await go()
    await waitFor(() => t.matrix.setup.current().step?.kind === 'failed')
    assert.equal(t.matrix.setup.current().step!.title, 'Setting up encryption didn’t work. Try again.')
    assert.throws(
      () => t.matrix.setup.answer(1, {}),
      (e: any) => e.status === 409,
    )
    cancel = () => void t.matrix.setup.cancel()
    await go()
    await waitFor(() => t.hs.gone().length === 2)
    await waitFor(() => folders().length === before.length)
    assert.equal(t.hs.tokens.size, 0)
    assert.equal(t.closed.n, 2)
    assert.deepEqual(listChannels(getDb()), [])
    assert.deepEqual(t.matrix.setup.current(), { step: null, added: null })
  } finally {
    await t.done()
  }
})

test('an account: attached to an assistant, follows the owner ID, detached, removed', async () => {
  const { k, hs, matrix, add } = setup()
  const global = globalThis.fetch
  const requests: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input instanceof Request ? input.url : input))
    return Response.json({})
  }) as typeof fetch
  try {
    iAmSam()
    const added = await add('@helper:example.org')
    assert.deepEqual(matrix.accounts(), [added])

    const ada = await k.s.agents.create({ name: 'Ada', description: '', instructions: '', brain: 'claude' })
    await k.s.agents.update(ada.id, { matrixBotId: added.id }, { by: 'owner' })
    const acc = matrix.accounts()[0]
    assert.equal(acc.agentId, ada.id)
    assert.equal(acc.inUseBy, 'Ada')
    assert.match(Object.values(k.s.agents.takeNotes(ada.id)).join('\n'), /connected you to Matrix as @helper:example\.org/)

    // another assistant can't take it (a stale page, or a direct API call): refused, nothing changes
    const other = await k.s.agents.create({ name: 'Otto', description: '', instructions: '', brain: 'claude' })
    await assert.rejects(k.s.agents.update(other.id, { name: 'Otto B', matrixBotId: added.id }, { by: 'owner' }), (e: any) => e.status === 409 && /Ada already uses/.test(e.message))
    assert.equal(k.s.agents.get(other.id)!.name, 'Otto', 'refused before anything was saved')
    await assert.rejects(matrix.attach(added.id, other.id), /already uses that Matrix account/)
    assert.equal(matrix.accounts()[0].agentId, ada.id)
    await k.s.agents.remove(other.id)

    await k.s.agents.update(ada.id, { matrixBotId: null }, { by: 'owner' })
    assert.equal(matrix.accounts()[0].agentId, null)
    assert.match(Object.values(k.s.agents.takeNotes(ada.id)).join('\n'), /disconnected you from Matrix/)

    // the owner's Matrix ID reaches every account; one without an assistant doesn't start
    updateSettings({ owner: { name: 'Sam', timezone: 'UTC', matrixUserId: '@sam:beeper.com' } })
    await matrix.start()
    assert.equal(getChannel(getDb(), added.id)!.config.ownerUserId, '@sam:beeper.com')
    assert.equal(matrix.accounts()[0].state, 'ready')
    assert.equal(requests.filter((u) => u.includes('whoami')).length, 0)
    await matrix.stop()

    const dataDir = getChannel(getDb(), added.id)!.config.dataDir
    await matrix.removeAccount(added.id)
    assert.deepEqual(listChannels(getDb()), [])
    assert.equal(fs.existsSync(dataDir), false)
    assert.deepEqual(hs.gone(), ['token-1'])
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
