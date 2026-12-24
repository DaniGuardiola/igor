// computer/runtime/browser, run here with a stand-in for agent-browser that loses its tab when told to.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SCRIPT = path.join(import.meta.dirname, '../../../computer/runtime/browser')

const FAKE = `#!/bin/bash
echo "$* check=\${AGENT_BROWSER_NO_VERSION_CHECK:-} pin=\${AGENT_BROWSER_PIN_TAB:-}" >> "$LOG"
[ "$3" = --json ] && { echo '[]'; exit 0; }
case "$3" in
  tab) [ "$4" = new ] && { rm -f "$GONE"; echo "✓ new tab $5"; exit 0; } ;;
  *) [ -e "$GONE" ] && { echo "✗ tab_gone: bound tab is gone" >&2; exit 1; } ;;
esac
echo "✓ $3 $4"
`

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-browser-'))
  fs.writeFileSync(path.join(dir, 'agent-browser'), FAKE, { mode: 0o755 })
  const env = { PATH: `${dir}:${process.env.PATH}`, LOG: path.join(dir, 'log'), GONE: path.join(dir, 'gone'), AGENT_BROWSER_SESSION: 'bro-main' }
  const run = (...args: string[]) => {
    const r = spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 20_000 })
    return { code: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() }
  }
  const calls = () =>
    fs
      .readFileSync(env.LOG, 'utf8')
      .trim()
      .split('\n')
      .filter((l) => !l.includes('--json'))
  return { run, calls, lose: () => fs.writeFileSync(env.GONE, ''), done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('opening a page after the session’s tab was closed opens it in a new tab', () => {
  const b = setup()
  try {
    assert.deepEqual(b.run('open', 'https://example.com'), { code: 0, stdout: '✓ open https://example.com', stderr: '' })
    b.lose()
    assert.deepEqual(b.run('open', 'https://example.com/2'), { code: 0, stdout: '✓ new tab https://example.com/2', stderr: '' })
    assert.equal(b.run('snapshot').code, 0)
    assert.deepEqual(b.calls(), [
      '--cdp 9222 open https://example.com check=1 pin=1',
      '--cdp 9222 open https://example.com/2 check=1 pin=1',
      '--cdp 9222 tab new https://example.com/2 check=1 pin=1',
      '--cdp 9222 snapshot check=1 pin=1',
    ])
  } finally {
    b.done()
  }
})

test('other commands still say the tab is gone, so the agent looks again', () => {
  const b = setup()
  try {
    b.lose()
    const r = b.run('click', 'e3')
    assert.equal(r.code, 1)
    assert.match(r.stderr, /tab_gone/)
  } finally {
    b.done()
  }
})
