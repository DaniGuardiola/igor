// Connecting Proton Pass, with a pass-cli that is a small script and nobody at Proton.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import type { FlowStep } from '@shared/types'
import { Flow } from '@server/flow'
import { connectorDir } from '@server/connectors/common'
import { pass } from '.'
import { PASS_MCP } from './install'
// @ts-expect-error a script of its own, without types
import { plainRunner } from './pass-helper/signed-out.mjs'

const dir = connectorDir('pass')
const runtime = path.join(dir, 'runtime')
const FAKE = `#!/bin/sh
here=$(dirname "$0")
. "$here/mode"
s="$PROTON_PASS_SESSION_DIR/.session"
echo "$1 $PROTON_PASS_KEY_PROVIDER $([ "$HOME" = "$PROTON_PASS_SESSION_DIR" ] && echo own) $(cat "$s/session.json" 2>/dev/null)" >> "$here/calls"
case "$1" in
login)
  mkdir -p "$s"; echo half > "$s/session.json"
  printf '\\nPlease open the following URL in your browser to complete authentication:\\n\\nhttps://account.proton.me/desktop/login?app=pass#payload=k\\n\\nWaiting for authentication to complete...\\n'
  while [ ! -e "$here/confirmed" ]; do sleep 0.05; done
  if [ "$PLAN" = late ]; then echo 'Error: Authentication timed out after 600 seconds' >&2; exit 1; fi
  echo 'Web authentication succeeded. Pulling your data, this may take a moment...'
  while [ -n "$EXTRA" ] && [ "$(cat "$PROTON_PASS_EXTRA_PASSWORD_FILE")" != "$EXTRA" ]; do echo 'Incorrect extra password'; done
  if [ "$PLAN" = free ]; then echo 'CLI access is not included in your current plan' >&2; rm -rf "$s"; exit 1; fi
  echo "$WHO" > "$s/session.json"
  echo "Successfully logged in as $WHO@example.com";;
info)
  if [ "$NET" = ok ]; then echo '{"id":"1","email":"new@example.com"}'; exit 0; fi
  echo "$NET" >&2; exit 1;;
logout)
  [ "$NET" = ok ] || exit 1
  rm -rf "$s";;
esac
`

const mode = (m: Record<string, string>) =>
  fs.writeFileSync(
    path.join(runtime, 'mode'),
    Object.entries({ NET: 'ok', WHO: 'sam', ...m })
      .map(([k, v]) => `${k}='${v}'\n`)
      .join(''),
  )
const calls = () => fs.readFileSync(path.join(runtime, 'calls'), 'utf8').trim().split('\n')
const sessions = () => fs.readdirSync(dir).filter((f) => f.startsWith('session'))
const whose = () => fs.readFileSync(path.join(dir, 'session/.session/session.json'), 'utf8').trim()

async function eventually(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25))
  assert.ok(check())
}

/** goes through it like an owner; `answer` gets every step that needs one */
function connect(answer: (s: FlowStep, flow: Flow) => Record<string, string> | void) {
  const steps: FlowStep[] = []
  let n = 0
  const flow: Flow = new Flow(0, () => {
    const s = flow.step!
    if (s.n === n) return
    n = s.n
    steps.push(s)
    if (s.kind === 'you' || s.kind === 'ask')
      setTimeout(() => {
        const a = answer(s, flow)
        if (a) assert.ok(flow.answer(s.n, a))
      })
  })
  return { steps, done: pass.connect!(flow) }
}
const confirm = () => fs.writeFileSync(path.join(runtime, 'confirmed'), '')

beforeEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(runtime, 'src/dist'), { recursive: true })
  fs.writeFileSync(path.join(runtime, 'src/dist/server.js'), '')
  fs.writeFileSync(path.join(runtime, 'installed.json'), JSON.stringify({ source: PASS_MCP.commit }))
  fs.writeFileSync(path.join(runtime, 'pass-cli-2.8.1'), FAKE, { mode: 0o700 })
  mode({})
})

test('signing in is one link; a new sign-in takes the place of the old one only once it works', async () => {
  const first = connect(confirm)
  assert.deepEqual(await first.done, { account: 'sam@example.com' })
  assert.deepEqual(
    first.steps.map((s) => s.title),
    ['Getting a sign-in link', 'Sign in to Proton', 'Signing in'],
  )
  assert.deepEqual(first.steps[1].action, { label: 'Open Proton', url: 'https://account.proton.me/desktop/login?app=pass#payload=k' })
  assert.deepEqual(await pass.health(), { state: 'ready', detail: null })

  fs.rmSync(path.join(runtime, 'confirmed'))
  mode({ WHO: 'alex' })
  const cancelled = connect((_, flow) => flow.stop())
  await assert.rejects(cancelled.done)
  await eventually(() => sessions().length === 1)
  assert.equal(whose(), 'sam')

  assert.deepEqual(await connect(confirm).done, { account: 'alex@example.com' })
  assert.equal(whose(), 'alex')
  await eventually(() => sessions().length === 1)
  assert.ok(calls().includes('logout fs own sam'), 'the old one is signed out')
  assert.ok(
    calls().every((c) => / fs own /.test(`${c} `)),
    'never with the sign-in or the keychain of the person’s own',
  )
})

test('the extra password of Pass is asked for only when pass-cli wants it, and again when it’s wrong', async () => {
  mode({ EXTRA: 'right' })
  const typed = ['wrong', 'right']
  const c = connect((s) => (s.kind === 'you' ? confirm() : { password: typed.shift()! }))
  assert.equal((await c.done).account, 'sam@example.com')
  const asked = c.steps.filter((s) => s.kind === 'ask')
  assert.deepEqual(
    asked.map((s) => s.error),
    [null, 'That’s not it. Try again.'],
  )
  assert.deepEqual(fs.readdirSync(path.join(dir, 'session')), ['.session'])
})

test('an account that may not, and one that took too long, are told so', async () => {
  mode({ PLAN: 'free' })
  await assert.rejects(connect(confirm).done, /Your Proton plan doesn’t include this/)
  mode({ PLAN: 'late' })
  await assert.rejects(connect(confirm).done, /That sign-in ran out/)
  await eventually(() => sessions().length === 0)
})

test('no internet isn’t signed out', async () => {
  await connect(confirm).done
  assert.deepEqual((await pass.deepCheck!()).linked, { account: 'new@example.com' })
  mode({ NET: 'Error getting user info' })
  assert.deepEqual(await pass.deepCheck!(), { state: 'error', detail: 'Can’t reach Proton right now.' })
  mode({ NET: 'Your session has been invalidated and you have been logged out automatically.' })
  assert.deepEqual(await pass.deepCheck!(), { state: 'needs_setup', detail: 'Proton signed igor out.', fix: { kind: 'connect', label: 'Sign in again' } })
  // disconnecting without internet leaves nothing here either
  await pass.disconnect!()
  assert.deepEqual(sessions(), [])
  assert.equal((await pass.health()).state, 'needs_setup')
})

test('assistants hear that the owner signs in, not which command does', async () => {
  const launch = await pass.mcp!.launch()
  assert.ok(launch.transport === 'stdio')
  const fails = (e: Error) =>
    plainRunner(
      async () => {
        throw e
      },
      launch.env.PASS_OVER,
      launch.env.PASS_SIGNED_OUT,
    )(['info'])
  const theirs = (details: string) => Object.assign(new Error('Run "pass-cli login" in your terminal and retry.'), { name: 'PassCliAuthError', details })
  await assert.rejects(fails(theirs('Error: This operation requires an authenticated client')), { message: 'Proton Pass is signed out. Ask the user to sign in again on its page in igor.' })
  await assert.rejects(fails(new Error('pass-cli failed (code=1): Your session has been invalidated and …')), /Ask the user to sign in again/)
  await assert.rejects(fails(theirs('unauthorized for this vault')), { message: 'Proton Pass: unauthorized for this vault' })
  await assert.rejects(fails(new Error('no such item')), { message: 'no such item' })
})
