// The connectors API end to end: real connectors service (built-in catalog + custom connectors),
// a throwaway igor home, and the stdio MCP fixture as a custom connector.
import { makeServices, testHome } from '../threads/testkit'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { ConnectorDetail, ConnectorInfo, ConnectorTestResult } from '@shared/types'
import { bus, type AppEvent } from '../bus'
import { paths } from '../config'
import { createConnectors } from '../connectors/connectors'
import { getDb } from '../db'
import type { ConnectorsService } from '../services'
import { startHttp } from './server'
import { localKey } from './auth'

const FIXTURE = path.resolve(import.meta.dirname, '../connectors/test-fixtures/mcp-fixture.mjs')
const fixtureTransport = (env: Record<string, string | null> = {}) => ({ kind: 'command' as const, command: process.execPath, args: [FIXTURE], env })
const KEY = localKey()

let k: ReturnType<typeof makeServices>
let connectors: ConnectorsService
let server: Server
let base = ''
const events: AppEvent[] = []

before(async () => {
  assert.ok(paths.home.startsWith(testHome), 'tests run in a throwaway home')
  k = makeServices()
  connectors = createConnectors(k.s)
  k.s.connectors = connectors
  server = await startHttp(k.s, 0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  bus.on((e) => events.push(e))
})

after(async () => {
  await connectors.stop()
  await k.dispose()
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

async function api<T = any>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T; text: string }> {
  const res = await fetch(base + p, {
    method,
    headers: { 'x-igor-key': KEY, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, text }
}

const fileMode = (p: string) => fs.statSync(p).mode & 0o777

test('built-ins are listed in catalog order, off until the owner turns them on', async () => {
  const r = await api<ConnectorInfo[]>('GET', '/api/connectors')
  assert.equal(r.status, 200)
  assert.deepEqual(
    r.json.map((c) => c.id),
    ['mail', 'calendar', 'beeper', 'drive', 'pass'],
    "banks and Find Hub can't be connected from igor yet: not listed",
  )
  assert.ok(r.json.every((c) => c.state === 'disabled'))
  assert.deepEqual(await connectors.readyIds(), [], 'a new assistant starts with none')
  const byId = Object.fromEntries(r.json.map((c) => [c.id, c]))
  assert.equal(byId.mail.custom, false)
  assert.equal(byId.mail.configurable, true)
  assert.equal(byId.mail.found, undefined, 'nothing to find')
  assert.equal((await api<ConnectorInfo>('PATCH', '/api/connectors/mail', { enabled: true })).json.state, 'needs_setup')
  getDb().prepare('DELETE FROM connector_setting').run()
})

test('one that is there already is offered, not turned on; a tool rule does not turn it on either', async () => {
  const dir = path.join(paths.connectors, 'bank')
  fs.mkdirSync(dir, { recursive: true })
  const bank = { id: 'b', aspsp: { name: 'Test Bank', country: 'FR' }, sessionId: 's', accounts: [], expiresAt: new Date(Date.now() + 1e9).toISOString() }
  fs.writeFileSync(path.join(dir, 'banking.json'), JSON.stringify({ app: { id: 'a', privateKey: 'k' }, banks: [bank], cursors: {} }))
  const get = async () => (await api<ConnectorInfo[]>('GET', '/api/connectors')).json.find((c) => c.id === 'bank')!
  const found = await get()
  assert.deepEqual([found.state, found.found, found.configurable], ['disabled', true, false])
  const tool = (await api<ConnectorDetail>('GET', '/api/connectors/bank')).json.tools[0].name
  await api('PUT', `/api/connectors/bank/tools/${tool}`, { policy: 'ask' })
  assert.equal((await get()).state, 'disabled')
  await api('PATCH', '/api/connectors/bank', { enabled: true })
  assert.equal((await get()).state, 'ready')
  assert.deepEqual(await connectors.readyIds(), ['bank'])
  await api('PATCH', '/api/connectors/bank', { enabled: false })
  assert.equal((await get()).found, undefined, 'turned off by the owner: not offered again')
  fs.rmSync(dir, { recursive: true })
  getDb().prepare('DELETE FROM connector_setting').run()
})

test('connectors built on a downloaded helper say so until Set up has run; others have nothing to set up', async () => {
  const list = (await api<ConnectorInfo[]>('GET', '/api/connectors')).json
  const byId = Object.fromEntries(list.map((c) => [c.id, c]))
  const findhub = (await api<ConnectorInfo>('PATCH', '/api/connectors/findhub', { enabled: true })).json
  assert.equal(findhub.installable, true)
  assert.equal(findhub.configurable, false)
  assert.equal(byId.pass.installable, true)
  assert.equal(byId.mail.installable, undefined)
  // a fresh home has no Find Hub runtime
  assert.deepEqual(findhub.install, { state: 'needed', step: null, error: null })
  assert.equal(findhub.state, 'needs_setup')
  assert.match(findhub.stateDetail ?? '', /one-time download/)
  const r = await api('POST', '/api/connectors/mail/install')
  assert.equal(r.status, 400)
  assert.match(r.json.error, /nothing to download/)
  assert.equal((await api('POST', '/api/connectors/nope/install')).status, 404)
})

test('built-in settings: saved privately, secrets never sent back, null keeps, "" clears', async () => {
  // something else already in config.json stays
  const dir = path.join(paths.connectors, 'mail')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ values: { user: 'old@example.com' }, other: { keep: true } }))

  const before = await api<ConnectorDetail>('GET', '/api/connectors/mail')
  assert.equal(before.status, 200)
  assert.deepEqual(
    before.json.settings.map((f) => f.key),
    ['host', 'port', 'smtpPort', 'user', 'password', 'certificate'],
  )
  assert.equal(before.json.settings.find((f) => f.key === 'port')?.placeholder, '1143')
  assert.equal(before.json.settings.find((f) => f.key === 'user')?.value, 'old@example.com')
  assert.equal(before.json.toolsKnown, true)
  assert.ok(before.json.tools.some((t) => t.name === 'send' && t.label === 'Send' && t.policy === 'default'))

  events.length = 0
  const saved = await api<ConnectorDetail>('PUT', '/api/connectors/mail/settings', {
    values: { host: ' 127.0.0.1 ', port: '1', user: 'me@example.com', password: 'pw-very-secret-1', certificate: 'CERT-PUBLIC-TEXT' },
  })
  assert.equal(saved.status, 200, saved.text)
  assert.ok(!saved.text.includes('pw-very-secret-1'), 'secrets never come back')
  const f = (key: string) => saved.json.settings.find((x) => x.key === key)!
  assert.deepEqual([f('host').value, f('port').value, f('user').value], ['127.0.0.1', '1', 'me@example.com'])
  assert.deepEqual([f('password').value, f('password').isSet], [null, true])
  assert.deepEqual([f('certificate').value, f('certificate').isSet], ['CERT-PUBLIC-TEXT', true], 'the certificate is public: shown so it can be seen and cleared')
  assert.deepEqual([f('smtpPort').value, f('smtpPort').isSet], [null, false])
  // setting it up turned it on; fresh health check: Bridge isn't listening on port 1
  assert.equal(saved.json.state, 'error')
  assert.match(saved.json.stateDetail ?? '', /Bridge/)
  assert.ok(events.some((e) => e.type === 'connectors.changed'))

  const file = path.join(dir, 'config.json')
  assert.equal(fileMode(file), 0o600)
  assert.equal(fileMode(dir), 0o700)
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(raw.other, { keep: true })
  assert.equal(raw.values.password, 'pw-very-secret-1')

  // null / absent keeps; "" clears
  const kept = await api<ConnectorDetail>('PUT', '/api/connectors/mail/settings', { values: { password: null, smtpPort: '1025' } })
  assert.equal(kept.status, 200)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).values.password, 'pw-very-secret-1')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).values.certificate, 'CERT-PUBLIC-TEXT')
  const cleared = await api<ConnectorDetail>('PUT', '/api/connectors/mail/settings', { values: { certificate: '' } })
  assert.equal(cleared.json.settings.find((x) => x.key === 'certificate')?.isSet, false)
  assert.match(cleared.json.stateDetail ?? '', /certificate/, 'Bridge needs it')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).values.certificate, undefined)
})

test('settings are checked', async () => {
  assert.equal((await api('PUT', '/api/connectors/mail/settings', { values: { nope: 'x' } })).status, 400)
  const port = await api('PUT', '/api/connectors/mail/settings', { values: { port: 'abc' } })
  assert.equal(port.status, 400)
  assert.match(port.json.error, /IMAP port/)
  assert.equal((await api('PUT', '/api/connectors/beeper/settings', { values: { baseUrl: 'ftp://x' } })).status, 400)
  assert.equal((await api('PUT', '/api/connectors/bank/settings', { values: {} })).status, 400, 'nothing to set')
  assert.equal((await api('PUT', '/api/connectors/nope/settings', { values: {} })).status, 404)
  const bank = await api<ConnectorDetail>('GET', '/api/connectors/bank')
  assert.match(bank.json.setupHint ?? '', /Enable Banking/)
  assert.deepEqual(bank.json.settings, [])
})

test('tool policies: off hides the tool from agents, ask/allow ride on the tool', async () => {
  await api('PUT', '/api/connectors/mail/settings', { values: { certificate: 'CERT-PUBLIC-TEXT' } })
  // mail is configured (but unreachable) from the test above: its tools are listed for agents
  const names = async () => (await connectors.tools(['mail'])).map((t) => t.name)
  assert.ok((await names()).includes('mail_send'))

  const off = await api<ConnectorDetail>('PUT', '/api/connectors/mail/tools/send', { policy: 'off' })
  assert.equal(off.status, 200, off.text)
  assert.equal(off.json.tools.find((t) => t.name === 'send')?.policy, 'off', 'off tools are still listed for the owner')
  assert.ok(!(await names()).includes('mail_send'))
  const all = (await api<ConnectorDetail>('GET', '/api/connectors/mail')).json
  assert.equal(all.toolCount, all.tools.length - 1)

  await api('PUT', '/api/connectors/mail/tools/send', { policy: 'ask' })
  await api('PUT', '/api/connectors/mail/tools/search', { policy: 'allow' })
  const tools = await connectors.tools(['mail'])
  assert.equal(tools.find((t) => t.name === 'mail_send')?.approval, 'ask')
  assert.equal(tools.find((t) => t.name === 'mail_search')?.approval, 'allow')

  await api('PUT', '/api/connectors/mail/tools/send', { policy: 'default' })
  await api('PUT', '/api/connectors/mail/tools/search', { policy: 'default' })
  assert.equal((await connectors.tools(['mail'])).find((t) => t.name === 'mail_send')?.approval, undefined)

  // tools an open chat already holds follow the owner's later choices, and the chat's session key moves on
  const held = (await connectors.tools(['mail'])).find((t) => t.name === 'mail_send')!
  const rev = connectors.revision('mail')
  await api('PUT', '/api/connectors/mail/tools/send', { policy: 'ask' })
  assert.equal(held.approval, 'ask')
  assert.ok(connectors.revision('mail') > rev)
  await api('PUT', '/api/connectors/mail/tools/send', { policy: 'off' })
  const ctx = { signal: new AbortController().signal } as Parameters<typeof held.run>[1]
  const refused = await held.run({}, ctx)
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /turned off/)
  await api('PUT', '/api/connectors/mail/tools/send', { policy: 'default' })
  assert.equal(held.approval, undefined)

  assert.equal((await api('PUT', '/api/connectors/mail/tools/nope', { policy: 'off' })).status, 404)
  assert.equal((await api('PUT', '/api/connectors/mail/tools/send', { policy: 'sometimes' })).status, 400)
})

test('testing a connector: a real stdio round trip, and a clear message when it cannot start', async () => {
  const ok = await api<ConnectorTestResult>('POST', '/api/connectors/test', { name: 'Fixture', transport: fixtureTransport({ TOKEN: 'abc' }) })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.ok, true)
  assert.equal(ok.json.error, null)
  assert.ok(ok.json.tools.some((t) => t.name === 'echo' && t.description === 'Echo text back.'))

  const missing = await api<ConnectorTestResult>('POST', '/api/connectors/test', { transport: { kind: 'command', command: 'no-such-program-igor-test', args: [], env: {} } })
  assert.equal(missing.status, 200)
  assert.equal(missing.json.ok, false)
  assert.match(missing.json.error ?? '', /Can't find/)

  const spaced = await api<ConnectorTestResult>('POST', '/api/connectors/test', { transport: { kind: 'command', command: 'no-such-program -y thing', args: [], env: {} } })
  assert.match(spaced.json.error ?? '', /Arguments/)

  assert.equal((await api('POST', '/api/connectors/test', { transport: { kind: 'url', url: 'ftp://example.org' } })).status, 400)
})

test('custom connectors: create, list, detail with secrets masked, edit with null-keeps, tools, delete', async () => {
  events.length = 0
  const created = await api<ConnectorDetail>('POST', '/api/connectors', {
    name: 'My Notes',
    description: 'Notes server',
    transport: fixtureTransport({ API_TOKEN: 'tok-very-secret', OTHER: 'x' }),
  })
  assert.equal(created.status, 201, created.text)
  const id = created.json.id
  assert.equal(id, 'mynotes')
  assert.ok(!created.text.includes('tok-very-secret'))
  assert.equal(created.json.custom, true)
  assert.equal(created.json.configurable, true)
  assert.equal(created.json.state, 'ready')
  assert.equal(created.json.toolsKnown, true)
  assert.deepEqual(created.json.transport, { kind: 'command', command: process.execPath, args: [FIXTURE], env: { API_TOKEN: null, OTHER: null } })
  assert.ok(created.json.tools.some((t) => t.name === 'echo' && t.effect === 'read'))
  assert.equal(created.json.tools.find((t) => t.name === 'fail')?.effect, 'external', 'unknown tools default to external')
  assert.ok(events.some((e) => e.type === 'connectors.changed'))

  // the transport lives in a private file, not in sqlite
  const file = path.join(paths.connectors, id, 'connector.json')
  assert.equal(fileMode(file), 0o600)
  assert.equal(fileMode(path.dirname(file)), 0o700)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).transport.env.API_TOKEN, 'tok-very-secret')
  const row = JSON.stringify(getDb().prepare('SELECT * FROM custom_connector').all())
  assert.ok(!row.includes('tok-very-secret'))

  // listed after the built-ins; enabled globally; same name again gets its own id
  const second = await api<ConnectorDetail>('POST', '/api/connectors', { name: 'My Notes', transport: { kind: 'url', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer hdr-secret' } } })
  assert.equal(second.status, 201)
  assert.equal(second.json.id, 'mynotes2')
  assert.equal(second.json.state, 'error', "saved even though it can't connect")
  assert.ok(second.json.stateDetail)
  assert.ok(!second.text.includes('hdr-secret'))
  const list = (await api<ConnectorInfo[]>('GET', '/api/connectors')).json.map((c) => c.id)
  assert.deepEqual(list.slice(-2), ['mynotes', 'mynotes2'])

  // agents get its tools (when an agent lists it)
  const tools = await connectors.tools([id])
  assert.ok(tools.some((t) => t.name === 'mynotes_echo' && t.origin === 'mynotes'))
  await api('PUT', `/api/connectors/${id}/tools/echo`, { policy: 'off' })
  assert.ok(!(await connectors.tools([id])).some((t) => t.name === 'mynotes_echo'))

  // edit: null keeps a saved value, a missing key is removed, a new one is added
  const edited = await api<ConnectorDetail>('PATCH', `/api/connectors/${id}`, {
    name: 'Notes',
    description: 'Mine',
    transport: fixtureTransport({ API_TOKEN: null, ADDED: 'new-value' }),
  })
  assert.equal(edited.status, 200, edited.text)
  assert.equal(edited.json.name, 'Notes')
  assert.equal(edited.json.id, id, 'the id stays')
  assert.deepEqual(edited.json.transport, { kind: 'command', command: process.execPath, args: [FIXTURE], env: { API_TOKEN: null, ADDED: null } })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).transport.env, { API_TOKEN: 'tok-very-secret', ADDED: 'new-value' })
  assert.equal(edited.json.tools.find((t) => t.name === 'echo')?.policy, 'off', 'tool choices survive an edit')

  // a rename alone doesn't restart the server: a call in flight finishes
  const slow = (await connectors.tools([id])).find((t) => t.name === 'mynotes_slow')!
  const inFlight = slow.run({ ms: 400 }, { signal: new AbortController().signal } as Parameters<typeof slow.run>[1])
  await new Promise((r) => setTimeout(r, 100))
  assert.equal((await api<ConnectorDetail>('PATCH', `/api/connectors/${id}`, { name: 'Notes again' })).json.name, 'Notes again')
  assert.deepEqual((await inFlight).content, [{ type: 'text', text: 'slow done' }])
  await api('PATCH', `/api/connectors/${id}`, { name: 'Notes' })

  // a null for a key that was never saved can't be filled
  const unknownNull = await api('PATCH', `/api/connectors/${id}`, { transport: fixtureTransport({ NEVER_SAVED: null }) })
  assert.equal(unknownNull.status, 400)
  assert.match(unknownNull.json.error, /NEVER_SAVED/)

  // testing edits of a saved connector fills nulls from what's saved
  const t = await api<ConnectorTestResult>('POST', '/api/connectors/test', { id, transport: fixtureTransport({ API_TOKEN: null }) })
  assert.equal(t.json.ok, true, t.text)

  // turning it off and on through PATCH
  assert.equal((await api<ConnectorDetail>('PATCH', `/api/connectors/${id}`, { enabled: false })).json.state, 'disabled')
  assert.equal((await connectors.tools([id])).length, 0)
  assert.notEqual((await api<ConnectorDetail>('PATCH', `/api/connectors/${id}`, { enabled: true })).json.state, 'disabled')

  // tools an open chat still holds refuse after a delete, without starting the server again
  const heldEcho = (await connectors.tools([id])).find((t) => t.name === 'mynotes_fail')
  assert.ok(heldEcho)

  // delete: gone everywhere, including agents' lists
  const agent = await k.s.agents.create({ name: 'Helper', description: '', instructions: '', brain: 'claude', connectors: [id, 'mail', 'mynotes2'] })
  events.length = 0
  const del = await api('DELETE', `/api/connectors/${id}`)
  assert.equal(del.status, 200)
  assert.deepEqual(del.json, { ok: true })
  assert.deepEqual(k.s.agents.get(agent.id)?.connectors, ['mail', 'mynotes2'])
  assert.ok(events.some((e) => e.type === 'agents.changed'))
  assert.ok(events.some((e) => e.type === 'connectors.changed'))
  assert.equal(fs.existsSync(path.dirname(file)), false)
  assert.equal((await api('GET', `/api/connectors/${id}`)).status, 404)
  assert.equal((await connectors.tools([id])).length, 0)
  assert.equal((await api('DELETE', `/api/connectors/${id}`)).status, 404)
  const late = () => heldEcho.run({}, { signal: new AbortController().signal } as Parameters<typeof heldEcho.run>[1])
  assert.match(JSON.stringify((await late()).content), /removed/)
  // the same name again: a fresh connector with the same id, which the old tools still can't reach
  const again = await api<ConnectorDetail>('POST', '/api/connectors', { name: 'My Notes', transport: fixtureTransport({ API_TOKEN: 'x' }) })
  assert.equal(again.status, 201, again.text)
  assert.equal(again.json.id, id)
  assert.equal(again.json.name, 'My Notes')
  assert.equal(again.json.state, 'ready')
  assert.match(JSON.stringify((await late()).content), /removed/)
  assert.equal((await api('DELETE', `/api/connectors/${id}`)).status, 200)

  // url connector: header values masked, null keeps, missing removed
  const id2 = second.json.id
  const file2 = path.join(paths.connectors, id2, 'connector.json')
  await api('PATCH', `/api/connectors/${id2}`, { transport: { kind: 'url', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: null, 'X-Extra': 'e' } } })
  assert.deepEqual(JSON.parse(fs.readFileSync(file2, 'utf8')).transport.headers, { Authorization: 'Bearer hdr-secret', 'X-Extra': 'e' })
  await api('PATCH', `/api/connectors/${id2}`, { transport: { kind: 'url', url: 'http://127.0.0.1:1/mcp', headers: {} } })
  assert.deepEqual(JSON.parse(fs.readFileSync(file2, 'utf8')).transport.headers, {})
  assert.equal((await api('DELETE', `/api/connectors/${id2}`)).status, 200)
  assert.deepEqual(k.s.agents.get(agent.id)?.connectors, ['mail'])
})

test('built-ins cannot be renamed, re-pointed or removed', async () => {
  assert.equal((await api('PATCH', '/api/connectors/mail', { name: 'Post' })).status, 400)
  assert.equal((await api('PATCH', '/api/connectors/mail', { transport: fixtureTransport() })).status, 400)
  assert.equal((await api('DELETE', '/api/connectors/mail')).status, 400)
  assert.equal((await api('POST', '/api/connectors/test', { id: 'mail', transport: fixtureTransport() })).status, 400)
  assert.equal((await api('PATCH', '/api/connectors/nope', { enabled: true })).status, 404)
  assert.equal((await api('GET', '/api/connectors/nope')).status, 404)
})

test('new connectors are validated with plain messages', async () => {
  const bad = async (body: unknown, re: RegExp) => {
    const r = await api('POST', '/api/connectors', body)
    assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.text}`)
    assert.match(r.json.error, re)
  }
  await bad({ name: '  ', transport: fixtureTransport() }, /name/)
  await bad({ name: 'x'.repeat(61), transport: fixtureTransport() }, /60/)
  await bad({ name: 'X', description: 'd'.repeat(301), transport: fixtureTransport() }, /300/)
  await bad({ name: 'X', transport: { kind: 'command', command: ' ', args: [], env: {} } }, /command/)
  await bad({ name: 'X', transport: { kind: 'command', command: 'c'.repeat(501), args: [], env: {} } }, /500/)
  await bad({ name: 'X', transport: { kind: 'command', command: 'node', args: Array(51).fill('a'), env: {} } }, /50 arguments/)
  await bad({ name: 'X', transport: { kind: 'command', command: 'node', args: ['a'.repeat(2001)], env: {} } }, /2000/)
  await bad({ name: 'X', transport: fixtureTransport({ '1BAD': 'v' }) }, /environment variable/)
  await bad({ name: 'X', transport: fixtureTransport({ OK: 'v'.repeat(8001) }) }, /8000/)
  await bad({ name: 'X', transport: { kind: 'url', url: 'ftp://example.org', headers: {} } }, /https/)
  await bad({ name: 'X', transport: { kind: 'url', url: 'https://u:p@example.org', headers: {} } }, /header/)
  await bad({ name: 'X', transport: { kind: 'url', url: 'https://example.org', headers: { 'Bad Header': 'v' } } }, /header name/)
  await bad({ name: 'X', transport: { kind: 'url', url: 'https://example.org', headers: { A: 'line\nbreak' } } }, /one line/)
  // on create every value has to be given
  const nul = await api('POST', '/api/connectors', { name: 'X', transport: fixtureTransport({ A: null }) })
  assert.equal(nul.status, 400)
  assert.equal((await api<ConnectorInfo[]>('GET', '/api/connectors')).json.filter((c) => c.custom).length, 0, 'nothing half-saved')
})
