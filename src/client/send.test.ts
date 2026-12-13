import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { api, ApiError, isUnreachable, request } from './api'
import { connection, setConnection } from './connection'
import { setHost } from './host'

let sent: { url: string; init: RequestInit }[]
let answer: () => Response
let removed: number
const realFetch = globalThis.fetch

beforeEach(() => {
  sent = []
  removed = 0
  setHost({
    address: 'https://igor.example.com',
    headers: () => ({ cookie: 'CF_Authorization=t', 'x-igor-phone': '7' }),
    awake: () => true,
    onAwake: () => () => {},
    error() {},
    undo() {},
    removed: () => void removed++,
    cache: null,
    store: { get: () => null, set() {} },
  })
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    return answer()
  }) as typeof fetch
})
afterEach(() => {
  setConnection('open')
  globalThis.fetch = realFetch
})

const fails = async () => {
  const e = await request('/api/agents').then(
    () => assert.fail('it was taken for an answer'),
    (e) => e as ApiError,
  )
  assert.ok(isUnreachable(e))
  return [e.message, connection()]
}

test('what lets this phone in goes along, and never where a redirect leads', async () => {
  answer = () => Response.json([])
  await api.agents()
  const { url, init } = sent[0]
  assert.equal(url, 'https://igor.example.com/api/agents')
  assert.deepEqual([init.redirect, init.credentials], ['error', 'omit'])
  assert.deepEqual(init.headers, { 'x-requested-with': 'XMLHttpRequest', cookie: 'CF_Authorization=t', 'x-igor-phone': '7' })
})

test('what a 401 means', async () => {
  answer = () => Response.json({ error: 'Sign in through Cloudflare Access.', code: 'sign-in' }, { status: 401 })
  assert.deepEqual(await fails(), ['Can’t reach igor', 'here'])
  answer = () => Response.json({ error: 'This phone was removed from igor.', code: 'removed' }, { status: 401 })
  assert.deepEqual(await fails(), ['Can’t reach igor', 'here'])
  assert.equal(removed, 1)
  // Access with Managed OAuth says it in JSON, too
  answer = () => Response.json({ error: 'invalid_token' }, { status: 401 })
  assert.deepEqual(await fails(), ['You’re signed out.', 'signed-out'])
})

test('a page is no answer of igor’s', async () => {
  answer = () => new Response('<h1>Sign in</h1>', { headers: { 'content-type': 'text/html' } })
  assert.deepEqual(await fails(), ['Can’t reach igor', 'here'])
})
