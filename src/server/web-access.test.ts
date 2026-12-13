import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RemoteAccess } from '@shared/types'
import { ensureHome, settings } from './config'
import { openDb } from './db'
import { checkRemoteAccess, cleanRemoteAccess, lookAtRemoteAccess, noteScreenReads, noteVisit, saveRemoteAccess, webAccess } from './web-access'

ensureHome()
openDb()
const AUD = 'ab'.repeat(32)
const good: RemoteAccess = { publicUrl: 'https://igor.example.com', teamDomain: 'https://my-team.cloudflareaccess.com', aud: AUD, viewAud: '', viewUrl: 'https://igor-computer.example.com' }
const none: RemoteAccess = { publicUrl: '', teamDomain: '', aud: '', viewAud: '', viewUrl: '' }
const OTHER = 'cd'.repeat(32)

test('what people copy from Cloudflare works as it is', () => {
  assert.deepEqual(cleanRemoteAccess(good), good)
  assert.deepEqual(cleanRemoteAccess({ publicUrl: ' igor.example.com/ ', teamDomain: 'my-team', aud: ` ${AUD.toUpperCase()}`, viewAud: '', viewUrl: 'Igor-Computer.example.com' }), good)
  assert.equal(cleanRemoteAccess({ ...good, teamDomain: 'https://my-team.cloudflareaccess.com/' }).teamDomain, good.teamDomain)
  assert.equal(cleanRemoteAccess({ ...good, viewUrl: '' }).viewUrl, '')
  assert.deepEqual(cleanRemoteAccess(none), none)
  assert.equal(cleanRemoteAccess({ ...good, viewAud: OTHER }).viewAud, OTHER)
  assert.equal(cleanRemoteAccess({ ...good, viewAud: OTHER, viewUrl: '' }).viewAud, '')
})

test('what is wrong is said in plain words, and igor is never open to anybody', () => {
  const bad = (change: Partial<RemoteAccess>, why: RegExp) => assert.throws(() => cleanRemoteAccess({ ...good, ...change }), why)
  bad({ aud: '' }, /Still missing: the audience tag\. Without Cloudflare Access igor lets nobody in/)
  bad({ aud: '', teamDomain: '' }, /the team domain and the audience tag/)
  bad({ publicUrl: '' }, /igor’s address/)
  bad({ aud: 'abc' }, /64 letters and digits/)
  bad({ publicUrl: 'http://igor.example.com' }, /https/)
  bad({ publicUrl: 'https://igor.example.com/app' }, /only the name/)
  for (const host of ['localhost', '192.168.1.4', 'my-mac.local', 'igor']) bad({ publicUrl: `https://${host}` }, /name on the internet/)
  bad({ teamDomain: 'https://evil.example.com' }, /team domain looks like/)
  bad({ viewUrl: good.publicUrl }, /address of its own/)
})

test('saving counts at once, and starts the visits over', () => {
  assert.deepEqual(webAccess(), { remote: none, lastVisitAt: null })
  saveRemoteAccess(good)
  assert.deepEqual([settings().publicUrl, settings().access, settings().computer.viewOrigin], [good.publicUrl, { teamDomain: good.teamDomain, aud: AUD, viewAud: '' }, good.viewUrl])
  noteVisit(Date.UTC(2030, 0, 1))
  assert.deepEqual(webAccess(), { remote: good, lastVisitAt: '2030-01-01T00:00:00.000Z' })
  assert.deepEqual(saveRemoteAccess(none), { remote: none, lastVisitAt: null })
  assert.equal(settings().computer.viewOrigin, '')
})

test('the check asks like a stranger: Access has to stand in front, for this very application', async () => {
  const login = (o: { team?: string; kid?: string } = {}) =>
    new Response(null, { status: 302, headers: { location: `https://${o.team ?? 'my-team'}.cloudflareaccess.com/cdn-cgi/access/login/igor.example.com?kid=${o.kid ?? AUD}&redirect_url=%2F` } })
  const check = async (answer: (url: URL) => Response | Error, saved = good) =>
    checkRemoteAccess(saved, async (url) => {
      const u = new URL(url)
      if (u.pathname === '/cdn-cgi/access/certs') return Response.json({ keys: [] })
      const a = answer(u)
      if (a instanceof Error) throw a
      return a
    })
  assert.deepEqual(
    (await check(() => login())).map((c) => c.ok),
    [true, true],
  )
  const first = async (answer: (url: URL) => Response | Error) => (await check(answer))[0]
  assert.match((await first(() => new Response('igor', { status: 200 }))).text, /Access isn’t in front/)
  assert.match((await first(() => new Error('no such name'))).text, /doesn’t answer/)
  assert.match((await first(() => login({ team: 'other' }))).text, /another team/)
  assert.match((await first(() => login({ kid: 'cd'.repeat(32) }))).text, /another Access application/)
  // an application of its own for the screen's address is fine once igor knows it, and mixed up is not
  const apart = (url: URL) => login({ kid: url.hostname.startsWith('igor-computer') ? OTHER : AUD })
  assert.deepEqual(
    (await check(apart)).map((c) => c.ok),
    [true, false],
  )
  assert.deepEqual(
    (await check(apart, { ...good, viewAud: OTHER })).map((c) => c.ok),
    [true, true],
  )
  // the same sign-in for both, and the screen's page can read it: that is said until it can't, or has its own
  noteScreenReads(true)
  assert.match((await check(() => login())).at(-1)!.text, /Switch on HttpOnly .* igor\.example\.com\/cdn-cgi\/access\/logout/)
  assert.equal((await check(apart, { ...good, viewAud: OTHER })).length, 2)
  noteScreenReads(false)
  assert.equal((await check(() => login())).length, 2)
  const gone = await checkRemoteAccess(good, async () => new Response(null, { status: 404 }))
  assert.match(gone[0].text, /doesn’t know the team/)
  assert.deepEqual(await checkRemoteAccess(none), [{ ok: false, text: 'igor has no address on the web yet.' }])
})

test('the address is enough: its sign-in page says the rest, and what is wrong is said before anything is saved', async () => {
  const at = (host: string, kid = AUD) => `https://my-team.cloudflareaccess.com/cdn-cgi/access/login/${host}?${kid && `kid=${kid}&`}redirect_url=%2F`
  const look = (input: Partial<RemoteAccess>, location: (host: string) => string | null = at) =>
    lookAtRemoteAccess({ publicUrl: 'igor.example.com', aud: '', viewUrl: '', ...input }, async (url) => {
      const to = location(new URL(url).hostname)
      return new Response(null, to ? { status: 302, headers: { location: to } } : { status: 200 })
    })
  assert.deepEqual(await look({}), { ...good, viewUrl: '' })
  assert.deepEqual(await look({ viewUrl: 'igor-computer.example.com' }), good)
  assert.equal((await look({}, (h) => at(h, ''))).aud, '', 'to be asked for')
  assert.equal((await look({ aud: AUD.toUpperCase() }, (h) => at(h, ''))).aud, AUD)
  await assert.rejects(look({ publicUrl: 'http://igor.example.com' }), /https/)
  await assert.rejects(look({ aud: 'abc' }), /64 letters and digits/)
  await assert.rejects(
    look({}, () => null),
    /Access isn’t in front of igor\.example\.com/,
  )
  await assert.rejects(look({ viewUrl: 'igor.example.com' }), /address of its own/)
  assert.equal((await look({ viewUrl: 'view.example.com' }, (h) => (h === 'view.example.com' ? at(h, OTHER) : at(h)))).viewAud, OTHER, 'the screen’s own application')
  await assert.rejects(
    look({ viewUrl: 'view.example.com' }, (h) => (h === 'view.example.com' ? at(h).replace('my-team', 'other') : at(h))),
    /another team/,
  )
  assert.deepEqual(webAccess().remote, none)
})
