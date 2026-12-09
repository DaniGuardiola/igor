// The model relay: the turn's key in, the real token out, nothing else through, and no waiting for the whole answer.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { ChatgptAuth } from './chatgpt-auth'
import { ChatgptRelay } from './chatgpt-relay'
import { fakeOpenai, says } from './fixtures/fake-openai'

const ai = await fakeOpenai()
const auth = new ChatgptAuth({ issuer: ai.url, onChange: () => {}, onAccount: () => relay.endAll() })
const relay = new ChatgptRelay(auth, ai.api)
await (await fetch(ai.approve((await auth.start()).here, { sub: 'u', email: 'me@example.com' }))).text()
const base = `http://127.0.0.1:${await relay.port()}/v1`
after(async () => {
  await relay.stop()
  await auth.stop()
  ai.close()
})

const ask = (key: string, what = '/responses', method = 'POST') =>
  fetch(`${base}${what}`, { method, headers: { authorization: `Bearer ${key}`, originator: 'igor' }, body: method === 'POST' ? '{"model":"m"}' : undefined })

test('a turn’s key works for its turn and for nothing but model calls', async () => {
  const g = relay.grant()
  const res = await ask(g.key)
  assert.equal(res.headers.get('content-type'), 'text/event-stream')
  assert.match(await res.text(), /hello/)
  const call = ai.calledWith('/v1/responses').at(-1)!
  assert.equal(call.headers.authorization, `Bearer ${ai.tokens.at(-1)}`)
  assert.equal(call.headers.originator, 'igor')
  assert.equal(call.body, '{"model":"m"}')
  assert.equal((await ask(g.key, '/models?client_version=1', 'GET')).status, 200)
  assert.ok(ai.calledWith('/v1/models?client_version=1').length)

  const before = ai.calls.length
  assert.equal((await ask(g.key, '/files', 'GET')).status, 404)
  assert.equal((await ask(g.key, '/responses', 'GET')).status, 404)
  assert.equal((await ask(ai.tokens.at(-1)!)).status, 400, 'not even with the real one')
  g.end()
  assert.equal((await ask(g.key)).status, 400)
  assert.equal(ai.calls.length, before)
})

test('the answer comes as it is written, and one that breaks off ends', async () => {
  const g = relay.grant()
  let go = () => {}
  ai.respond = (_c, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: first\n\n')
    go = () => res.destroy()
  }
  const body = (await ask(g.key)).body!.getReader()
  assert.match(new TextDecoder().decode((await body.read()).value), /first/)
  go()
  assert.equal((await body.read()).done, true)
  g.end()
})

test('a refused token is renewed once; what OpenAI says no with is kept, and Codex isn’t invited to ask again', async () => {
  const g = relay.grant()
  ai.respond = (_c, res) => void res.writeHead(200).end(says('hi'))
  const old = ai.tokens.at(-1)
  ai.spoil()
  assert.equal((await ask(g.key)).status, 200)
  assert.notEqual(ai.tokens.at(-1), old)

  ai.respond = (_c, res) => void res.writeHead(403).end('{"error":{"message":"No.","code":"subscription_sharing_user_not_eligible"}}')
  const res = await ask(g.key)
  assert.equal(res.status, 400)
  assert.deepEqual(g.failure, { status: 403, code: 'subscription_sharing_user_not_eligible', message: 'No.' })
  assert.match(await res.text(), /not_eligible/)

  ai.respond = (_c, res) => void res.writeHead(503).end('{"detail":"Not now."}')
  assert.equal((await ask(g.key)).status, 503)
  assert.deepEqual(g.failure, { status: 503, code: null, message: 'Not now.' })

  // however new the token is
  ai.respond = (_c, res) => void res.writeHead(401).end('{"error":{"code":"subscription_sharing_invalid_user"}}')
  assert.equal((await ask(g.key)).status, 400)
  assert.equal(auth.account(), null)
  assert.equal(auth.ended(), true)
  ai.respond = (_c, res) => void res.writeHead(200).end(says('hi'))
  await ask(g.key)
  assert.ok(auth.account(), 'it was a passing thing')
  assert.equal(g.failure, null)
  g.end()
})

test('web search is left out once OpenAI refused it, which is no failure of the turn', async () => {
  const g = relay.grant()
  assert.equal(relay.search, true)
  ai.search = (_c, res) => void res.writeHead(403).end('{"error":{"code":"subscription_sharing_route_not_supported"}}')
  await ask(g.key, '/alpha/search')
  assert.equal(relay.search, false)
  assert.equal(g.failure, null)
  assert.ok(auth.account())
  g.end()
})

test('signing out ends what is running', async () => {
  const g = relay.grant()
  ai.respond = (_c, res) => void res.writeHead(200).write('data: first\n\n')
  const body = (await ask(g.key)).body!.getReader()
  await body.read()
  await auth.signOut()
  assert.equal((await body.read()).done, true)
  assert.equal((await ask(g.key)).status, 400)
})
