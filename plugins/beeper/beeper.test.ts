// Connecting Beeper with its person's OK, against a stand-in for the Beeper app and for the browser.
import { makeServices } from '@server/threads/testkit'
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ConnectorInfo } from '@shared/types'
import { apps, browser } from '@server/open-browser'
import type { ConnectorsService } from '@server/services'
import { approve } from '@server/connectors/approve'
import { beeper, linkedFrom, ports } from '.'
import { readLinked, readValues } from '@server/connectors/common'
import { createConnectors } from '@server/connectors/connectors'

const real = { browse: browser.open, ...apps, first: ports.first, last: ports.last }
const DAY = 24 * 3600
const ACCOUNTS = [
  { accountID: 'matrix', network: 'Beeper', user: { id: '@sam:beeper.com', username: 'sam', email: 'sam@example.com' }, status: 'connected' },
  { accountID: 'wa', network: 'WhatsApp', user: { id: '1' }, status: 'connected' },
  { accountID: 'sg', network: 'Signal', user: { id: '2' }, status: 'backfilling' },
]

let k: ReturnType<typeof makeServices>
let connectors: ConnectorsService
let server: http.Server
let base = ''
let state: 'closed' | 'off' | 'signedOut' | 'in' = 'in'
let installed = true
/** the tokens Beeper takes */
let good: string[] = []
let given = 0
let revoked: string[] = []
/** what the person allowed */
let access: { scope: string; exp?: number } = { scope: 'read write' }
let redirects: string[] = []
let challenge = ''
/** what Beeper waits for before it says whether a token is good, and how often it was asked */
let hold: Promise<void> | null = null
let asked = 0
const opened: string[] = []
/** chats marked read or unread, with what was sent */
const marked: string[] = []

before(async () => {
  k = makeServices()
  connectors = createConnectors(k.s)
  server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const send = (v: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v))
    if (state === 'closed') return void req.socket.destroy()
    if (state === 'off') return send({ message: 'Beeper Client API is disabled', code: 'disabled' }, 404)
    const right = good.some((t) => req.headers.authorization === `Bearer ${t}`)
    if (req.method === 'POST' && /^\/v1\/chats\/[^/]+\/(un)?read$/.test(req.url!)) return right ? send({ id: marked.push(`${decodeURIComponent(req.url!)} ${body}`) }) : send({}, 401)
    switch (req.url) {
      case '/v1/info':
        return send({ app: { bundle_id: 'com.automattic.beeper.desktop' } })
      case '/v1/app/setup':
        return state === 'signedOut' ? send({ state: 'needs-login' }) : send({ code: 'unauthorized' }, 401)
      case '/.well-known/oauth-authorization-server':
        return send({ authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register` })
      case '/oauth/register':
        redirects = JSON.parse(body).redirect_uris
        return send({ client_id: 'client-1' }, 201)
      case '/oauth/token': {
        const q = new URLSearchParams(body)
        if (q.get('code') !== 'code-1' || createHash('sha256').update(q.get('code_verifier')!).digest('base64url') !== challenge) return send({ error: 'invalid_grant' }, 400)
        good.push(`token-${++given}`)
        return send({ access_token: good.at(-1), token_type: 'Bearer' })
      }
      case '/oauth/revoke': {
        const token = new URLSearchParams(body).get('token')!
        revoked.push(token)
        good = good.filter((t) => t !== token)
        return send({})
      }
      case '/oauth/userinfo':
        asked++
        await hold
        return right ? send(access) : send({}, 401)
      case '/v1/accounts':
        return right ? send(ACCOUNTS) : send({}, 401)
    }
    send({}, 404)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  base = `http://127.0.0.1:${port}`
  // not on its usual one
  ports.first = port - 1
  ports.last = port
  apps.installed = async () => installed
  apps.open = async () => !!opened.push('Beeper')
})

after(async () => {
  await connectors.stop()
  await k.dispose()
  browser.open = real.browse
  Object.assign(apps, { open: real.open, installed: real.installed })
  Object.assign(ports, { first: real.first, last: real.last })
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

/** what the person does with the question: nothing unless a test says otherwise */
const answer = (how?: (back: URL, state: string) => Promise<unknown>) => {
  browser.open = async (url) => {
    opened.push(url)
    const q = new URL(url).searchParams
    challenge = q.get('code_challenge')!
    if (how) setTimeout(() => void how(new URL(q.get('redirect_uri')!), q.get('state')!), 10)
    return true
  }
}
const back = (url: URL, params: Record<string, string>) => {
  for (const [key, v] of Object.entries(params)) url.searchParams.set(key, v)
  return fetch(url)
}
const yes = () => answer((url, state) => back(url, { code: 'code-1', state }))
const until = async (ok: (d: ConnectorInfo) => boolean) => {
  for (let i = 0; i < 400; i++) {
    const d = (await connectors.get('beeper'))!
    if (ok(d)) return d
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`it never got there: ${JSON.stringify(await connectors.get('beeper'))}`)
}
const step = (title: string) => until((d) => d.link!.step?.title === title).then((d) => d.link!.step!)
const connected = async () => {
  yes()
  await connectors.connect('beeper', 'http://localhost:7420')
  // its tools can't be listed here, which is another matter
  return until((d) => d.state !== 'disabled' && !d.link!.step)
}

beforeEach(async () => {
  state = 'in'
  await connectors.disconnect('beeper')
  installed = true
  good = []
  revoked = []
  access = { scope: 'read write' }
  opened.length = 0
  answer()
})

test('each thing in the way is a step of its own, then a yes connects it', async () => {
  state = 'closed'
  installed = false
  yes()
  await connectors.connect('beeper', 'http://localhost:7420')
  assert.equal((await step('Get Beeper')).action?.url, 'https://www.beeper.com/download')
  installed = true
  await connectors.actConnect('beeper', (await step('Open Beeper')).n)
  assert.deepEqual(opened, ['Beeper'])
  state = 'signedOut'
  await step('Sign in to Beeper')
  state = 'off'
  await step('Let apps into Beeper')
  state = 'in'
  await until((d) => d.state !== 'disabled' && !d.link!.step)
  assert.deepEqual(readLinked('beeper'), { account: 'sam@example.com', extra: 'WhatsApp and Signal', ends: [], matrixId: '@sam:beeper.com' })
  assert.deepEqual(readValues('beeper'), { token: good[0] })
  assert.equal(new URL(opened[1]).searchParams.get('redirect_uri'), redirects[0])
  await assert.rejects(fetch(redirects[0]), 'nobody listens for an answer any more')
})

test('a no, no answer, and an answer that isn’t to igor’s question', async () => {
  let strange = 0
  const why: string[] = []
  for (const error of ['access_denied', 'server_error']) {
    answer(async (url, state) => {
      strange = (await back(new URL(url), { code: 'code-1', state: 'other' })).status
      await back(url, { error, state })
    })
    await connectors.connect('beeper', 'http://localhost:7420')
    why.push((await until((x) => x.link!.step?.kind === 'failed')).link!.step!.title)
  }
  assert.equal(strange, 404)
  assert.deepEqual(why, ['You said no in Beeper.', 'Beeper stopped waiting for your yes.'])
  assert.equal(readValues('beeper'), null)
  answer()
  const o = { app: 'Beeper', base: new URL(base), scope: 'read', signal: new AbortController().signal, timeoutMs: 10, asked() {} }
  await assert.rejects(approve(o), /stopped waiting/)
})

test('waiting can be cancelled, and pressing twice asks once', async () => {
  await connectors.connect('beeper', 'http://localhost:7420')
  await connectors.connect('beeper', 'http://localhost:7420')
  assert.match((await step('Say yes in Beeper')).detail!, /Never/)
  assert.equal(opened.filter((x) => x !== 'Beeper').length, 1)
  assert.equal((await connectors.cancelConnect('beeper')).link!.step, null)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal((await connectors.get('beeper'))!.link!.step, null, 'not an error')
  await assert.rejects(fetch(redirects[0]))
})

test('connecting again gives the old access back, and so does disconnecting', async () => {
  await connected()
  const [old] = good
  await connected()
  assert.deepEqual(revoked, [old])
  const [now] = good
  assert.deepEqual(readValues('beeper'), { token: now })
  assert.equal((await connectors.disconnect('beeper')).state, 'disabled')
  assert.deepEqual(revoked, [old, now])
  assert.equal(readValues('beeper'), null)
})

test('what a working one says about itself, and what one that doesn’t work needs', async () => {
  await connected()
  const look = () => beeper.health()
  assert.equal((await look()).fix, undefined)
  access = { scope: 'read', exp: Math.floor(Date.now() / 1000) + 3 * DAY }
  const soon = await look()
  assert.deepEqual([soon.state, soon.linked!.extra, soon.linked!.ends], ['ready', 'WhatsApp and Signal · can’t send', [{ on: new Date(access.exp! * 1000).toISOString() }]])
  for (const [s, fix] of [
    ['closed', 'open'],
    ['off', 'open'],
  ] as const) {
    state = s
    assert.deepEqual([(await look()).state, (await look()).fix?.kind], ['error', fix])
  }
  state = 'in'
  good = []
  const over = await look()
  assert.deepEqual([over.state, over.fix], ['needs_setup', { kind: 'connect', label: 'Connect again' }])
  state = 'signedOut'
  assert.match((await look()).detail!, /signed out/)
})

test('whose Beeper it is, as far as it says', () => {
  const on = (network: string, status = 'connected') => ({ accountID: network, network, status })
  assert.deepEqual(linkedFrom([], {}), { account: null, extra: null, ends: [], matrixId: null })
  assert.deepEqual(
    linkedFrom([{ accountID: 'matrix', user: { id: '@sam:beeper.com' } }, on('WhatsApp'), on('WhatsApp'), on('Signal', 'reconnect_required'), on('Slack', 'disabled')], { scope: 'read write' }),
    {
      account: '@sam:beeper.com',
      extra: 'WhatsApp · Signal disconnected',
      ends: [],
      matrixId: '@sam:beeper.com',
    },
  )
  assert.equal(
    linkedFrom(
      ['A', 'B', 'C', 'D', 'E'].map((n) => on(n)),
      {},
    ).extra,
    'A, B, C and 2 more',
  )
})

test('a check that was still running when it was disconnected doesn’t bring the old state back', async () => {
  await connected()
  let release!: () => void
  hold = new Promise((r) => (release = r))
  asked = 0
  const looking = connectors.check('beeper')
  while (!asked) await new Promise((r) => setTimeout(r, 5))
  await connectors.disconnect('beeper')
  release()
  hold = null
  assert.equal((await looking).state, 'disabled')
  assert.equal(readLinked('beeper'), null)
})

test('a chat can be marked read, up to a message, or unread', async () => {
  await connected()
  const tool = (await connectors.tools(['beeper'])).find((t) => t.name === 'beeper_mark_read')!
  assert.equal(tool.effect, 'write')
  assert.equal(await tool.describe!({ chatID: '!a:beeper.com', read: false }), 'Mark a chat unread')
  const run = (args: object) => tool.run(args, { signal: new AbortController().signal } as never)
  await run({ chatID: '!a:beeper.com' })
  await run({ chatID: '!a:beeper.com', messageID: '42' })
  assert.deepEqual((await run({ chatID: '!a:beeper.com', read: false })).content, [{ type: 'text', text: 'Marked unread.' }])
  assert.deepEqual(marked, ['/v1/chats/!a:beeper.com/read {}', '/v1/chats/!a:beeper.com/read {"messageID":"42"}', '/v1/chats/!a:beeper.com/unread {}'])
  good = []
  const no = await run({ chatID: '!a:beeper.com' })
  assert.ok(no.isError)
  assert.match(JSON.stringify(no.content), /doesn’t let igor in/)
})
