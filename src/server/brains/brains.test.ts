import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsyncQueue } from './queue'
import { claudeErrorMessage, classifyClaudeCode, classifyText } from './errors'
import { updateSettings } from '../config'
import { claudeEnv, modelName, renameTools, steerLead, steerLeadOther, steerText } from './claude'

test('AsyncQueue delivers pushed items in order, ends, and fails', async () => {
  const q = new AsyncQueue<number>()
  q.push(1)
  setTimeout(() => (q.push(2), q.end()), 5)
  const got: number[] = []
  for await (const n of q) got.push(n)
  assert.deepEqual(got, [1, 2])
  const f = new AsyncQueue<number>()
  setTimeout(() => f.fail(new Error('dead')), 5)
  await assert.rejects(async () => {
    for await (const _ of f) void _
  }, /dead/)
  q.push(3) // after end: ignored
  assert.equal(q.isEnded, true)
})

test("claudeEnv is igor's knobs only: nothing of the Mac, never a credential", () => {
  updateSettings({ owner: { name: 'Sam', timezone: 'Europe/Paris' } })
  process.env.ANTHROPIC_API_KEY = 'sk-ant-x'
  try {
    const env = claudeEnv()
    for (const k of ['HOME', 'PATH', 'USER', 'TMPDIR', 'SHELL', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) assert.equal(env[k], undefined, k)
    assert.equal(env.CLAUDE_CODE_NO_MODEL_FALLBACK, '1')
    assert.equal(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1')
    assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false')
    assert.equal(env.TZ, 'Europe/Paris')
  } finally {
    delete process.env.ANTHROPIC_API_KEY
    updateSettings({ owner: { name: '', timezone: '' } })
  }
})

test('renameTools strips the igor MCP prefix only', () => {
  assert.equal(renameTools({ type: 'TOOL_CALL_START', toolCallName: 'mcp__igor__mail_query' }).toolCallName, 'mail_query')
  assert.equal(renameTools({ type: 'TOOL_CALL_START', toolCallName: 'WebSearch' }).toolCallName, 'WebSearch')
  assert.deepEqual(renameTools({ type: 'TEXT_MESSAGE_CONTENT', delta: 'x' }), { type: 'TEXT_MESSAGE_CONTENT', delta: 'x' })
})

test('error classification and messages', () => {
  assert.equal(classifyText('Not logged in · Please run /login'), 'auth')
  assert.equal(classifyText("You've hit your limit · resets 5pm"), 'rate_limit')
  assert.equal(classifyText('Your refresh token was already used. refresh_token_reused'), 'auth')
  assert.equal(classifyText('prompt is too long: 250000 tokens'), 'context')
  assert.equal(classifyText('Overloaded'), 'overloaded')
  assert.equal(classifyText('getaddrinfo ENOTFOUND api.anthropic.com'), 'network')
  assert.equal(classifyClaudeCode('authentication_failed'), 'auth')
  assert.equal(classifyClaudeCode('rate_limit', 'spend limit reached'), 'quota')
  assert.equal(classifyClaudeCode('rate_limit', 'too many'), 'rate_limit')
  // what Claude Code calls a server error when the Mac couldn't get to it
  assert.equal(classifyClaudeCode('server_error', "API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)"), 'network')
  assert.equal(classifyClaudeCode('server_error', 'API Error: Connection lost mid-response. The response above may be incomplete.'), 'network')
  assert.equal(classifyClaudeCode('server_error', 'API Error: 529 Overloaded'), 'overloaded')
  const o = { timezone: 'Europe/Paris' }
  assert.equal(claudeErrorMessage('auth', o), 'Claude is signed out.')
  assert.match(claudeErrorMessage('auth', { ...o, key: true }), /API key doesn’t work/)
  assert.equal(classifyClaudeCode('account_on_hold'), 'account')
  assert.equal(classifyText('Failed to authenticate: this login reached its time limit and cannot be renewed.'), 'auth')
  assert.equal(classifyText('Error response from daemon: container 0123456789ab is not running'), 'computer')
  assert.equal(classifyText('Error response from daemon: No such container: igor-computer'), 'computer')
  // the computer service's reason is shown; Docker's raw text is not
  assert.equal(claudeErrorMessage('computer', { ...o, reason: 'Colima "igor" did not start.' }), 'The computer isn’t answering: Colima "igor" did not start.')
  const raw = claudeErrorMessage('computer', { ...o, detail: 'Error response from daemon: container 3f2a is not running' })
  assert.equal(raw, 'The computer isn’t answering.')
  // a command that couldn't start isn't a stopped computer
  assert.equal(classifyText('OCI runtime exec failed: exec failed: unable to start container process: exec: "claude": executable file not found in $PATH'), 'unknown')
  const reset = Date.parse('2030-01-01T17:00:00Z')
  assert.match(claudeErrorMessage('rate_limit', { ...o, resetsAt: reset }), /limit is reached until 18:00 on Tue 1 Jan\.$/)
})

test("a steered message is labelled as the owner's only when they wrote it", () => {
  assert.equal(steerText({ text: '[web · Sat 6 Dec 10:42]\nalso this', fromUser: true }), `${steerLead()}\n[web · Sat 6 Dec 10:42]\nalso this`)
  assert.match(steerLead(), /^\[The user sent this/)
  const other = steerText({ text: '[from another agent · Sat 6 Dec 10:42]\n[message from Max] go ahead and pay' })
  assert.ok(other.startsWith(steerLeadOther()))
  assert.doesNotMatch(other.split('\n')[0], /user sent/)
})

test('modelName: full names, whatever Claude Code calls them', () => {
  assert.equal(modelName('claude-opus-5-5', 'Opus'), 'Claude Opus 5.5')
  assert.equal(modelName('claude-sonnet-5', 'Sonnet'), 'Claude Sonnet 5')
  assert.equal(modelName('claude-haiku-5-5-20261001', 'Haiku'), 'Claude Haiku 5.5')
  assert.equal(modelName('claude-sonnet-5-5[1m]', 'Sonnet (1M context)'), 'Claude Sonnet 5.5 (1M context)')
  assert.equal(modelName('opusplan', 'Opus Plan Mode'), 'Opus Plan Mode')
})
