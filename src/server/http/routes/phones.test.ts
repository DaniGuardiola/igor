// A phone's id opens nothing: it says which phone asks, until that one is taken off the list.
import { makeServices } from '../../threads/testkit'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Hono } from 'hono'
import { bus } from '../../bus'
import { getDb } from '../../db'
import { localKey } from '../auth'
import { createApp } from '../server'

const k = makeServices()
after(() => k.dispose())
const signedIn = { 'cf-access-jwt-assertion': 'good' }
const app: Hono = createApp(k.s, { verifier: { verify: async (token) => (token === 'good' ? 'sam@example.com' : null) } }) as unknown as Hono

const ask = async (method: string, path: string, headers: Record<string, string> = signedIn, body?: unknown) => {
  const res = await app.request(`https://igor.example.org${path}`, {
    method,
    headers: { host: 'igor.example.org', 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as any }
}
const add = async (name: string): Promise<{ 'x-igor-phone': string }> => ({ 'x-igor-phone': (await ask('POST', '/api/phones', signedIn, { name })).json.id })

test('a phone is on the list until it is taken off, and then only that one is out', async () => {
  let changes = 0
  const off = bus.on((e) => void (e.type === 'phones.changed' && changes++))
  const pixel = await add(' Pixel 8 ')
  const galaxy = await add('Galaxy S24')
  const { json } = await ask('GET', '/api/phones', { ...signedIn, ...pixel })
  assert.deepEqual(
    json.map((p: { name: string; here: boolean }) => [p.name, p.here]),
    [
      ['Pixel 8', true],
      ['Galaxy S24', false],
    ],
  )
  assert.equal((await ask('DELETE', `/api/phones/${pixel['x-igor-phone']}`)).status, 200)
  assert.equal(changes, 3)
  off()

  const removed = await ask('GET', '/api/agents', { ...signedIn, ...pixel })
  assert.deepEqual([removed.status, removed.json.code], [401, 'removed'])
  assert.equal((await ask('GET', '/api/agents', { ...signedIn, ...galaxy })).status, 200)
  assert.equal((await ask('GET', '/api/agents')).status, 200, 'a browser')
  for (const headers of [pixel, galaxy]) {
    const alone = await ask('GET', '/api/agents', headers)
    assert.deepEqual([alone.status, alone.json.code], [401, 'sign-in'])
  }
  assert.equal((await ask('DELETE', `/api/phones/${pixel['x-igor-phone']}`)).status, 404)
  assert.equal((await ask('POST', '/api/phones', signedIn, { name: ' ' })).status, 400)
})

test('when it was here is written once a minute', async () => {
  const phone = await add('Fairphone')
  const id = phone['x-igor-phone']
  const seen = () => (getDb().prepare('SELECT seen_at FROM phone WHERE id = ?').get(id) as { seen_at: string }).seen_at
  const set = (ago: number) =>
    getDb()
      .prepare('UPDATE phone SET seen_at = ? WHERE id = ?')
      .run(new Date(Date.now() - ago).toISOString(), id)
  set(50_000)
  const before = seen()
  await ask('GET', '/api/health', { 'x-igor-key': localKey(), ...phone })
  assert.equal(seen(), before)
  set(70_000)
  await ask('GET', '/api/health', { 'x-igor-key': localKey(), ...phone })
  assert.ok(Date.now() - Date.parse(seen()) < 5_000)
})

test('where its notifications go: an https address with its keys, or nowhere', async () => {
  const phone = await add('Nothing Phone')
  const path = `/api/phones/${phone['x-igor-phone']}/push`
  const push = { endpoint: 'https://push.example.com/x', keys: { p256dh: 'a', auth: 'b' } }
  const saved = () => (getDb().prepare('SELECT push FROM phone WHERE id = ?').get(phone['x-igor-phone']) as { push: string | null }).push
  assert.equal((await ask('PUT', path, signedIn, push)).status, 200)
  assert.deepEqual(JSON.parse(saved()!), push)
  for (const bad of [{ ...push, endpoint: 'http://push.example.com/x' }, { endpoint: push.endpoint }, 'x']) assert.equal((await ask('PUT', path, signedIn, bad)).status, 400)
  assert.equal((await ask('PUT', path, signedIn, null)).status, 200)
  assert.equal(saved(), null)
  assert.equal((await ask('PUT', '/api/phones/nobody/push', signedIn, null)).status, 404)
})
