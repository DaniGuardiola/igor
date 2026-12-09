// "Continue with ChatGPT" against a stand-in for OpenAI: registering and coming back, pasting the address from another
// device, a token that is renewed once however many ask, and what stays after a failed try or a sign-out.
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { paths } from '../config'
import { waitFor } from '../threads/testkit'
import { ChatgptAuth, SignedOut, Unreachable } from './chatgpt-auth'
import { fakeOpenai } from './fixtures/fake-openai'

const ai = await fakeOpenai()
const file = path.join(paths.secrets, 'chatgpt.json')
const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'))
const me = { sub: 'user-1', email: 'me@example.com' }
let switched = 0
let no: string | null = null
const open = () => new ChatgptAuth({ issuer: ai.url, onChange: () => {}, onAccount: () => switched++, refusal: async () => no })
let auth = open()

/** the whole way in a browser on this Mac: what its last page says */
async function signIn(a: ChatgptAuth, who = me, o: Parameters<typeof ai.approve>[2] = {}) {
  const res = await fetch(ai.approve((await a.start()).here, who, o))
  return { status: res.status, page: await res.text() }
}
const query = async (a: ChatgptAuth) => new URL((await a.start()).here).searchParams
const tokenCalls = () => ai.calledWith('/api/accounts/oauth/token').map((c) => new URLSearchParams(c.body))

beforeEach(async () => {
  await auth.stop()
  fs.rmSync(file, { force: true })
  Object.assign(ai, { calls: [], revoked: [], token: [], expiresIn: 3600, earliestRefreshAt: undefined })
  no = null
  auth = open()
})
after(async () => {
  await auth.stop()
  ai.close()
})

test('the first sign-in registers igor, checks who it is and saves it privately', async () => {
  const p = await auth.start()
  assert.equal(p.state, 'waiting')
  assert.deepEqual(await auth.start(), p, 'a second click goes on with the same one')
  const url = new URL(p.here)
  const q = url.searchParams
  assert.equal(url.pathname, '/api/accounts/authorize')
  assert.equal(q.get('client_id'), 'dynamic_agent_client')
  assert.equal(q.get('agent_name_hint'), 'igor')
  assert.match(q.get('ext_agent_host_id')!, /^urn:uuid:[0-9a-f-]{36}$/)
  assert.match(q.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  assert.equal(q.get('scope'), 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct')
  assert.equal(auth.account(), null)

  // an assistant in the computer reaches that port, too: only the right answer ends the wait
  const cb = q.get('redirect_uri')!
  for (const wrong of [`${cb}?code=x&state=nope`, `${cb}?state=${q.get('state')}`, cb.replace('/auth/callback', '/')]) assert.equal((await fetch(wrong)).status, 400)
  assert.equal(auth.current()!.state, 'waiting')

  const res = await fetch(ai.approve(p.here, me))
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-security-policy')!, /default-src 'none'/)
  assert.match(await res.text(), /ChatGPT is connected/)
  assert.equal(auth.current(), null)
  assert.equal(auth.account()!.label, 'me@example.com')
  assert.match(auth.account()!.clientId, /^oaiapp_/)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(await open().access(), ai.tokens.at(-1), 'and an igor that starts again has it')
})

test('from another device: the address its browser ended on is pasted; half of it doesn’t end anything', async () => {
  const back = ai.approve((await auth.start()).elsewhere, me)
  await assert.rejects(auth.submit(back.split('&state')[0]), /not the whole address/)
  await assert.rejects(auth.submit('hello'), /not the whole address/)
  await assert.rejects(auth.submit(back.replace(/state=[^&]+/, 'state=other')), /another try/)
  assert.equal(auth.current()!.state, 'waiting')
  // browsers leave http:// out, and lines break
  await auth.submit(` ${back.replace('http://', '').replace('&state', '\n&state')} `)
  assert.equal(auth.account()!.label, 'me@example.com')
  await assert.rejects(auth.submit(back), /is over/)
})

test('saying no, or leaving the plan out, connects nothing and says why', async () => {
  const q = await query(auth)
  await fetch(`${q.get('redirect_uri')}?error=access_denied&state=${q.get('state')}`)
  assert.deepEqual([auth.current()!.state, auth.current()!.error], ['failed', 'ChatGPT wasn’t connected.'])

  const r = await signIn(auth, me, { scope: 'openid profile email offline_access' })
  assert.equal(r.status, 400)
  assert.match(auth.current()!.error!, /your OK to use your ChatGPT plan/)
  assert.equal(auth.account(), null)
  const again = await query(auth)
  assert.match(again.get('client_id')!, /^oaiapp_/, 'igor is registered by now')
  assert.equal(again.get('prompt'), 'consent')
  await waitFor(() => ai.revoked.length === 1, 3_000, 'given back')
})

test('an ID token that isn’t for this sign-in is refused', async () => {
  await signIn(auth, me, { nonce: 'another' })
  assert.equal(auth.current()!.state, 'failed')
  assert.equal(auth.account(), null)
  await waitFor(() => ai.revoked.length === 1, 3_000, 'what came with it given back')
})

test('another account replaces the one in use only once it worked', async () => {
  await signIn(auth)
  const first = auth.account()!
  const old = saved().tokens.refresh
  switched = 0

  assert.equal((await query(auth)).get('client_id'), 'dynamic_agent_client')
  await auth.cancel()
  no = 'This one can’t be used.'
  await signIn(auth, { sub: 'user-2', email: 'free@example.com' })
  assert.equal(auth.current()!.error, 'This one can’t be used.')
  assert.deepEqual(auth.account(), first)
  assert.equal(switched, 0)

  no = null
  await signIn(auth, { sub: 'user-3', email: 'work@example.com' })
  assert.equal(auth.account()!.label, 'work@example.com')
  assert.notEqual(auth.account()!.clientId, first.clientId)
  assert.equal(switched, 1)
  for (let i = 0; i < 50 && !ai.revoked.includes(old); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(ai.revoked.includes(old), 'OpenAI is told that the old one is over')
})

test('signing out ends it at OpenAI and here, and the next sign-in is the same igor', async () => {
  await signIn(auth)
  const { registration, tokens, hostId } = saved()
  await auth.signOut()
  assert.deepEqual(ai.revoked, [tokens.refresh])
  assert.deepEqual(saved(), { hostId, registration: { clientId: registration.clientId, subject: 'user-1', email: null, idToken: null }, tokens: null })
  await assert.rejects(auth.access(), SignedOut)
  assert.equal(auth.ended(), false)

  const q = await query(auth)
  assert.equal(q.get('client_id'), registration.clientId)
  assert.equal(q.get('ext_agent_host_id'), hostId)
  assert.equal(q.has('agent_name_hint') || q.has('id_token_hint'), false)
  // that registration is one person's: somebody else gets their own on the next try
  await signIn(auth, { sub: 'user-9', email: 'other@example.com' })
  assert.match(auth.current()!.error!, /another ChatGPT account/)
  await signIn(auth, { sub: 'user-9', email: 'other@example.com' })
  assert.equal(auth.account()!.label, 'other@example.com')
})

test('a token is renewed once for everybody who asks, and saved before anybody gets it', async () => {
  ai.expiresIn = 60
  await signIn(auth)
  ai.expiresIn = 3600
  const before = saved().tokens.refresh
  const got = await Promise.all([auth.access(), auth.access(), auth.access()])
  assert.deepEqual(new Set(got), new Set([ai.tokens.at(-1)]))
  const renewals = tokenCalls().filter((f) => f.get('grant_type') === 'refresh_token')
  assert.equal(renewals.length, 1)
  assert.equal(renewals[0].get('refresh_token'), before)
  assert.equal(saved().tokens.access, got[0])
  assert.notEqual(saved().tokens.refresh, before)

  assert.equal(await auth.access(got[0]), ai.tokens.at(-1), 'one the API refused is renewed before its time')
  assert.notEqual(ai.tokens.at(-1), got[0])
})

test('trouble at OpenAI costs nobody their sign-in; being disconnected there does', async () => {
  ai.expiresIn = 60
  await signIn(auth)
  const token = saved().tokens.access
  ai.token = [{ status: 503, body: {} }]
  assert.equal(await auth.access(), token, 'good for another minute')
  ai.token = [{ status: 503, body: {} }]
  await assert.rejects(auth.access(token), Unreachable)
  assert.ok(auth.account())

  const { registration } = saved()
  ai.disconnect()
  await assert.rejects(auth.access(), SignedOut)
  assert.equal(auth.account(), null)
  assert.equal(auth.ended(), true)
  assert.equal(saved().tokens, null)
  const q = await query(auth)
  assert.equal(q.get('client_id'), registration.clientId)
  assert.equal(q.get('id_token_hint'), registration.idToken)
  assert.equal(q.get('login_hint'), 'me@example.com')
})

test('it isn’t renewed before OpenAI wants it to be', async () => {
  ai.expiresIn = 60
  ai.earliestRefreshAt = new Date(Date.now() + 30_000).toISOString()
  await signIn(auth)
  assert.equal(await auth.access(), ai.tokens.at(-1))
  assert.equal(tokenCalls().length, 1)
})

test('cancelled while it starts, nothing is left waiting', async () => {
  const starting = auth.start()
  await auth.cancel()
  const p = await starting
  assert.equal(auth.current(), null)
  if (p) await assert.rejects(fetch(new URL(p.here).searchParams.get('redirect_uri')!))
})
