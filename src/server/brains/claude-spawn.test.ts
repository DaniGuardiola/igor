import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settings, updateSettings } from '../config'
import { execCommand, IGOR_RUN } from '../computer/docker'
import { appendStderr, CLAUDE_IN_COMPUTER, claudeExec, claudeSessionName, containerEnv, KEY_ENV, redactTokens, STDERR_KEEP, stderrText } from './claude-spawn'

const KEY = 'sk-ant-api03-SECRETSECRETSECRETSECRET-abc_def'

test('Claude runs under igor-run with only its flags; an API key goes by name', () => {
  const sdk = {
    command: CLAUDE_IN_COMPUTER,
    args: ['--output-format', 'stream-json', '--model=claude-haiku-5-5'],
    env: {
      HOME: '/Users/sam',
      PATH: '/usr/bin',
      USER: 'sam',
      TMPDIR: '/var/folders/x',
      SHELL: '/bin/zsh',
      CLAUDE_CONFIG_DIR: '/Users/sam/.claude',
      ANTHROPIC_API_KEY: 'sk-ant-api-x',
      ANTHROPIC_BASE_URL: 'https://example.com',
      CLAUDE_CODE_OAUTH_TOKEN: 'host-token',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
      CLAUDE_CODE_NO_MODEL_FALLBACK: '1',
      TZ: 'UTC',
      UNSET: undefined,
    },
  }
  const plan = claudeExec(sdk, { session: 'claude-t1-abc123', cwd: '/config/workspace/max', key: KEY, tz: 'Europe/Paris', browserSession: 'max' })
  assert.deepEqual(plan.argv, [IGOR_RUN, 'claude-t1-abc123', 'claude', '--output-format', 'stream-json', '--model=claude-haiku-5-5'])
  assert.equal(plan.cwd, '/config/workspace/max')
  // the computer's own paths, never the Mac's
  assert.equal(plan.env.HOME, '/config')
  assert.equal(plan.env.USER, 'abc')
  assert.equal(plan.env.CLAUDE_CONFIG_DIR, '/config/.claude')
  assert.equal(plan.env.DISPLAY, ':1')
  assert.equal(plan.env.AGENT_BROWSER_SESSION, 'max')
  assert.equal(plan.env.TZ, 'Europe/Paris')
  for (const k of ['PATH', 'TMPDIR', 'SHELL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'UNSET']) assert.equal(k in plan.env, false, k)
  // igor's and the SDK's knobs pass
  assert.equal(plan.env.CLAUDE_CODE_ENTRYPOINT, 'sdk-ts')
  assert.equal(plan.env.CLAUDE_CODE_NO_MODEL_FALLBACK, '1')
  assert.deepEqual(plan.secretEnv, { [KEY_ENV]: KEY })
  assert.ok(!JSON.stringify(plan.argv).includes('host-token'))

  // a script path the SDK may put first is dropped; no key = no secret
  const js = claudeExec({ command: 'node', args: ['/x/cli.js', '--verbose'], env: {} }, { session: 's', cwd: '/c', key: null, tz: 'UTC', browserSession: 'b' })
  assert.deepEqual(js.argv.slice(2), ['claude', '--verbose'])
  assert.deepEqual(js.secretEnv, {})
})

test('the docker command carries the key as a bare -e NAME, its value only in the CLI environment', () => {
  updateSettings({ computer: { ...settings().computer, container: 'igor-test-box', dockerContext: 'colima-test' } })
  const plan = claudeExec({ command: CLAUDE_IN_COMPUTER, args: ['--verbose'], env: {} }, { session: 'claude-x-1', cwd: '/config/workspace/a', key: KEY, tz: 'UTC', browserSession: 'a' })
  const c = execCommand(plan.argv, { cwd: plan.cwd, env: plan.env, secretEnv: plan.secretEnv, interactive: true })
  assert.deepEqual(c.args.slice(0, 9), ['--context', 'colima-test', 'exec', '-i', '-u', 'abc', '-w', '/config/workspace/a', '-e'])
  assert.ok(!c.args.some((a) => a.includes(KEY)), 'the key never appears in argv')
  const i = c.args.indexOf(KEY_ENV)
  assert.ok(i > 0 && c.args[i - 1] === '-e', 'bare -e ANTHROPIC_API_KEY')
  assert.deepEqual(c.env, { [KEY_ENV]: KEY })
  assert.deepEqual(c.args.slice(c.args.indexOf('igor-test-box')), ['igor-test-box', IGOR_RUN, 'claude-x-1', 'claude', '--verbose'])
  // a variable given both ways goes by name only
  const both = execCommand(['true'], { env: { [KEY_ENV]: 'plain' }, secretEnv: { [KEY_ENV]: KEY } })
  assert.ok(!both.args.some((a) => a.includes('plain') || a.includes(KEY)))
})

test('session names are igor-run-safe and unique per process', () => {
  const a = claudeSessionName('thread/with spaces:and-more-0123456789-0123456789-0123456789')
  const b = claudeSessionName('thread/with spaces:and-more-0123456789-0123456789-0123456789')
  assert.match(a, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
  assert.notEqual(a, b)
  assert.equal(claudeSessionName('', 'abc'), 'claude-thread-abc')
})

test('containerEnv and redactTokens', () => {
  assert.equal(containerEnv({ LOGNAME: 'sam' }, { tz: 'UTC', browserSession: 's' }).LOGNAME, 'abc')
  assert.equal(redactTokens(`oops ${KEY} there`), 'oops sk-ant-[redacted] there')
  assert.equal(redactTokens('value=abcdefgh12345 ok', 'abcdefgh12345'), 'value=[redacted] ok')
})

test('a stderr tail never shows a token, even split over chunks or cut by the window', () => {
  const tok = 'sk-ant-oat01-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef'
  let raw = ''
  raw = appendStderr(raw, 'err: ' + tok.slice(0, 20))
  raw = appendStderr(raw, tok.slice(20) + ' end')
  assert.equal(stderrText(raw, tok), 'err: sk-ant-[redacted] end')
  assert.ok(!stderrText(raw).includes('HIJKLMNOP'), 'the sk-ant- rule alone catches it whole')
  // the window's start falls inside a token: that piece is dropped with the margin
  raw = appendStderr('', 'x'.repeat(10) + tok + 'y'.repeat(STDERR_KEEP + 512 - 30))
  const shown = stderrText(raw, tok)
  assert.ok(!shown.includes(tok.slice(-25)))
  assert.ok(shown.length <= STDERR_KEEP)
})
