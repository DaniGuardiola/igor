// Find Hub with a helper that only pretends: what's in the way, signing in, and a sign-in that Google doesn't take any more.
import { makeServices, waitFor } from '@server/threads/testkit'
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { ConnectorInfo } from '@shared/types'
import { connectorDir } from '@server/connectors/common'
import { createConnectors } from '@server/connectors/connectors'
import { writeMarker } from '@server/connectors/install'
import { apps } from '@server/open-browser'
import type { ConnectorsService } from '@server/services'
import { FIND_MY_TOOLS } from './install'
import { findhub, mac } from '.'

const dir = connectorDir('findhub')
const keys = path.join(dir, 'credentials.json')
/** what Google and the owner do: `first`, `second`, `refuses` and `fails` are there or not */
const told = path.join(dir, 'told')
const tell = (what: string) => fs.writeFileSync(path.join(told, what), '')
const untell = (what: string) => fs.rmSync(path.join(told, what), { force: true })
const real = { python: mac.python, installed: apps.installed }

/** in place of Python: -I -B worker.py <state> <mode> */
const helper = `#!/bin/sh
T='${told}' S="$4"
echo "$5" >> "$T/calls"
wait_for() { while [ ! -f "$T/$1" ]; do [ -f "$T/fails" ] && { echo '{"error":"Find Hub request failed or timed out. Try again later."}'; exit 0; }; sleep 0.05; done; }
case "$5" in
login)
  wait_for first
  echo '{"aas_token":"t","username":"sam@example.com"}' > "$S/credentials.json"
  wait_for second
  echo '{"aas_token":"t","username":"sam@example.com","owner_key":"k"}' > "$S/credentials.json"
  echo '{"connected":true,"deviceCount":2}' ;;
*)
  [ -f "$T/refuses" ] && { echo '{"signedOut":true}'; exit 0; }
  echo '{"devices":[{"id":"k1","name":"Keys"}]}' ;;
esac
`

const k = makeServices()
let connectors: ConnectorsService
let hasPython = true
let hasChrome = true

before(() => {
  mac.python = async () => (hasPython ? '/usr/bin/python3' : null)
  apps.installed = async () => hasChrome
})
beforeEach(async () => {
  await connectors?.disconnect('findhub')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(told, { recursive: true })
  const python = path.join(dir, 'runtime/venv/bin/python')
  fs.mkdirSync(path.dirname(python), { recursive: true })
  fs.mkdirSync(path.join(dir, 'runtime/src/NovaApi'), { recursive: true })
  fs.writeFileSync(python, helper, { mode: 0o755 })
  writeMarker(path.join(dir, 'runtime'), { venv: 'x', source: FIND_MY_TOOLS.commit })
  hasPython = hasChrome = true
  connectors = createConnectors(k.s)
})
after(async () => {
  await connectors.stop()
  await k.dispose()
  mac.python = real.python
  apps.installed = real.installed
})

let seen: ConnectorInfo | null = null
async function until(title: string | null) {
  await waitFor(
    () => {
      void connectors.get('findhub').then((d) => (seen = d))
      return (seen?.link?.step?.title ?? null) === title
    },
    10_000,
    `${title}`,
  )
  return (seen = (await connectors.get('findhub'))!)
}
const connect = () => connectors.connect('findhub', 'http://localhost:7420')
async function signIn() {
  tell('first')
  tell('second')
  await connect()
  await until('Sign in to Google')
  return until(null)
}
const signingIn = () => fs.readdirSync(dir).filter((n) => n.startsWith('signing-in-'))
const calls = () => fs.readFileSync(path.join(told, 'calls'), 'utf8').trim().split('\n')

test('connecting: Chrome first, then Google asks twice', async () => {
  hasChrome = false
  await connect()
  assert.equal((await until('Get Google Chrome')).link!.step!.action!.url, 'https://www.google.com/chrome/')
  hasChrome = true
  assert.match((await until('Sign in to Google')).link!.step!.detail!, /on your Mac/)
  tell('first')
  await until('Sign in once more')
  assert.ok(!fs.existsSync(keys), 'it only counts once it works')
  tell('second')
  const d = await until(null)
  assert.deepEqual([d.state, d.link!.account, d.link!.extra], ['ready', 'sam@example.com', '2 trackers'])
  assert.deepEqual(signingIn(), [])

  await connectors.disconnect('findhub')
  assert.ok(!fs.existsSync(keys))
})

test('without Python 3.10 it waits for that', async () => {
  fs.rmSync(path.join(dir, 'runtime'), { recursive: true })
  hasPython = false
  await connect()
  assert.equal((await until('Get Python')).link!.step!.action!.url, 'https://www.python.org/downloads/')
  await connectors.cancelConnect('findhub')
  await until(null)
})

test('a sign-in that’s cancelled or fails leaves the one there was', async () => {
  await signIn()
  untell('first')
  const before = fs.readFileSync(keys, 'utf8')
  await connect()
  await until('Sign in to Google')
  await connectors.cancelConnect('findhub')
  await waitFor(() => signingIn().length === 0, 10_000, 'tidied up')
  assert.equal(fs.readFileSync(keys, 'utf8'), before)

  await connect()
  await until('Sign in to Google')
  tell('fails')
  await waitFor(() => signingIn().length === 0, 10_000, 'tidied up')
  assert.equal(fs.readFileSync(keys, 'utf8'), before)
  assert.equal((await connectors.check('findhub')).state, 'ready')
})

test('a sign-in from before is used, when it still works', async () => {
  fs.writeFileSync(keys, JSON.stringify({ aas_token: 't', owner_key: 'k', username: 'sam@example.com' }))
  await connect()
  await waitFor(() => fs.existsSync(path.join(told, 'calls')), 10_000, 'a look')
  const d = await until(null)
  assert.deepEqual([d.state, d.link!.extra, calls().includes('login')], ['ready', '1 tracker', false])
})

test('signed out by Google: it says so, and has the owner sign in again', async () => {
  await signIn()
  tell('refuses')
  const list = findhub.native!.tools()[0]
  const r = await list.run({}, { signal: new AbortController().signal, activity() {} } as any)
  assert.match((r.content[0] as { text: string }).text, /signed out of Google\. Ask .* to sign in again on the Find Hub page/)
  const d = await connectors.check('findhub')
  assert.deepEqual([d.state, d.stateDetail, d.link!.fix], ['needs_setup', 'Signed out of Google.', { kind: 'connect', label: 'Sign in again' }])
  untell('refuses')
  assert.equal((await signIn()).state, 'ready')
})
