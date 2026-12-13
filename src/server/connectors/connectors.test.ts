import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { bank, Banking, BankError, jwt, Store } from './bank'
import { effectOf, fillApproval, fillLine, mcpRegistryTimeout, nativeTimeouts, trimDescription, withDeadline } from './connectors'
import { Manifest } from '@shared/plugin'
import { Flow } from '../flow'
import { connectorDir, type McpSpec } from './common'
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

test('bank: jwt signs with RS256; client maps errors without leaking bodies', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const app = { id: 'app-1', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
  const token = jwt(app, Date.parse('2026-12-06T10:00:00Z'))
  const [h, b] = token
    .split('.')
    .slice(0, 2)
    .map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()))
  assert.equal(h.alg, 'RS256')
  assert.equal(h.kid, 'app-1')
  assert.equal(b.aud, 'api.enablebanking.com')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-bank-'))
  const store = new Store(dir)
  const bankId = '0b3c1a4e-0000-4000-8000-000000000000'
  await store.update((d) => {
    d.app = app
    d.banks = [{ id: bankId, aspsp: { name: 'Example Bank', country: 'FI' }, sessionId: 's1', accounts: [{ uid: 'acc1', currency: 'EUR' }], expiresAt: '2099-01-01T00:00:00Z' }]
  })
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600)
  const respond =
    (status: number, body: unknown, headers: Record<string, string> = {}) =>
    async () =>
      new Response(JSON.stringify(body), { status, headers })

  const ok = new Banking(store, respond(200, { balances: [{ balance_amount: { amount: '1.00', currency: 'EUR' } }] }) as typeof fetch)
  assert.equal((await ok.balances(bankId, 'acc1')).balances.length, 1)
  assert.equal((await ok.banks()).banks[0].status, 'connected')

  const expired = new Banking(store, respond(401, { error: 'EXPIRED_SESSION', secret: 'iban-123' }) as typeof fetch)
  await assert.rejects(expired.balances(bankId, 'acc1'), (e: BankError) => e.code === 'RECONNECT_REQUIRED' && !e.message.includes('iban'))
  assert.equal((await expired.banks()).banks[0].status, 'reconnect_required')
  await assert.rejects(ok.balances(bankId, 'acc1'), /reconnecting/)

  await store.update((d) => {
    d.banks[0].needsReconnect = false
  })
  const limited = new Banking(store, respond(429, { error: 'ASPSP_RATE_LIMIT_EXCEEDED' }, { 'retry-after': '120' }) as typeof fetch)
  await assert.rejects(limited.transactions({ bankId, accountId: 'acc1', dateFrom: '2026-11-01' }), (e: BankError) => e.code === 'RATE_LIMITED' && !!e.retryAt)
  await assert.rejects(ok.balances(bankId, 'acc1'), (e: BankError) => e.code === 'RATE_LIMITED', 'respects retryAt without calling the API')
  await assert.rejects(ok.transactions({ bankId, accountId: 'nope' }), /doesn't belong/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('what igor can’t sign in to itself shows up, and connects, only with what was linked elsewhere', async () => {
  const flow = new Flow(0, () => {})
  assert.equal(bank.available!(), false)
  assert.equal(findhub.available!(), false)
  await assert.rejects(bank.connect!(flow), /No bank is linked/)
  await assert.rejects(findhub.connect!(flow), /isn’t signed in to Google/)

  const linked = (name: string) => ({ id: name, aspsp: { name, country: 'FI' }, sessionId: 's', accounts: [], expiresAt: '2099-01-01T00:00:00Z' })
  await new Store(connectorDir('bank')).update((d) => {
    d.app = { id: 'a', privateKey: '' }
    d.banks = [linked('Example Bank'), linked('Other Bank')]
  })
  assert.equal(bank.available!(), true)
  assert.deepEqual(await bank.connect!(flow), { account: 'Example Bank, Other Bank' })
  assert.equal((await bank.health()).state, 'ready')
  fs.rmSync(connectorDir('bank'), { recursive: true })
})

test('bank transactions page with cursors and dedupe', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-bank-'))
  const store = new Store(dir)
  const bankId = 'b'
  await store.update((d) => {
    d.app = { id: 'a', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
    d.banks = [{ id: bankId, aspsp: { name: 'X', country: 'ES' }, sessionId: 's', accounts: [{ uid: 'acc' }], expiresAt: '2099-01-01T00:00:00Z' }]
  })
  const pages: Record<string, unknown> = {
    '': {
      transactions: [
        { transaction_id: 't1', status: 'BOOK' },
        { transaction_id: 't2', status: 'BOOK' },
      ],
      continuation_key: 'k1',
    },
    k1: { transactions: [{ transaction_id: 't2', status: 'BOOK' }, { status: 'BOOK' }], continuation_key: 'k2' },
    k2: { transactions: [{ transaction_id: 't3', status: 'PDNG' }] },
  }
  const fetcher = (async (url: string) => {
    const key = new URL(url).searchParams.get('continuation_key') ?? ''
    return new Response(JSON.stringify(pages[key]), { status: 200 })
  }) as typeof fetch
  const b = new Banking(store, fetcher)
  const first = await b.transactions({ bankId, accountId: 'acc', dateFrom: '2026-11-01', maxPages: 2 })
  assert.equal(first.transactions.length, 3, 't1, t2, and the id-less one (dup t2 dropped)')
  assert.equal(first.complete, false)
  const rest = await b.transactions({ bankId, accountId: 'acc', cursor: first.nextCursor! })
  assert.equal(rest.transactions.length, 1)
  assert.equal(rest.complete, true)
  await assert.rejects(b.transactions({ bankId, accountId: 'acc', dateFrom: '2026-13-01' }), /YYYY|like/)
  fs.rmSync(dir, { recursive: true, force: true })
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
