// Connecting Beeper with its person's OK, against a stand-in for Beeper Desktop and for the browser.
import { makeServices } from '../threads/testkit'
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ConnectorDetail } from '@shared/types'
import { browser } from '../open-browser'
import type { ConnectorsService } from '../services'
import { approve } from './approve'
import { readValues, writeValues } from './common'
import { createConnectors } from './connectors'

let k: ReturnType<typeof makeServices>
let connectors: ConnectorsService
let beeper: http.Server
let base = ''
/** the token Beeper takes */
let good = ''
let redirects: string[] = []
let challenge = ''
/** what Beeper waits for before it says whether a token is good, and how often it was asked */
let hold: Promise<void> | null = null
let asked = 0
const opened: string[] = []
const realOpen = browser.open

before(async () => {
  k = makeServices()
  connectors = createConnectors(k.s)
  beeper = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const send = (v: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v))
    if (req.url === '/.well-known/oauth-authorization-server')
      return send({ authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register` })
    if (req.url === '/oauth/register') {
      redirects = JSON.parse(body).redirect_uris
      return send({ client_id: 'client-1' }, 201)
    }
    if (req.url === '/oauth/token') {
      const q = new URLSearchParams(body)
      const right = q.get('code') === 'code-1' && createHash('sha256').update(q.get('code_verifier')!).digest('base64url') === challenge
      if (right) good = 'token-1'
      return right ? send({ access_token: good, token_type: 'Bearer', scope: 'read write' }) : send({ error: 'invalid_grant' }, 400)
    }
    if (req.url === '/v1/info') return send({ server: { mcp_enabled: true } })
    if (req.url === '/oauth/userinfo') {
      const right = good && req.headers.authorization === `Bearer ${good}`
      asked++
      await hold
      return right ? send({}) : send({}, 401)
    }
    send({}, 404)
  })
  await new Promise<void>((r) => beeper.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(beeper.address() as AddressInfo).port}`
})

after(async () => {
  browser.open = realOpen
  await connectors.stop()
  await k.dispose()
  beeper.closeAllConnections()
  await new Promise((r) => beeper.close(r))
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
const until = async (ok: (d: ConnectorDetail) => boolean) => {
  for (let i = 0; i < 200; i++) {
    const d = (await connectors.detail('beeper'))!
    if (ok(d)) return d
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('it never got there')
}

beforeEach(async () => {
  good = ''
  opened.length = 0
  answer()
  await connectors.cancelConnect('beeper')
  await connectors.saveSettings('beeper', { baseUrl: base, accessToken: '' })
})

test('an OK in the app connects it', async () => {
  answer((url, state) => back(url, { code: 'code-1', state }))
  const before = (await connectors.detail('beeper'))!
  assert.equal(before.state, 'needs_setup')
  assert.deepEqual(before.connect, { state: 'needed', error: null })
  assert.equal((await connectors.connect('beeper')).connect?.state, 'waiting')
  const d = await until((x) => x.connect === null)
  assert.equal(d.settings.find((f) => f.key === 'accessToken')?.isSet, true)
  assert.equal(readValues('beeper')?.accessToken, 'token-1')
  assert.equal(readValues('beeper')?.baseUrl, base, 'the other settings stay')
  assert.equal(new URL(opened[0]).searchParams.get('redirect_uri'), redirects[0])
  await assert.rejects(fetch(redirects[0]), 'nobody listens for an answer any more')
})

test('an answer that isn’t to igor’s question is ignored, and a no is said', async () => {
  let strange = 0
  answer(async (url, state) => {
    strange = (await back(new URL(url), { code: 'code-1', state: 'other' })).status
    await back(url, { error: 'access_denied', state })
  })
  await connectors.connect('beeper')
  const d = await until((x) => x.connect?.state === 'needed')
  assert.equal(strange, 404)
  assert.match(d.connect!.error!, /isn't allowed in/)
  assert.equal(readValues('beeper')?.accessToken, undefined)
})

test('waiting can be cancelled, and pressing twice asks once', async () => {
  await connectors.connect('beeper')
  await connectors.connect('beeper')
  await until(() => opened.length > 0)
  assert.equal(opened.length, 1)
  assert.deepEqual((await connectors.cancelConnect('beeper')).connect, { state: 'needed', error: null })
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual((await connectors.detail('beeper'))!.connect, { state: 'needed', error: null }, 'not an error')
  await assert.rejects(fetch(redirects[0]))
})

test('access taken back in the app offers Connect again', async () => {
  writeValues('beeper', { baseUrl: base, accessToken: 'old' })
  await connectors.check('beeper')
  const d = (await connectors.detail('beeper'))!
  assert.equal(d.state, 'needs_setup')
  assert.equal(d.connect?.state, 'needed')
})

test('a check that was still running when the settings changed doesn’t bring the old state back', async () => {
  const looks = [() => connectors.check('beeper'), () => connectors.setEnabled('beeper', true)]
  for (const look of looks) {
    good = 'token-1'
    await connectors.saveSettings('beeper', { accessToken: 'token-1' })
    if (look !== looks[0]) await connectors.setEnabled('beeper', false) // forgets what it knew
    let release!: () => void
    hold = new Promise((r) => (release = r))
    asked = 0
    const looking = look()
    while (!asked) await new Promise((r) => setTimeout(r, 5))
    await connectors.saveSettings('beeper', { accessToken: '' })
    release()
    hold = null
    assert.equal((await looking).state, 'needs_setup')
    assert.deepEqual((await connectors.detail('beeper'))!.connect, { state: 'needed', error: null })
  }
})

test('an app that isn’t running says so', async () => {
  await connectors.saveSettings('beeper', { baseUrl: 'http://127.0.0.1:9' })
  await connectors.connect('beeper')
  assert.match((await until((x) => !!x.connect?.error)).connect!.error!, /isn't running/)
  await assert.rejects(approve({ app: 'Beeper', base: new URL(base), scope: 'read', signal: AbortSignal.abort() }), /Stopped/)
})

test('others aren’t connected this way', async () => {
  await assert.rejects(connectors.connect('mail'), /isn't connected this way/)
})
