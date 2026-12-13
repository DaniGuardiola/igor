// The connectors API end to end: real connectors service (built-in catalog + custom connectors),
// a throwaway igor home, and the stdio MCP fixture as a custom connector.
import { makeServices, testHome, waitFor } from '../threads/testkit'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { ConnectorDetail, ConnectorInfo, ConnectorTestResult, PluginInfo } from '@shared/types'
import { bus, type AppEvent } from '../bus'
import { paths } from '../config'
import { readLinked } from '../connectors/common'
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

const BANK = path.join(paths.connectors, 'bank')

/** a bank that was linked elsewhere: the one built-in that connects without anybody else */
async function connectBank() {
  fs.mkdirSync(BANK, { recursive: true })
  const bank = { id: 'b', aspsp: { name: 'Test Bank', country: 'FR' }, sessionId: 's', accounts: [], expiresAt: new Date(Date.now() + 1e9).toISOString() }
  fs.writeFileSync(path.join(BANK, 'banking.json'), JSON.stringify({ app: { id: 'a', privateKey: 'k' }, banks: [bank], cursors: {} }))
  assert.equal((await api('POST', '/api/connectors/bank/connect')).status, 200)
  await waitFor(() => readLinked('bank') !== null, 3_000, 'connected')
}

test('nothing is connected by itself; what can be is listed apart, in its order', async () => {
  assert.deepEqual((await api('GET', '/api/connectors')).json, [])
  const r = await api<PluginInfo[]>('GET', '/api/plugins')
  assert.equal(r.status, 200)
  assert.deepEqual(
    r.json.map((p) => p.id),
    ['mail', 'calendar', 'beeper', 'drive', 'pass'],
    "banks and Find Hub can't be connected from nothing yet: not listed",
  )
  assert.deepEqual(
    { ...r.json[1], icon: '' },
    { id: 'calendar', name: 'Proton Calendar', description: 'Your Proton calendars and what’s in them.', icon: '', category: 'calendar', by: null, unofficial: true },
  )
  for (const p of r.json) {
    const c = (await api<ConnectorDetail>('GET', `/api/connectors/${p.id}`)).json
    assert.deepEqual([c.state, c.custom, c.icon, c.toolsKnown], ['disabled', false, p.icon, true])
    assert.ok(c.toolCount > 3 && c.toolCount === c.tools.length, 'what it can do, before it is connected')
    const { via, ...link } = c.link!
    assert.ok(via, 'what it goes through')
    assert.deepEqual(link, { account: null, extra: null, fix: null, step: null })
  }
  const calendar = (await api<ConnectorDetail>('GET', '/api/connectors/calendar')).json.tools
  assert.equal(calendar.find((t) => t.name === 'delete_event')!.effect, 'destructive')
  assert.ok(!calendar.some((t) => t.name === 'delete_calendar'), 'what is off is not shown')
  assert.deepEqual(await connectors.readyIds(), [], 'a new assistant starts with none')
  assert.equal((await api('PATCH', '/api/connectors/mail', { enabled: true })).status, 400, 'connected or not: nothing to switch on')
})

test('a built-in has nothing to update to', async () => {
  assert.equal((await api('POST', '/api/connectors/mail/update', { update: [] })).status, 400)
  assert.equal((await api('POST', '/api/connectors/nope/update', { update: [] })).status, 404)
})

test('an update is taken as it was shown, or not at all', async () => {
  const waits = ['Can now delete place']
  const taken: string[] = []
  k.s.connectors = {
    ...connectors,
    get: async (id) => ({ ...(await connectors.get(id))!, update: waits }),
    takeUpdate: async (id) => (taken.push(id), (await connectors.detail(id))!),
  }
  const old = await api('POST', '/api/connectors/mail/update', { update: ['Talks to api.example.com'] })
  const seen = await api('POST', '/api/connectors/mail/update', { update: waits })
  k.s.connectors = connectors
  assert.deepEqual([old.status, seen.status, taken], [400, 200, ['mail']])
  assert.match(old.json.error, /newer one/)
})

test('what’s on offer is only sent when it changed', async () => {
  const first = await fetch(`${base}/api/plugins`, { headers: { 'x-igor-key': KEY } })
  const again = await fetch(`${base}/api/plugins`, { headers: { 'x-igor-key': KEY, 'if-none-match': first.headers.get('etag')! } })
  assert.deepEqual([first.status, again.status], [200, 304])
})

test('a logo is at its address, and opened on its own it runs nothing', async () => {
  const { icon } = (await connectors.get('mail'))!
  assert.match(icon!, /^\/api\/connectors\/mail\/icon\?[0-9a-f]{8}$/)
  const res = await fetch(base + icon, { headers: { 'x-igor-key': KEY } })
  assert.match(await res.text(), /^<svg /)
  assert.equal(res.headers.get('content-type'), 'image/svg+xml')
  assert.match(res.headers.get('content-security-policy')!, /default-src 'none'.*sandbox/)
})

test('connecting starts from the address the owner has igor open at', async () => {
  const homes: string[] = []
  k.s.connectors = { ...connectors, connect: async (id, home) => (homes.push(home), (await connectors.detail(id))!) }
  await api('POST', '/api/connectors/mail/connect')
  k.s.connectors = connectors
  assert.deepEqual(homes, [base])
})

test('connecting says whose account it is; disconnecting forgets it', async () => {
  events.length = 0
  await connectBank()
  const get = async () => (await api<ConnectorInfo[]>('GET', '/api/connectors')).json.find((c) => c.id === 'bank')
  const offered = async () => (await api<PluginInfo[]>('GET', '/api/plugins')).json.some((p) => p.id === 'bank')
  const c = (await get())!
  assert.deepEqual([c.state, c.link!.account, c.link!.step], ['ready', 'Test Bank', null])
  assert.ok(events.some((e) => e.type === 'connectors.changed'))
  assert.equal(await offered(), false, 'it is in one list or the other')
  assert.deepEqual(await connectors.readyIds(), ['bank'])
  assert.equal(fileMode(path.join(BANK, 'config.json')), 0o600)

  const gone = await api<ConnectorDetail>('POST', '/api/connectors/bank/disconnect')
  assert.deepEqual([gone.status, gone.json.state, gone.json.link!.account], [200, 'disabled', null])
  const tool = gone.json.tools[0].name
  await api('PUT', '/api/connectors/bank/tools', { tools: [tool], policy: 'ask' })
  assert.deepEqual([await get(), await offered()], [undefined, true], 'a tool rule does not connect it either')
  await api('PUT', '/api/connectors/bank/tools', { tools: [tool], policy: 'default' })
})

test('why it could not be connected is said until it is put away; answers to nothing are refused', async () => {
  fs.writeFileSync(path.join(BANK, 'banking.json'), JSON.stringify({ app: null, banks: [], cursors: {} }))
  await api('POST', '/api/connectors/bank/connect')
  const step = async () => (await api<ConnectorDetail>('GET', '/api/connectors/bank')).json.link!.step
  let s = await step()
  for (let i = 0; i < 100 && s?.kind !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 10))
    s = await step()
  }
  assert.match(s!.title, /No bank is linked/)
  assert.ok(
    (await connectors.list()).some((c) => c.id === 'bank'),
    'what is being connected is the owner’s',
  )
  assert.equal((await api('POST', '/api/connectors/bank/connect/answer', { n: s!.n, values: {} })).status, 400)
  assert.equal((await api<ConnectorDetail>('DELETE', '/api/connectors/bank/connect')).json.link!.step, null)
  assert.equal((await api('POST', '/api/connectors/nope/connect')).status, 404)
})

test('tool policies: off hides the tool from agents, ask/allow ride on the tool', async () => {
  await connectBank()
  const names = async () => (await connectors.tools(['bank'])).map((t) => t.name)
  assert.ok((await names()).includes('bank_get_balances'))

  const off = await api<ConnectorDetail>('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'off' })
  assert.equal(off.status, 200, off.text)
  assert.equal(off.json.tools.find((t) => t.name === 'get_balances')?.policy, 'off', 'off tools are still listed for the owner')
  assert.ok(!(await names()).includes('bank_get_balances'))
  const all = (await api<ConnectorDetail>('GET', '/api/connectors/bank')).json
  assert.equal(all.toolCount, all.tools.length - 1)

  await api('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'ask' })
  await api('PUT', '/api/connectors/bank/tools', { tools: ['list_accounts'], policy: 'allow' })
  const tools = await connectors.tools(['bank'])
  assert.equal(tools.find((t) => t.name === 'bank_get_balances')?.approval, 'ask')
  assert.equal(tools.find((t) => t.name === 'bank_list_accounts')?.approval, 'allow')

  await api('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'default' })
  await api('PUT', '/api/connectors/bank/tools', { tools: ['list_accounts'], policy: 'default' })
  assert.equal((await connectors.tools(['bank'])).find((t) => t.name === 'bank_get_balances')?.approval, undefined)

  // tools an open chat already holds follow the owner's later choices, and the chat's session key moves on
  const held = (await connectors.tools(['bank'])).find((t) => t.name === 'bank_get_balances')!
  const rev = connectors.revision('bank')
  await api('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'ask' })
  assert.equal(held.approval, 'ask')
  assert.ok(connectors.revision('bank') > rev)
  await api('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'off' })
  const ctx = { signal: new AbortController().signal } as Parameters<typeof held.run>[1]
  const refused = await held.run({}, ctx)
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /turned off/)
  await api('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'default' })
  assert.equal(held.approval, undefined)

  assert.equal((await api('PUT', '/api/connectors/bank/tools', { tools: ['nope'], policy: 'off' })).status, 404)
  assert.equal((await api('PUT', '/api/connectors/bank/tools', { tools: ['get_balances'], policy: 'sometimes' })).status, 400)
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
  await api('PUT', `/api/connectors/${id}/tools`, { tools: ['echo'], policy: 'off' })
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
