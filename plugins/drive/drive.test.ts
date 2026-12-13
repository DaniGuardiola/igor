// Proton Drive with a program that only pretends: signing in, whose it is, and what happens when something's wrong.
import { makeServices, waitFor } from '@server/threads/testkit'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { ConnectorsService } from '@server/services'
import type { ToolContext } from '@server/tools/types'
import { paths } from '@server/config'
import { connectorDir, readValues } from '@server/connectors/common'
import { createConnectors } from '@server/connectors/connectors'
import { proton, summarize } from '.'

const dir = connectorDir('drive')
/** what the pretend Proton does: `answer` signs in as who's in it, `offline`, `revoked`, `slow` and `refuses-<version>` are there or not */
const told = path.join(paths.home, 'told')
const tell = (what: string, text = '') => fs.writeFileSync(path.join(told, what), text)
const untell = (what: string) => fs.rmSync(path.join(told, what), { force: true })
const calls = () => (fs.existsSync(path.join(told, 'calls')) ? fs.readFileSync(path.join(told, 'calls'), 'utf8').trim().split('\n') : [])

const program = (version: string) => `#!/bin/sh
T='${told}' S="$PROTON_DRIVE_CACHE_DIR/auth-session.json"
mkdir -p "$PROTON_DRIVE_CACHE_DIR"
echo "${version} $1 $2 $PROTON_DRIVE_CREDENTIALS_STORE" >> "$T/calls"
mkdir "$T/running" 2>/dev/null || { [ "$2" = login ] || echo overlap >> "$T/calls"; }
trap 'rmdir "$T/running" 2>/dev/null' EXIT
signed_in() { [ -f "$S" ] && [ ! -f "$T/refuses-${version}" ] || { echo 'You need to login first' >&2; exit 1; }; }
case "$2" in
login)
  rmdir "$T/running" 2>/dev/null
  command -v open > "$T/open"
  echo '{"signInUrl":"https://account.proton.me/desktop/login?app=drive#payload=key"}'
  while [ ! -f "$T/answer" ]; do sleep 0.05; done
  mv "$T/answer" "$S"; chmod 644 "$S"; cat /dev/null > "$PROTON_DRIVE_CACHE_DIR/cache"
  ;;
logout) rm -f "$S" ;;
list) signed_in; echo '[{"path":"/my-files"}]' ;;
info)
  signed_in
  [ -f "$T/slow" ] && sleep 0.3
  if [ -f "$T/revoked" ]; then rm "$S"; echo 'Invalid access token' >&2; exit 1; fi
  if [ -f "$T/offline" ]; then echo ===== >&2; echo 'Trace: Unable to connect. Is the computer able to access the url?'; exit 1; fi
  [ "$4" = /my-files/session ] && { echo 'No such author or login' >&2; exit 1; }
  echo "{\\"name\\":{\\"ok\\":true,\\"value\\":\\"root\\"},\\"type\\":\\"folder\\",\\"ownedBy\\":{\\"email\\":\\"$(cat "$S")\\"}}"
  ;;
invite)
  signed_in
  printf '%s\\n' "$@" > "$T/args"
  echo '{"members":[{"uid":"1","inviteeEmail":"wren@example.org","role":"editor"}],"protonInvitations":[{"uid":"2","inviteeEmail":"otto@proton.me","role":"viewer"}],"nonProtonInvitations":[],"editorsCanShare":true}'
  ;;
set-url)
  signed_in
  printf '%s\\n' "$@" > "$T/args"
  echo '{"members":[],"protonInvitations":[],"nonProtonInvitations":[],"urlAccess":{"uid":"3","role":"viewer","url":"https://drive.proton.me/urls/ABC#key","expirationTime":"2026-12-31T00:00:00.000Z"}}'
  ;;
esac
`

let version = '1'
let downloads = 0
const server = http.createServer((req, res) => {
  if (req.url === '/program') {
    downloads++
    return void res.end(program(version))
  }
  const Sha512CheckSum = createHash('sha512').update(program(version)).digest('hex')
  const Files = ['macos/arm64', 'macos/x64'].map((Platform) => ({ Url: proton.releases.replace('version.json', 'program'), Sha512CheckSum, Platform }))
  res.end(JSON.stringify({ Releases: [{ CategoryName: 'Stable', Version: version, Files }] }))
})

const k = makeServices()
let connectors: ConnectorsService
const real = Date.now

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  proton.releases = `http://127.0.0.1:${(server.address() as AddressInfo).port}/version.json`
  proton.signature = undefined
})
beforeEach(async () => {
  await connectors?.disconnect('drive')
  fs.rmSync(told, { recursive: true, force: true })
  fs.mkdirSync(told)
  version = '1'
  connectors = createConnectors(k.s)
})
after(async () => {
  await connectors.stop()
  await k.dispose()
  await new Promise((r) => server.close(r))
})

/** where connecting is now */
let seen: Awaited<ReturnType<ConnectorsService['detail']>> = null
async function until(title: string | null) {
  await waitFor(
    () => {
      void connectors.detail('drive').then((d) => (seen = d))
      return (seen?.link?.step?.title ?? null) === title
    },
    10_000,
    `${title}`,
  )
  return (seen = (await connectors.detail('drive'))!)
}

async function signIn(who: string) {
  await connectors.connect('drive', 'http://localhost:7420')
  await until('Sign in to Proton')
  tell('answer', who)
  return until(null)
}

async function use(tool: string, args: unknown) {
  const t = (await connectors.tools(['drive'])).find((x) => x.name === `drive_${tool}`)
  assert.ok(t, 'assistants have the tools')
  const r = await t.run(args, { signal: new AbortController().signal, activity() {} } as unknown as ToolContext)
  return { text: (r.content[0] as { text: string }).text, isError: !!r.isError }
}

test('connecting gets the program, shows Proton’s page and says whose Drive it is', async () => {
  await connectors.connect('drive', 'http://localhost:7420')
  const d = await until('Sign in to Proton')
  assert.equal(d.state, 'disabled')
  assert.deepEqual(d.link?.step?.action, { label: 'Open Proton', url: 'https://account.proton.me/desktop/login?app=drive#payload=key' })
  // the page opens where the owner is, not on this Mac
  await waitFor(() => fs.existsSync(path.join(told, 'open')))
  assert.equal(fs.readFileSync(path.join(told, 'open'), 'utf8').trim(), path.join(dir, 'bin/open'))
  assert.equal(fs.realpathSync(path.join(dir, 'bin/open')), '/usr/bin/true')

  tell('answer', 'sam@proton.me')
  const c = await until(null)
  assert.equal(c.state, 'ready')
  assert.equal(c.link?.account, 'sam@proton.me')
  assert.equal(c.link?.via, 'Proton’s Drive CLI')
  assert.ok(calls().every((l) => l.endsWith('unsafe_file')))
  const session = path.join(dir, 'sessions', readValues('drive')!.session)
  assert.equal(fs.statSync(session).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(session, 'cache')).mode & 0o777, 0o600)

  await connectors.disconnect('drive')
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sessions')), [])
  assert.ok(calls().some((l) => l.includes('auth logout')))
  assert.equal((await connectors.get('drive'))!.state, 'disabled')
  // the program is still there for the next time
  const before = downloads
  assert.equal((await signIn('sam@proton.me')).state, 'ready')
  assert.equal(downloads, before)
})

test('another account only counts once it works', async () => {
  await signIn('sam@proton.me')
  const session = readValues('drive')!.session
  await connectors.connect('drive', 'http://localhost:7420')
  await until('Sign in to Proton')
  assert.equal((await use('info', { path: '/my-files' })).isError, false)
  await connectors.cancelConnect('drive')
  await waitFor(() => fs.readdirSync(path.join(dir, 'sessions')).length === 1)
  assert.equal(readValues('drive')!.session, session)
  assert.equal((await connectors.check('drive')).link?.account, 'sam@proton.me')

  assert.equal((await signIn('alex@proton.me')).link?.account, 'alex@proton.me')
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sessions')), [readValues('drive')!.session])
  assert.notEqual(readValues('drive')!.session, session)
})

test('signed out, unreachable and refused are told apart by looking, whatever it says', async () => {
  await signIn('sam@proton.me')
  const refused = await use('info', { path: '/my-files/session' })
  assert.equal(refused.text, 'Proton Drive: No such author or login')

  tell('offline')
  assert.match((await use('info', { path: '/my-files' })).text, /can't be reached/)
  const off = await connectors.check('drive')
  assert.deepEqual([off.state, off.stateDetail, off.link?.fix, off.link?.account], ['error', 'Can’t reach Proton right now.', null, 'sam@proton.me'])
  untell('offline')
  assert.equal((await connectors.check('drive')).state, 'ready')

  tell('revoked')
  assert.match((await use('info', { path: '/my-files' })).text, /signed out\. Ask .* to sign in again on the Proton Drive page in igor/)
  // the quick look notices, too
  Date.now = () => real() + 60_000
  try {
    const out = (await connectors.get('drive'))!
    assert.deepEqual([out.state, out.stateDetail, out.link?.account], ['needs_setup', 'Signed out of Proton.', 'sam@proton.me'])
    assert.deepEqual(out.link?.fix, { kind: 'connect', label: 'Sign in again' })
  } finally {
    Date.now = real
  }
  untell('revoked')
  assert.equal((await signIn('sam@proton.me')).state, 'ready')
})

test('one command at a time', async () => {
  await signIn('sam@proton.me')
  tell('slow')
  await Promise.all([1, 2, 3].map(() => use('info', { path: '/my-files' })))
  assert.ok(!calls().includes('overlap'))
})

test('sharing: with people, and with a link for anybody', async () => {
  await signIn('sam@proton.me')
  const asked = () => fs.readFileSync(path.join(told, 'args'), 'utf8').trim().split('\n')
  const shared = await use('share', { path: '/my-files/Trip', people: ['otto@proton.me', 'wren@example.org'], message: '--role=admin' })
  assert.deepEqual(JSON.parse(shared.text), {
    path: '/my-files/Trip',
    members: [{ email: 'wren@example.org', role: 'editor' }],
    invited: [{ email: 'otto@proton.me', role: 'viewer' }],
    invitedWithoutProton: [],
  })
  assert.deepEqual(asked(), ['sharing', 'invite', '-j', '--user=otto@proton.me', '--user=wren@example.org', '--role=viewer', '--message=--role=admin', '/my-files/Trip'])
  assert.match((await use('share', { path: '/my-files/Trip', people: ['Otto'] })).text, /email addresses, not Otto/)

  const link = await use('share_link', { path: '/my-files/Trip', password: '-x', expires: '2026-12-31' })
  assert.deepEqual(JSON.parse(link.text), { url: 'https://drive.proton.me/urls/ABC#key', role: 'viewer', password: 'needed', expires: '2026-12-31T00:00:00.000Z' })
  assert.deepEqual(asked(), ['sharing', 'set-url', '-j', '--role=viewer', '--password=-x', '--expiration=2026-12-31', '/my-files/Trip'])
  assert.ok((await use('share_link', { path: '/my-files/Trip', expires: 'Friday' })).isError)
})

test('a newer program takes over when it gets along with the sign-in, and a lost one comes back', async () => {
  await signIn('sam@proton.me')
  const first = readValues('drive')!.program
  const programs = () => fs.readdirSync(path.join(dir, 'runtime'))
  try {
    version = '2'
    tell('refuses-2')
    Date.now = () => real() + 25 * 3600_000
    await use('info', { path: '/my-files' })
    await waitFor(() => calls().some((l) => l.startsWith('2 filesystem list')))
    assert.equal(readValues('drive')!.program, first)
    assert.equal((await use('info', { path: '/my-files' })).isError, false)

    untell('refuses-2')
    Date.now = () => real() + 50 * 3600_000
    const before = downloads
    await use('info', { path: '/my-files' })
    await waitFor(() => readValues('drive')!.program !== first && programs().length === 1)
    assert.equal(downloads, before, 'it was already there')
    assert.deepEqual(programs(), [readValues('drive')!.program])

    fs.rmSync(path.join(dir, 'runtime', readValues('drive')!.program))
    assert.match((await use('info', { path: '/my-files' })).text, /getting Proton's Drive app again/)
    await waitFor(() => programs().length === 1 && !programs()[0].endsWith('.part'))
    assert.equal((await use('info', { path: '/my-files' })).isError, false)
  } finally {
    Date.now = real
  }
})

test('drive summarize keeps the useful fields', () => {
  assert.deepEqual(summarize({ name: { ok: true, value: 'a.pdf' }, type: 'file', totalStorageSize: 10, mediaType: 'application/pdf', modificationTime: 't', isShared: true }), {
    name: 'a.pdf',
    type: 'file',
    size: 10,
    mime: 'application/pdf',
    modified: 't',
    shared: true,
  })
  assert.equal(summarize({ name: { ok: false }, type: 'folder' }).name, '(name not readable)')
})
