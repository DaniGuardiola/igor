import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { bank, Banking, BankError, jwt, Store } from './bank'
import { copyDownload, newMessageEvents, pollMessages, type BeeperCheckpoint, type BeeperSearchPage } from './beeper'
import { effectFor, fillApproval, mcpRegistryTimeout, nativeTimeouts, toolName, trimDescription, withDeadline } from './connectors'
import { driveTools, summarize } from './drive'
import { groupIds, mailEvent, parseId } from './mail'
import type { ConnectorEvent } from '../services'
import { Flow } from '../flow'
import { connectorDir, type McpSpec } from './common'
import { findhub } from './findhub'
import type { McpTool } from './mcp-client'
import { resolveBin } from './proc'

test('tool names are short, prefixed and model-safe', () => {
  assert.equal(toolName('mail', 'search'), 'mail_search')
  assert.equal(toolName('beeper', 'search-chats'), 'beeper_search_chats')
  assert.equal(toolName('pass', 'Generate Item TOTP'), 'pass_generate_item_totp')
  assert.ok(toolName('x', 'a'.repeat(100)).length <= 64)
})

test('effects: explicit map, then annotations, then external', () => {
  const spec = { effects: { send: 'external', list: 'read' }, launch: () => ({}) as never } as McpSpec
  const t = (name: string, annotations?: McpTool['annotations']): McpTool => ({ name, description: '', inputSchema: { type: 'object' }, annotations })
  assert.equal(effectFor(spec, t('list', { destructiveHint: true })), 'read')
  assert.equal(effectFor(spec, t('peek', { readOnlyHint: true })), 'read')
  assert.equal(effectFor(spec, t('nuke', { destructiveHint: true })), 'destructive')
  assert.equal(effectFor(spec, t('mystery')), 'external')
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

test('mail ids parse and group by folder', () => {
  assert.deepEqual(parseId('INBOX:12'), { folder: 'INBOX', uid: 12 })
  assert.deepEqual(parseId('Folders/a:b:7'), { folder: 'Folders/a:b', uid: 7 })
  assert.throws(() => parseId('12'), /message id/)
  assert.throws(() => parseId('INBOX:x'), /message id/)
  assert.throws(() => parseId(undefined), /message id/)
  const g = groupIds(['INBOX:1', 'INBOX:2', 'Archive:3'])
  assert.deepEqual(
    [...g.entries()],
    [
      ['INBOX', [1, 2]],
      ['Archive', [3]],
    ],
  )
  assert.throws(() => groupIds([]), /at least one/)
})

test('mailEvent summarises new mail and ignores own address', () => {
  const headers = Buffer.from('References: <a@x>\r\n <b@x>\r\nIn-Reply-To: <b@x>\r\n')
  const ev = mailEvent(
    {
      uid: 9,
      envelope: { from: [{ name: 'Zoë Müller', address: 'Zoe@Example.com' }], to: [{ address: 'me@example.com' }], subject: 'Friday dinner', messageId: '<m@x>' },
      internalDate: new Date('2026-12-06T10:00:00Z'),
      headers,
    },
    'All Mail',
    'me@example.com',
  )!
  assert.equal(ev.kind, 'email-received')
  assert.equal(ev.summary, 'Email from Zoë Müller: Friday dinner')
  assert.equal(ev.data.id, 'All Mail:9')
  assert.equal(ev.data.fromAddress, 'zoe@example.com')
  assert.deepEqual(ev.data.references, ['<a@x>', '<b@x>'])
  assert.equal(mailEvent({ uid: 10, envelope: { from: [{ address: 'ME@example.com' }], subject: 'x' } }, 'All Mail', 'me@example.com'), null)
  assert.equal(mailEvent({ uid: 11, envelope: {} }, 'All Mail', 'me@example.com'), null)
})

test('beeper events skip own, deleted, reactions, seen and old messages', () => {
  const since = Date.parse('2026-12-06T10:00:00Z')
  const page = {
    items: [
      { id: '1', chatID: 'c1', senderName: 'Mum', timestamp: '2026-12-06T10:05:00Z', type: 'TEXT', text: 'Hi' },
      { id: '2', chatID: 'c1', senderName: 'Sam', timestamp: '2026-12-06T10:06:00Z', type: 'TEXT', text: 'mine', isSender: true },
      { id: '3', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T10:07:00Z', type: 'REACTION', text: '👍' },
      { id: '4', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T10:07:00Z', type: 'TEXT', text: 'seen before' },
      { id: '5', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T09:00:00Z', type: 'TEXT', text: 'too old' },
      { id: '6', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T10:08:00Z', type: 'IMAGE', text: '', attachments: [{ type: 'img', fileName: 'a.jpg' }] },
    ],
    chats: { c1: { title: 'Mum', type: 'single', network: 'WhatsApp' }, c2: { title: 'Family', type: 'group' } },
  }
  const evs = newMessageEvents(page, new Set(['4']), since)
  assert.deepEqual(
    evs.map((e) => e.data.messageId),
    ['1', '6'],
  )
  assert.equal(evs[0].summary, 'Message from Mum: Hi')
  assert.equal(evs[0].data.chatName, 'Mum')
  assert.equal(evs[1].summary, 'Message from Pablo in Family: [image]')
  assert.equal((evs[1].data.attachments as unknown[]).length, 1)
})

test('drive summarize keeps the useful fields', () => {
  assert.deepEqual(summarize({ name: { ok: true, value: 'a.pdf' }, type: 'file', totalStorageSize: 10, mediaType: 'application/pdf', modificationTime: 't', isShared: true }), {
    name: 'a.pdf',
    type: 'file',
    size: 10,
    mime: 'application/pdf',
    modified: 't',
    shared: true,
  })
  assert.equal(summarize({ name: { ok: false }, type: 'folder' }).name, '(name not readable)')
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

test('the Find Hub worker is Python that can be read', { skip: !resolveBin('python3') }, () => {
  execFileSync(resolveBin('python3')!, ['-I', '-c', 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf8").read())', path.join(import.meta.dirname, 'findhub-helper/worker.py')])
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

test('beeper downloads are copied into igor files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-bp-'))
  const src = path.join(dir, 'cache-blob')
  fs.writeFileSync(src, 'jpegbytes')
  const out = path.join(dir, 'out')
  fs.mkdirSync(out)
  const r = copyDownload(
    {
      content: [
        { type: 'text', text: `Saved to: ${src}\nFile name: photo 1.jpg\nType: image/jpeg` },
        { type: 'image', data: 'AA', mimeType: 'image/jpeg' },
      ],
    },
    () => out,
  )
  const text = (r.content[0] as { text: string }).text
  assert.match(text, new RegExp(`Saved to: ${path.join(out, 'photo 1.jpg')}`))
  assert.equal(fs.readFileSync(path.join(out, 'photo 1.jpg'), 'utf8'), 'jpegbytes')
  assert.equal(r.content[1].type, 'image')
  assert.deepEqual(copyDownload({ content: [{ type: 'text', text: 'no file here' }] }, () => out).content, [{ type: 'text', text: 'no file here' }])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('connector tools get a registry timeout at least their own deadline', () => {
  const spec = { effects: {}, launch: () => ({}) as never } as McpSpec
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

/** Fake Beeper search: filters by dateAfter/dateBefore, pages newest-first with an offset cursor. */
function fakeBeeper(all: { id: string; timestamp: string }[]) {
  const calls: URLSearchParams[] = []
  const fetchPage = async (q: URLSearchParams): Promise<BeeperSearchPage> => {
    calls.push(q)
    const after = Date.parse(q.get('dateAfter')!)
    const before = q.get('dateBefore') ? Date.parse(q.get('dateBefore')!) : Infinity
    const hits = all.filter((m) => Date.parse(m.timestamp) > after && Date.parse(m.timestamp) < before).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    const start = q.get('cursor') ? Number(q.get('cursor')) : 0
    const items = hits.slice(start, start + 20).map((m) => ({ ...m, chatID: 'c1', senderName: 'Mum', type: 'TEXT', text: m.id }))
    const end = start + items.length
    return { items, chats: { c1: { title: 'Mum', type: 'single' } }, hasMore: end < hits.length, oldestCursor: String(end) }
  }
  return { fetchPage, calls }
}

test('beeper catches up across polls when more than 100 messages arrived while it was away', async () => {
  const t0 = Date.parse('2026-12-06T08:00:00Z')
  const msgs = Array.from({ length: 230 }, (_, i) => ({ id: `m${i}`, timestamp: new Date(t0 + i * 60_000).toISOString() }))
  const { fetchPage } = fakeBeeper(msgs)
  const got: string[] = []
  const emit = (e: ConnectorEvent) => got.push(String(e.data.messageId))
  let cp: BeeperCheckpoint = { since: new Date(t0 - 60_000).toISOString(), seen: [] }
  let now = t0 + 230 * 60_000
  cp = await pollMessages(cp, now, fetchPage, emit)
  assert.equal(got.length, 100, 'first poll reads the page cap')
  assert.equal(got.at(-1), 'm229', 'newest last')
  assert.ok(cp.backfill?.length, 'remembers the stretch it could not read')
  for (let i = 0; i < 3 && cp.backfill; i++) {
    now += 30_000
    cp = await pollMessages(cp, now, fetchPage, emit)
  }
  assert.equal(cp.backfill, undefined, 'backfill finished')
  assert.equal(new Set(got).size, 230, 'every message once')
  assert.equal(got.length, 230, 'no duplicates')
})

test('beeper poll without a backlog keeps the plain checkpoint', async () => {
  const t0 = Date.parse('2026-12-06T08:00:00Z')
  const { fetchPage, calls } = fakeBeeper([{ id: 'a', timestamp: new Date(t0 + 1000).toISOString() }])
  const got: string[] = []
  const cp = await pollMessages({ since: new Date(t0).toISOString(), seen: [] }, t0 + 30_000, fetchPage, (e) => got.push(String(e.data.messageId)))
  assert.deepEqual(got, ['a'])
  assert.equal(calls.length, 1)
  assert.equal(cp.backfill, undefined)
  assert.deepEqual(cp.seen, ['a'])
})
