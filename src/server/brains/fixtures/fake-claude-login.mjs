#!/usr/bin/env node
// Stands in for computer/runtime/igor-claude-login in tests (the real one starts a real sign-in): prints what
// Claude Code 2.1.337 prints over plain pipes, takes a pasted code on stdin or the page's answer from the file
// $FAKE_CLAUDE/callback, and signs in by writing $FAKE_CLAUDE/account. FAKE_PORT is where the page comes back to.
// Codes: "good#…" signs in, "half#…" is asked for again, anything else is refused. FAKE_LOGIN: silent, exit, slow
// (never finishes a good code), liar (says it worked, but nobody is signed in).
import fs from 'node:fs'
import path from 'node:path'
const dir = process.env.FAKE_CLAUDE
const mode = process.env.FAKE_LOGIN ?? ''
const port = fs.existsSync(path.join(dir, 'port')) ? fs.readFileSync(path.join(dir, 'port'), 'utf8') : process.env.FAKE_PORT
// a port that was asked for once: the next one gets another
fs.rmSync(path.join(dir, 'port'), { force: true })

function finish(code) {
  if (code === 'half') return console.error("That doesn't look like the full code. Copy all of it, including the # in the middle.")
  if (code !== 'good') {
    console.error("Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.")
    process.exit(1)
  }
  if (mode === 'slow') return
  if (mode !== 'liar')
    fs.writeFileSync(
      path.join(dir, 'account'),
      JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'new@example.com', subscriptionType: 'max', loginExpiresAt: '2030-01-05T00:00:00.000Z' }),
    )
  console.log('Login successful.')
  process.exit(0)
}

if (mode === 'exit') {
  console.error('Something broke')
  process.exit(1)
}
if (mode !== 'silent') {
  process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/auth")
  await new Promise((r) => setTimeout(r, 30))
  process.stdout.write(
    `orize?z-short\nPaste code here if prompted > \nigor-open https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A${port}%2Fcallback&state=st4te\n`,
  )
}
process.stdin.setEncoding('utf8').on('data', (d) => finish(d.trim().split('#')[0]))
setInterval(() => {
  const file = path.join(dir, 'callback')
  if (!fs.existsSync(file)) return
  const url = new URL(fs.readFileSync(file, 'utf8').match(/^url = "(.*)"$/m)[1])
  fs.rmSync(file)
  finish(url.searchParams.get('state') === 'st4te' ? url.searchParams.get('code') : '')
}, 20)
