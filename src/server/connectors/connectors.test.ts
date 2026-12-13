import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectOf, fillApproval, fillLine, mcpRegistryTimeout, nativeTimeouts, trimDescription, withDeadline } from './connectors'
import { Manifest } from '@shared/plugin'
import { Flow } from '../flow'
import type { McpSpec } from './common'
import { driveTools } from '../../../plugins/drive'
import { findhub } from '../../../plugins/findhub'

test('what a tool does: the manifest, else what its server says, and what nobody looked at asks', () => {
  const plugin = {
    manifest: Manifest.parse({ id: 'x', version: '1.0.0', api: 1, name: 'X', about: 'X.', category: 'other', builtin: true, tools: { list: 'read', send: { effect: 'external' }, wipe: 'off' } }),
  }
  assert.equal(effectOf(plugin, { name: 'list', annotations: { destructiveHint: true } }), 'read')
  assert.equal(effectOf(plugin, { name: 'send', annotations: { readOnlyHint: true } }), 'external')
  assert.equal(effectOf(plugin, { name: 'wipe' }), 'off')
  assert.equal(effectOf(plugin, { name: 'peek', annotations: { readOnlyHint: true } }), 'read')
  assert.equal(effectOf(plugin, { name: 'add', annotations: { destructiveHint: false } }), 'external')
  assert.equal(effectOf(plugin, { name: 'mystery' }), 'destructive')
  assert.equal(effectOf(plugin, { name: 'constructor' }), 'destructive')

  const own = { manifest: null }
  assert.equal(effectOf(own, { name: 'peek', annotations: { readOnlyHint: true } }), 'read')
  assert.equal(effectOf(own, { name: 'nuke', annotations: { destructiveHint: true } }), 'destructive')
  assert.equal(effectOf(own, { name: 'mystery' }), 'external')
})

test('the line of an approval card takes the arguments as they are', () => {
  assert.equal(fillLine('Comment: {body}', { body: 'So {other}\nand  more', other: 'no' }), 'Comment: So {other} and more')
  assert.equal(fillLine('To {to}: {n}, {gone}, {constructor}', { to: ['Ana', 'Bo'], n: 0 }), 'To Ana, Bo: 0, …, …')
  assert.equal(fillLine('{body}', { body: 'x'.repeat(500) }).length, 120)
  assert.equal(fillLine('Ring a tracker', null), 'Ring a tracker')
})

test('trimDescription cuts at a sentence', () => {
  const long = `${'Word '.repeat(200)}. ${'More text here. '.repeat(100)}`
  const out = trimDescription(long, 1500)
  assert.ok(out.length <= 1500)
  assert.ok(out.endsWith('.') || out.endsWith('…'))
  assert.equal(trimDescription('short  one'), 'short one')
})

test('fillApproval answers the allow option, refuses free-text forms', () => {
  assert.deepEqual(fillApproval({ type: 'object', properties: { decision: { type: 'string', enum: ['Allow once', 'Deny'] } }, required: ['decision'] }), { decision: 'Allow once' })
  assert.deepEqual(fillApproval({ type: 'object', properties: { decision: { type: 'string', enum: ['Deny', 'Allow'] } } }), { decision: 'Allow' })
  assert.deepEqual(fillApproval({ type: 'object', properties: { ok: { type: 'boolean' } } }), { ok: true })
  assert.equal(fillApproval({ type: 'object', properties: { password: { type: 'string' } }, required: ['password'] }), null)
  assert.equal(fillApproval({ type: 'object', properties: { d: { type: 'string', enum: ['No', 'Cancel'] } } }), null)
  assert.deepEqual(fillApproval(undefined), {})
})

test('what igor can’t sign in to itself shows up, and connects, only with what was linked elsewhere', async () => {
  assert.equal(findhub.available!(), false)
  await assert.rejects(findhub.connect!(new Flow(0, () => {})), /isn’t signed in to Google/)
})

test('withDeadline: result, timeout, abort, thrown errors', async () => {
  const ok = { content: [{ type: 'text' as const, text: 'ok' }] }
  const never = new Promise<typeof ok>(() => {})
  assert.deepEqual(await withDeadline('X', Promise.resolve(ok), new AbortController().signal), ok)
  assert.match(((await withDeadline('Mail', never, new AbortController().signal, 30)).content[0] as { text: string }).text, /Mail took longer/)
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 10)
  assert.equal(((await withDeadline('X', never, ac.signal)).content[0] as { text: string }).text, 'Stopped.')
  const thrown = await withDeadline('X', Promise.reject(new Error('boom')), new AbortController().signal)
  assert.equal(thrown.isError, true)
})

test('connector tools get a registry timeout at least their own deadline', () => {
  const spec: McpSpec = { launch: () => ({}) as never }
  assert.ok(mcpRegistryTimeout(spec) > 120_000, 'above the MCP request deadline')
  assert.ok(mcpRegistryTimeout({ ...spec, timeoutMs: 600_000 }) > 600_000)
  const def = nativeTimeouts({})
  assert.equal(def.deadline, 240_000)
  assert.ok(def.registry > def.deadline)
  const tools = driveTools()
  for (const name of ['upload', 'download']) {
    const t = nativeTimeouts(tools.find((x) => x.name === name)!)
    assert.ok(t.deadline >= 30 * 60_000, `${name} may take long`)
    assert.ok(t.registry > t.deadline)
  }
  assert.equal(tools.find((x) => x.name === 'list')!.timeoutMs, undefined)
})
