// Connecting Proton Calendar, with a proton-cal that is a small script and nobody at Proton.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import type { FlowStep } from '@shared/types'
import { Flow } from '@server/flow'
import { calendar } from '.'
import { connectorDir } from '@server/connectors/common'

const dir = connectorDir('calendar')
const runtime = path.join(dir, 'runtime')
// what it prints is what 0.1.3 does (the messages after "Error:" shortened)
const FAKE = `#!/bin/sh
here=$(/usr/bin/dirname "$0")
. "$here/mode"
s="$PROTON_CAL_CONFIG_DIR/session.json"
echo "$1 $(/bin/cat "$s" 2>/dev/null)" >> "$here/calls"
no() { echo "Error: $1" >&2; exit 1; }
case "$1" in
login)
  printf 'Proton username/email: ' >&2; read -r user
  printf 'warning: stdin is not a terminal; input will be echoed\\nPassword: ' >&2; read -r password
  if [ -n "$CAPTCHA" ]; then
    printf 'CAPTCHA verification required. Opening your browser.\\nBackup URL: https://verify.proton.me/?methods=captcha&token=t%%2B1\\nPress Enter after completing the CAPTCHA: ' >&2; read -r enter
  fi
  [ "$password" = "pass word" ] || no 'login failed: 422 POST https://x/auth/v4: Incorrect login credentials. (Code=8002, Status=422)'
  if [ -n "$KEY" ]; then no 'this account requires FIDO2 two-factor authentication, which proton-cal does not support'; fi
  if [ -n "$CODE" ]; then
    printf '2FA code: ' >&2; read -r code
    [ "$code" = "$CODE" ] || no '2FA verification failed: 422 POST https://x/auth/v4/2fa: Incorrect code (Code=8002, Status=422)'
  fi
  echo '{"uid":"half"}' > "$s"
  if [ -n "$MAILBOX" ]; then
    printf 'warning: stdin is not a terminal; input will be echoed\\nMailbox password: ' >&2; read -r mailbox
    [ "$mailbox" = "$MAILBOX" ] || no 'verifying key unlock (wrong mailbox password?): not able to unlock any key'
  fi
  printf '{"uid":"%s","salted_key_pass":"k"}\\n' "$user" > "$s"
  echo 'Logged in successfully.';;
calendars)
  [ -z "$NET" ] || no "listing calendars: $NET"
  echo '[{"id":"h","type":2,"email":"holidays@example.com"},{"id":"a","type":0,"is_default":true,"email":"sam@example.com"},{"id":"b","type":0,"email":"alias@example.com"}]';;
events) [ -z "$CLOSED" ] || no 'unlocking calendar keys'; echo '[]';;
logout) /bin/rm -f "$s";;
esac
`
const mode = (m: Record<string, string>) =>
  fs.writeFileSync(
    path.join(runtime, 'mode'),
    Object.entries(m)
      .map(([k, v]) => `${k}='${v}'\n`)
      .join(''),
  )
const calls = () => fs.readFileSync(path.join(runtime, 'calls'), 'utf8').trim().split('\n')
const sessions = () => fs.readdirSync(dir).filter((f) => f.startsWith('session'))
async function eventually(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25))
  assert.ok(check())
}

/** answers each question with the next of `answers`; 'stop' cancels */
async function connect(answers: (Record<string, string> | 'stop')[]) {
  const asked: FlowStep[] = []
  let n = 0
  const flow: Flow = new Flow(0, () => {
    const s = flow.step!
    if (s.n === n) return
    n = s.n
    if (s.kind !== 'ask') return
    asked.push(s)
    setTimeout(() => {
      const a = answers.shift()
      if (!a || a === 'stop') flow.stop()
      else assert.ok(flow.answer(s.n, a))
    })
  })
  const result = await calendar.connect!(flow).catch((e: Error) => e.message)
  return { result, asked }
}
const ME = { user: 'sam@example.com', password: 'pass word' }

beforeEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(runtime, { recursive: true })
  fs.writeFileSync(path.join(runtime, 'proton-cal-0.1.3'), FAKE, { mode: 0o700 })
  mode({})
})

test('signing in asks for no more than it needs, and ends with whose calendars they are', async () => {
  const c = await connect([ME])
  assert.deepEqual(c.result, { account: 'sam@example.com', extra: '3 calendars' })
  assert.equal(c.asked.length, 1)
  assert.deepEqual([c.asked[0].title, c.asked[0].detail], ['Sign in to Proton', 'Your password isn’t saved.'])
  assert.deepEqual(await calendar.health(), { state: 'ready', detail: null })
  assert.ok(calls().some((l) => l.startsWith('events')))
})

test('whatever Proton wants comes one at a time, and a wrong answer doesn’t mean typing everything again', async () => {
  mode({ CAPTCHA: '1', CODE: '123456', MAILBOX: 'box' })
  const done = { choice: 'done' }
  const c = await connect([{ ...ME, password: 'nope' }, done, ME, done, { code: '1' }, done, { code: '123456' }, { password: 'x' }, done, { code: '123456' }, { password: 'box' }])
  assert.deepEqual(c.result, { account: 'sam@example.com', extra: '3 calendars' })
  const human = 'Show Proton you’re human'
  const code = 'Code from your authenticator app'
  assert.deepEqual(
    c.asked.map((s) => [s.title, s.error]),
    [
      ['Sign in to Proton', null],
      [human, null],
      ['Sign in to Proton', 'That email or password isn’t right.'],
      [human, null],
      [code, null],
      [human, 'That code didn’t work. Try the next one.'],
      [code, null],
      ['Your second password', null],
      [human, 'That second password isn’t right.'],
      [code, null],
      ['Your second password', null],
    ],
  )
  assert.equal(c.asked[2].fields[0].value, 'sam@example.com')
  assert.equal(c.asked[2].fields[1].value, undefined)
  assert.deepEqual(c.asked[1].action, { label: 'Open the check', url: 'https://verify.proton.me/?methods=captcha&token=t%2B1' })
  await eventually(() => sessions().length === 1)
  assert.ok(calls().includes('logout {"uid":"half"}'), 'one that stopped half way is ended at Proton')
})

test('what doesn’t work out leaves the sign-in in use alone', async () => {
  await connect([ME])
  mode({ CODE: '123456' })
  assert.equal((await connect([{ ...ME, user: 'alex' }, 'stop'])).result, 'Stopped.')
  mode({ KEY: '1' })
  assert.match(String((await connect([ME])).result), /needs a security key, which doesn’t work here/)
  mode({ CLOSED: '1' })
  assert.match(String((await connect([{ ...ME, user: 'alex' }])).result), /your calendars didn’t open/)
  await eventually(() => sessions().length === 1)
  mode({})
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'session/session.json'), 'utf8')).uid, 'sam@example.com')

  await connect([{ ...ME, user: 'alex' }])
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'session/session.json'), 'utf8')).uid, 'alex')
  await eventually(() => sessions().length === 1)
  assert.ok(calls().some((l) => l.startsWith('logout') && l.includes('"sam@example.com"')))
  await calendar.disconnect!()
  assert.deepEqual(sessions(), [])
})

test('no internet isn’t signed out; being signed out stays known', async () => {
  await connect([ME])
  assert.deepEqual((await calendar.deepCheck!()).linked, { account: 'sam@example.com', extra: '3 calendars' })
  for (const net of ['dial tcp: connection refused', 'session refresh failed: refresh response unavailable (run `proton-cal login`): EOF']) {
    mode({ NET: net })
    assert.deepEqual(await calendar.deepCheck!(), { state: 'error', detail: 'Can’t reach Proton right now.' })
  }
  assert.equal((await calendar.health()).state, 'ready')
  mode({ NET: 'session refresh failed: refresh token rejected (run `proton-cal login`): code=10013' })
  const out = { state: 'needs_setup', detail: 'Proton signed igor out.', fix: { kind: 'connect', label: 'Sign in again' } }
  assert.deepEqual(await calendar.deepCheck!(), out)
  assert.deepEqual(await calendar.health(), out)
})

test('assistants hear that the owner signs in, not which command does', async () => {
  await connect([ME])
  const heard = async (text: string) => {
    const r = await calendar.mcp!.transform!.list_events({ content: [{ type: 'text', text }], isError: true })
    return r.content[0].type === 'text' && r.content[0].text
  }
  assert.equal(await heard('no such calendar'), 'no such calendar')
  assert.equal(await heard('refresh response unavailable (run `proton-cal login`): EOF'), 'Can’t reach Proton right now. Try again in a moment.')
  assert.equal(await heard('not logged in; run `proton-cal login` first'), 'Proton Calendar is signed out. Ask the user to sign in again on its page in igor.')
  assert.equal((await calendar.health()).state, 'needs_setup')
})
