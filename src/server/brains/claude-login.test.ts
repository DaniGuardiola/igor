import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { AuthLogin, cleanCode, parseLinks, type AuthLoginOptions } from './claude-login'

const FAKE = path.join(import.meta.dirname, 'fixtures/fake-claude-login.mjs')
const ME = { kind: 'subscription', label: 'sam@example.com', plan: 'Max', endsAt: null } as const
const DONE = 'https://platform.claude.com/oauth/code/success?app=claude-code'

async function hold(port = 0) {
  const server = net.createServer()
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  return { port: (server.address() as net.AddressInfo).port, free: () => new Promise((r) => server.close(r)) }
}

async function fake(mode = '', extra: Partial<AuthLoginOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-claude-login-'))
  const held = await hold()
  await held.free()
  const seen = { signedIn: 0, failed: 0, runs: 0, kills: 0, delivered: 0 }
  const login = new AuthLogin({
    spawn: async () => {
      seen.runs++
      return {
        child: spawn(process.execPath, [FAKE], { env: { ...process.env, FAKE_CLAUDE: dir, FAKE_LOGIN: mode, FAKE_PORT: String(held.port) }, stdio: ['pipe', 'pipe', 'pipe'], detached: true }),
        kill: async () => seen.kills++,
        deliver: async (port, code, state) => {
          seen.delivered++
          fs.writeFileSync(path.join(dir, 'new'), `url = "http://127.0.0.1:${port}/callback?${new URLSearchParams({ code, state })}"\n`)
          fs.renameSync(path.join(dir, 'new'), path.join(dir, 'callback'))
          return code === 'good' ? { status: 302, location: DONE } : { status: 200, location: '' }
        },
      }
    },
    confirm: async () => (fs.existsSync(path.join(dir, 'account')) ? ME : null),
    onSignedIn: () => void seen.signedIn++,
    onChange: () => {},
    onFailed: () => void seen.failed++,
    ...extra,
  })
  return { login, seen, dir, back: (query: string, host = '127.0.0.1') => fetch(`http://${host}:${held.port}/callback${query}`, { redirect: 'manual' }) }
}

async function until(cond: () => boolean) {
  for (const t0 = Date.now(); !cond();) {
    if (Date.now() - t0 > 10_000) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

test('the links: whole lines only, and only to Claude', () => {
  const opened = (u: string, back = 'http%3A%2F%2Flocalhost%3A4711%2Fcallback') => `visit:\nhttps://claude.ai/oauth/authorize?z-a\nPaste > \nigor-open ${u}?redirect_uri=${back}&state=s\n`
  const links = parseLinks(opened('https://claude.com/cai/oauth/authorize'))
  assert.equal(links?.elsewhere, 'https://claude.ai/oauth/authorize?z-a')
  assert.equal(links?.port, 4711)
  assert.equal(links?.state, 's')
  assert.equal(parseLinks(opened('https://claude.com/cai/oauth/authorize').slice(0, -1)), null, 'the rest of the line may still come')
  assert.equal(parseLinks(opened('https://notclaude.com/x')), null)
  assert.equal(parseLinks(opened('http://claude.com/x')), null)
  assert.equal(parseLinks(opened('https://claude.com/x', 'nowhere')), null)
})

test('a pasted code has both parts', () => {
  assert.equal(cleanCode(' abc1\n23#sta_te-x '), 'abc123#sta_te-x')
  assert.equal(cleanCode('https://platform.claude.com/oauth/code/callback?code=abc&state=def'), 'abc#def')
  for (const half of ['', 'abc', 'abc#', '#def', 'a#b#c', 'https://platform.claude.com/oauth/code/callback?code=abc', 'x'.repeat(3000) + '#y']) assert.equal(cleanCode(half), null, half.slice(0, 40))
})

test('on this machine: the page comes back by itself, and only the right answer goes through, once', async () => {
  const { login, seen, back } = await fake()
  const p = await login.start()
  assert.equal(p.state, 'waiting')
  assert.match(p.here, /^https:\/\/claude\.com\/cai\//)
  assert.equal(p.elsewhere, 'https://claude.ai/oauth/authorize?z-short')
  assert.deepEqual(await login.start(), p, 'starting again goes on with it')
  assert.equal(seen.runs, 1)

  assert.equal((await back('?code=good&state=wrong')).status, 400)
  assert.equal((await back('?state=st4te')).status, 400)
  assert.equal((await back('/other?code=good&state=st4te')).status, 404)
  assert.equal(seen.delivered, 0)
  const answers = await Promise.all([back('?code=good&state=st4te', '[::1]'), back('?code=good&state=st4te')])
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 302])
  assert.equal(answers.find((r) => r.status === 302)!.headers.get('location'), DONE)
  await until(() => !login.busy())
  assert.equal(seen.delivered, 1)
  assert.equal(seen.signedIn, 1)
  assert.equal(login.current(), null)
  assert.equal(seen.failed, 0)
  await assert.rejects(back('?code=good&state=st4te'), 'nothing listens anymore')
})

test('elsewhere: half a code keeps the sign-in, the whole one finishes it', async () => {
  const { login, seen } = await fake()
  await login.start()
  await assert.rejects(login.submit('good'), /isn’t the whole code/)
  await assert.rejects(login.submit('half#st4te'), /isn’t the whole code/, 'Claude Code noticed it')
  assert.equal(login.current()?.state, 'waiting')
  const done = login.submit('good#st4te')
  assert.equal(login.current()?.state, 'finishing')
  await done
  assert.equal(login.current(), null)
  assert.equal(seen.failed, 0)
  await assert.rejects(login.submit('good#st4te'), /is over/)
})

test('the page that should have come back didn’t load: its address does, too', async () => {
  const { login, seen } = await fake()
  const { port } = new URL(new URL((await login.start()).here).searchParams.get('redirect_uri')!)
  await assert.rejects(login.submit(`http://localhost:${port}/callback?code=good&state=other`), /isn’t the whole code/)
  await login.submit(` localhost:${port}/callback?code=good\n&state=st4te `)
  assert.deepEqual([seen.delivered, seen.signedIn, login.current()], [1, 1, null])
})

test('a failed one says why until somebody starts or cancels', async () => {
  const refused = await fake()
  await refused.login.start()
  await assert.rejects(refused.login.submit('bad#st4te'), /didn’t take that code/)
  assert.equal(refused.login.current()?.state, 'failed')
  assert.match(refused.login.current()?.error ?? '', /didn’t take that code/)
  await until(() => refused.seen.failed === 1)
  assert.equal((await refused.login.start()).state, 'waiting')
  await refused.login.cancel()
  assert.equal(refused.login.current(), null)
  assert.equal(refused.seen.kills, 1)

  const no = await fake()
  await no.login.start()
  await no.back('?error=access_denied&state=st4te')
  assert.equal(no.login.current()?.error, 'You said no on Claude’s page.')
  assert.equal(no.seen.delivered, 0)

  // Claude Code says it worked, its status doesn't
  const liar = await fake('liar')
  await liar.login.start()
  await assert.rejects(liar.login.submit('good#st4te'), /didn’t finish/)

  const slow = await fake('slow', { finishWaitMs: 200 })
  await slow.login.start()
  await assert.rejects(slow.login.submit('good#st4te'), /didn’t finish/)

  const late = await fake('', { timeoutMs: 100 })
  await late.login.start()
  await until(() => late.login.current()?.state === 'failed')
  assert.match(late.login.current()!.error!, /took too long/)
})

test('no links, or cancelled before they came', async () => {
  const silent = await fake('silent', { linksWaitMs: 200 })
  await assert.rejects(silent.login.start(), /didn’t start/)
  assert.equal(silent.seen.kills, 1)
  await assert.rejects((await fake('exit')).login.start(), /didn’t start/)

  const early = await fake('silent')
  const starting = assert.rejects(early.login.start(), /cancelled/)
  await early.login.cancel()
  await starting
  assert.equal(early.login.busy(), false)

  const stopped = await fake('silent')
  stopped.login.start().catch(() => {})
  await stopped.login.stop()
  assert.deepEqual([stopped.seen.runs, stopped.seen.kills], [1, 1])
})

test('cancelled while its account is looked up: whoever signed in isn’t taken anymore', async () => {
  let answer: (() => void) | undefined
  const { login, seen } = await fake('', { confirm: () => new Promise((r) => (answer = () => r(ME))) })
  await login.start()
  const pasted = assert.rejects(login.submit('good#st4te'), /cancelled/)
  await until(() => !!answer)
  await login.cancel()
  answer!()
  await pasted
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([seen.signedIn, seen.failed, login.current()], [0, 1, null])
})

test('a port that is taken here: another try gets another one', async () => {
  const { login, seen, dir } = await fake()
  const other = await hold()
  fs.writeFileSync(path.join(dir, 'port'), String(other.port))
  const p = await login.start()
  assert.equal(seen.runs, 2)
  assert.ok(!p.here.includes(String(other.port)))
  await login.cancel()
  await other.free()
})
