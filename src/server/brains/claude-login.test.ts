import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { cleanCode, parseLoginError, parseSignInUrl, parseToken, refusedMessage, SetupTokenLogin, stripTerminal } from './claude-login'

const FAKE = path.join(import.meta.dirname, 'fixtures/fake-setup-token.mjs')
const ESC = '\x1b'
const URL =
  'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=abc&code_challenge_method=S256&state=xyz'
const TOKEN = 'sk-ant-oat01-' + 'Q'.repeat(40) + '_fake-' + 'z'.repeat(40) + 'AA'

test('the sign-in link is read from the screen: plain, underlined, a hyperlink, or wrapped', () => {
  assert.equal(parseSignInUrl(`Browser didn't open? Use the URL below to sign in\n\n${URL}\n\nPaste code here if prompted > `), URL)
  assert.equal(parseSignInUrl(`${ESC}[2mBrowser didn't open?${ESC}[22m\r\n${ESC}[4m${URL}${ESC}[24m\r\n`), URL)
  // OSC 8 hyperlink: the target wins even when the visible text is shortened
  assert.equal(parseSignInUrl(`${ESC}]8;;${URL}${ESC}\\https://claude.ai/oauth/authorize?…${ESC}]8;;${ESC}\\`), URL)
  // a narrow terminal broke it over lines (Ink moves the cursor between them)
  const wrapped = `${URL.slice(0, 80)}\r\n${URL.slice(80, 160)}${ESC}[1B${ESC}[1G${URL.slice(160)}\n\nPaste code here > `
  assert.equal(parseSignInUrl(wrapped), URL)
  assert.equal(parseSignInUrl('Opening browser to sign in…'), null)
  assert.equal(parseSignInUrl('see https://example.com/oauth/authorize?x=1'), null, 'only Claude sign-in pages')
})

test('the token and errors are read after the code', () => {
  const ok = `\n${ESC}[32m✓${ESC}[39m Long-lived authentication token created\n\nYour OAuth token (valid for 1 year):\n\n${ESC}[33m${TOKEN}${ESC}[39m\n\nStore this token securely.`
  assert.equal(parseToken(ok), TOKEN)
  assert.equal(parseToken('Finishing sign-in…'), null)
  assert.equal(parseLoginError(`${ESC}[31m✗ OAuth error: Invalid code${ESC}[39m\n`), 'Invalid code')
  assert.equal(parseLoginError('Press Enter to try again, or any other key to cancel'), 'the sign-in failed')
  assert.equal(parseLoginError(`OAuth error: bad ${TOKEN}`), 'bad sk-ant-[redacted]')
  assert.equal(parseLoginError('Paste code here if prompted > '), null)
  assert.equal(stripTerminal(`a${ESC}[1mb${ESC}[22mc`), 'abc')
})

test('a link or token cut off mid-chunk is not taken until something ends it', () => {
  // the output so far ends inside the token / link, or inside the escape right after it
  assert.equal(parseToken(`token:\n\n${ESC}[33m${TOKEN.slice(0, 50)}`), null)
  assert.equal(parseToken(`${ESC}[33m${TOKEN}`), null)
  assert.equal(parseToken(`${ESC}[33m${TOKEN}${ESC}[3`), null)
  assert.equal(parseToken(`${ESC}[33m${TOKEN}${ESC}[38;`), null, 'a half escape is not read as text after the token')
  assert.equal(parseToken(`${ESC}[33m${TOKEN}${ESC}[39m`), null)
  assert.equal(parseToken(`${ESC}[33m${TOKEN}${ESC}[39m\n`), TOKEN)
  assert.equal(parseToken(`${ESC}[33m${TOKEN} `), TOKEN)
  assert.equal(parseToken(`${ESC}[33m${TOKEN}`, true), TOKEN, 'once the process is gone, the end of the output ends it')
  assert.equal(parseSignInUrl(`${ESC}[4m${URL.slice(0, 60)}`), null)
  assert.equal(parseSignInUrl(`${ESC}[4m${URL}`), null)
  assert.equal(parseSignInUrl(`${ESC}[4m${URL}${ESC}[2`), null)
  assert.equal(parseSignInUrl(`${ESC}[4m${URL}${ESC}[24m`), null)
  assert.equal(parseSignInUrl(`${ESC}[4m${URL}${ESC}[24m\n`), URL)
  assert.equal(parseSignInUrl(`see ${URL} and more`), URL)
  // a hyperlink only counts once its terminator is in
  assert.equal(parseSignInUrl(`${ESC}]8;;${URL.slice(0, 60)}`), null)
})

test('a pasted code must be one plain line', () => {
  assert.equal(cleanCode('  abc123#state_x-y  '), 'abc123#state_x-y')
  assert.equal(cleanCode(''), null)
  // half a code: the CLI would never answer
  assert.equal(cleanCode('not-a-real-code'), null)
  assert.equal(cleanCode('abc123#'), null)
  assert.equal(cleanCode('#state'), null)
  assert.equal(cleanCode('two words'), null)
  assert.equal(cleanCode('a\nb'), null)
  assert.equal(cleanCode('x\x1b[2J'), null)
  assert.equal(cleanCode('x'.repeat(3000)), null)
})

test('a refused code is explained once; other failures keep their reason', () => {
  const said = refusedMessage("That code wasn't accepted. It may be incomplete, expired, already used. Sign in again to get a new code.")
  assert.equal(said.match(/incomplete/g)?.length, 1)
  assert.match(refusedMessage('Request failed with status code 400'), /didn't accept that code/)
  assert.match(refusedMessage('Request failed with status code 503'), /couldn't finish the sign-in \(Request/)
  assert.equal(refusedMessage('Network unreachable.'), "Claude couldn't finish the sign-in (Network unreachable). Start again.")
})

test('sign-in: cancelling while the code is being checked ends it right away', async () => {
  const { login, ends } = fakeLogin('ok', { enterDelayMs: 60_000 })
  await login.start()
  const checking = assert.rejects(login.submit('abc#def'), /cancelled/)
  await login.cancel()
  await checking
  assert.deepEqual(ends, ['cancelled'])
})

function fakeLogin(mode: string, extra: Partial<ConstructorParameters<typeof SetupTokenLogin>[0]> = {}) {
  const saved: string[] = []
  const kills: number[] = []
  const ends: string[] = []
  const login = new SetupTokenLogin({
    spawn: () => spawn(process.execPath, [FAKE], { env: { ...process.env, FAKE_SETUP_MODE: mode }, stdio: ['pipe', 'pipe', 'pipe'], detached: true }),
    kill: () => void kills.push(Date.now()),
    onToken: (t) => void saved.push(t),
    onEnd: (o) => void ends.push(o),
    enterDelayMs: 50,
    ...extra,
  })
  return { login, saved, kills, ends }
}

test('sign-in: link, code, token saved; the process is stopped and nothing is kept', async () => {
  const { login, saved, kills, ends } = fakeLogin('ok')
  const l = await login.start()
  assert.match(l.url, /^https:\/\/claude\.ai\/oauth\/authorize\?code=true&client_id=/)
  // the fake writes the link (and later the token) in two pieces: only the whole one counts
  assert.match(l.url, /&state=ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV$/)
  assert.ok(Date.parse(l.expiresAt) > Date.now())
  assert.equal(login.current()?.url, l.url)
  assert.equal(await login.start(), l, 'a second start returns the one in progress')
  // refused at once, and the same link still takes the whole code
  await assert.rejects(login.submit('abc123'), /isn't the whole code/)
  assert.equal(login.current()?.url, l.url)
  await login.submit('abc123#state456')
  assert.deepEqual(saved, [TOKEN])
  assert.equal(login.current(), null)
  assert.deepEqual(ends, ['success'])
  assert.equal(kills.length, 1, 'igor-run --kill runs')
  await assert.rejects(login.submit('abc#d'), /no Claude sign-in waiting/)
})

test('sign-in: a refused code fails with the reason and ends the attempt', async () => {
  const { login, saved, ends } = fakeLogin('bad')
  await login.start()
  await assert.rejects(login.submit('abc123#state456'), /didn't accept that code\. It may be incomplete/)
  assert.deepEqual(saved, [])
  assert.deepEqual(ends, ['failed'])
  assert.equal(login.current(), null)
})

test('sign-in: no link in time, an early exit, a cancel, a code that never confirms', async () => {
  const silent = fakeLogin('silent', { urlWaitMs: 300 })
  await assert.rejects(silent.login.start(), /didn't show a sign-in link in time/)
  assert.equal(silent.kills.length, 1)

  const exits = fakeLogin('exit')
  await assert.rejects(exits.login.start(), /ended before it finished|ended before it showed a link/)

  const cancel = fakeLogin('ok')
  await cancel.login.start()
  await cancel.login.cancel()
  assert.equal(cancel.login.current(), null)
  assert.deepEqual(cancel.ends, ['cancelled'])
  assert.equal(cancel.kills.length, 1)

  // the CLI takes the code but never prints a token
  const stuck = fakeLogin('ok', { tokenWaitMs: 300, enterDelayMs: 60_000 })
  await stuck.login.start()
  await assert.rejects(stuck.login.submit('abc#def'), /didn't confirm the sign-in in time/)
  assert.deepEqual(stuck.saved, [])
})

test('sign-in: a token that cannot be saved fails the sign-in', async () => {
  const { login } = fakeLogin('ok', {
    onToken: () => {
      throw new Error('disk full')
    },
  })
  await login.start()
  await assert.rejects(login.submit('abc#def'), /couldn't be saved: disk full/)
})
