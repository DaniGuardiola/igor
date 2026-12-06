#!/usr/bin/env node
// Stands in for `claude setup-token` in tests (the real one starts a real sign-in). Prints what the
// CLI's sign-in screen prints (Ink: colours, cursor moves, an underlined link), waits for a pasted
// code and an Enter, then prints a made-up token. FAKE_SETUP_MODE: ok (default), bad, silent, exit.
// The link and the token each go out in two writes split mid-string (and mid-escape), a moment
// apart, the way a pty can deliver them: igor must not take the first half for the whole.
const mode = process.env.FAKE_SETUP_MODE || 'ok'
const ESC = '\x1b'
const url =
  'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code' +
  '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference' +
  '&code_challenge=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE&code_challenge_method=S256&state=ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV'
const token = 'sk-ant-oat01-' + 'Q'.repeat(40) + '_fake-' + 'z'.repeat(40) + 'AA'
const w = (s) => process.stdout.write(s)
const pause = () => new Promise((r) => setTimeout(r, 40))

if (mode === 'silent') setInterval(() => {}, 1000)
else if (mode === 'exit') {
  w(`${ESC}[31mError: something broke before the link${ESC}[39m\n`)
  process.exit(1)
} else {
  w(`${ESC}[?25l${ESC}[2K${ESC}[1G${ESC}[1mWelcome to Claude Code${ESC}[22m\n\n`)
  w(`${ESC}[2K${ESC}[1GOpening browser to sign in with your Claude account…\n`)
  // Ink re-renders: erase the previous frame, draw the next one
  w(`${ESC}[2K${ESC}[1A${ESC}[2K${ESC}[1G`)
  w(`${ESC}[2mBrowser didn't open? Use the URL below to sign in${ESC}[22m\n\n`)
  w(`${ESC}[4m${url.slice(0, 120)}`)
  await pause()
  w(`${url.slice(120)}${ESC}[2`)
  await pause()
  w(`4m\n\n`)
  w(`Paste code here if prompted > `)
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (d) => {
    buf += d
    if (!/[\r\n]/.test(buf)) {
      w('*'.repeat(d.replace(/[\r\n]/g, '').length))
      return
    }
    const code = buf.split(/[\r\n]/)[0].trim()
    w(`\n${ESC}[2K${ESC}[1GFinishing sign-in…\n`)
    setTimeout(async () => {
      if (mode === 'bad' || !code.includes('#')) {
        w(`${ESC}[31m✗ OAuth error: Invalid code${ESC}[39m\n${ESC}[2mPress Enter to try again, or any other key to cancel${ESC}[22m\n`)
        return
      }
      w(`\n${ESC}[32m✓${ESC}[39m Long-lived authentication token created\n\n`)
      w(`Your OAuth token (valid for 1 year):\n\n${ESC}[33m${token.slice(0, 50)}`)
      await pause()
      w(`${token.slice(50)}${ESC}[3`)
      await pause()
      w(`9m\n\n`)
      w(`${ESC}[2mStore this token securely. You won't be able to see it again.${ESC}[22m\n`)
      w(`${ESC}[2mUse this token by setting: export CLAUDE_CODE_OAUTH_TOKEN=<token>${ESC}[22m\n`)
      setTimeout(() => process.exit(0), 300)
    }, 150)
  })
}
