import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { localpart, retireBot } from './retire'

test('localpart takes the account name out of a Matrix id', () => {
  assert.equal(localpart('@assistant-1:matrix.example.org'), 'assistant-1')
})

test('retireBot resets the profile, forgets direct chats and leaves every room', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-retire-'))
  fs.writeFileSync(path.join(dir, 'token'), 'tok\n')
  const calls: { method: string; url: string; body: unknown; auth: string | null }[] = []
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init.headers).get('authorization') })
    const json = url.endsWith('/joined_rooms') ? { joined_rooms: ['!a:example.org', '!b:example.org'] } : {}
    return new Response(JSON.stringify(json), { status: 200 })
  }) as typeof fetch
  const r = await retireBot(
    { homeserver: 'https://matrix.example.org/', botUserId: '@assistant-1:matrix.example.org', ownerUserId: '@owner:matrix.example.org', roomId: '!a:example.org', dataDir: dir },
    fake,
  )
  assert.equal(r.left, 2)
  const base = 'https://matrix.example.org/_matrix/client/v3'
  const user = encodeURIComponent('@assistant-1:matrix.example.org')
  assert.deepEqual(
    calls.map((c) => [c.method, c.url, c.body]),
    [
      ['PUT', `${base}/profile/${user}/displayname`, { displayname: 'assistant-1' }],
      ['PUT', `${base}/profile/${user}/avatar_url`, { avatar_url: '' }],
      ['PUT', `${base}/user/${user}/account_data/m.direct`, {}],
      ['GET', `${base}/joined_rooms`, undefined],
      ['POST', `${base}/rooms/${encodeURIComponent('!a:example.org')}/leave`, {}],
      ['POST', `${base}/rooms/${encodeURIComponent('!b:example.org')}/leave`, {}],
    ],
  )
  assert.ok(calls.every((c) => c.auth === 'Bearer tok'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('retireBot stops on a failed call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-retire-'))
  fs.writeFileSync(path.join(dir, 'token'), 'tok')
  const fake = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
  await assert.rejects(
    retireBot({ homeserver: 'https://matrix.example.org', botUserId: '@b:example.org', ownerUserId: '@o:example.org', roomId: '', dataDir: dir }, fake),
    /failed \(401\)/,
  )
  fs.rmSync(dir, { recursive: true, force: true })
})
