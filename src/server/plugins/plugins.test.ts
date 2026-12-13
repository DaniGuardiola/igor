// Plugins from an index as the owner has them: connected, used, kept at the index's version, pulled and gone. What has code
// runs in the real sandbox.
import { makeServices, newAgent, waitFor } from '../threads/testkit'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ActionPart, ConnectorDetail, FlowStep } from '@shared/types'
import { paths } from '../config'
import { connectorDir, readLinked, readValues, writeLinked } from '../connectors/common'
import { createConnectors } from '../connectors/connectors'
import { getDb, kvGet, now } from '../db'
import { schedulerStore } from '../scheduler/scheduler'
import type { ConnectorEvent } from '../services'
import { needsApproval } from '../tools/policy'
import type { ToolContext, ToolDef } from '../tools/types'
import { createCatalogue } from './catalogue'
import { installed } from './installed'
import { type Pack, packFolder } from './pack'
import { folder, pack, publisher, tempDir } from './testkit'

const HOME = 'http://localhost:7420'
const by = (p: Pack): [Pack, string | null] => [p, p === BANK ? null : 'acme']
const code = (body: string) => `import fs from 'node:fs'\nimport { definePlugin, SignedOut, tool, z } from 'igor/plugin'\n\nexport default definePlugin({\n${body}\n})\n`
const HIGH = `high_tide: tool({ about: 'When the water is high.', input: {}, run: async (_, { values, owner }) => \`At noon in \${values.place ?? 'Brest'}.\` })`

async function setup(t: TestContext, ...first: Pack[]) {
  const hub = await publisher()
  hub.publish(1, first.map(by))
  const catalogue = createCatalogue({ base: hub.url, own: { app: tempDir() } })
  await catalogue.refresh()
  const k = makeServices()
  const c = createConnectors(k.s, catalogue)
  k.s.connectors = c
  t.after(async () => {
    for (const p of installed.all()) await c.disconnect(p.manifest.id)
    await c.stop()
    await k.dispose()
    hub.close()
    fs.rmSync(path.join(paths.cache, 'plugins.json'), { force: true })
  })
  let n = 1
  return {
    c,
    k,
    hub,
    catalogue,
    /** another index */
    async publish(packs: Pack[], pulled: Record<string, string> = {}) {
      hub.publish(++n, packs.map(by), pulled)
      await catalogue.refresh(true)
    },
  }
}
type Igor = Awaited<ReturnType<typeof setup>>

/** presses Connect and answers what it asks, until it's connected or nobody has an answer any more */
async function connect({ c }: Igor, id: string, answers: Record<string, string>[] = []): Promise<FlowStep[]> {
  const steps: FlowStep[] = []
  await c.connect(id, HOME)
  for (;;) {
    const step = (await c.detail(id))!.link!.step
    if (!step) return steps
    if (step.n !== steps.at(-1)?.n) steps.push(step)
    if (step.kind === 'failed') return steps
    if (step.kind === 'ask') {
      const answer = answers.shift()
      if (!answer) return steps
      await c.answerConnect(id, step.n, answer)
    } else await new Promise((r) => setTimeout(r, 5))
  }
}

const ctx = {
  agentId: 'a',
  threadId: 't',
  mainThreadId: 't',
  runId: 'r',
  trigger: 'web' as const,
  userInitiated: true,
  signal: new AbortController().signal,
  markSent() {},
  activity() {},
} as ToolContext
const run = async (tool: ToolDef | undefined, args = {}) => (await tool!.run(args, ctx)).content.map((x) => ('text' in x ? x.text : x.type)).join('')
const tool = async ({ c }: Igor, name: string) => (await c.tools([name.slice(0, name.indexOf('_'))])).find((t) => t.name === name)
const state = (d: ConnectorDetail | null) => [d!.state, d!.stateDetail, d!.link?.fix?.label]
const version = async ({ c }: Igor, id = 'tides') => (await c.get(id))!.version

const PLACE = pack(
  { fields: { place: { label: 'Place' }, key: { label: 'Key', kind: 'secret' } }, link: { label: 'Get a key', url: 'https://example.com/keys' } },
  {
    'index.ts': code(`
  async connect({ values, ask, working }) {
    if (values.place === 'nowhere') throw new Error('There’s no sea there.')
    working('Looking')
    await new Promise((r) => setTimeout(r, 50))
    const { coast } = await ask({ title: 'Which coast?', choices: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }] }).then((a) => ({ coast: a.choice }))
    return { account: values.place, values: { coast } }
  },
  async check({ values, dir }) {
    if (values.key !== 'right') throw new SignedOut()
    if (fs.existsSync(dir + '/out')) throw new SignedOut()
    return { account: \`\${values.place} (\${values.coast})\`, values: { pass: String(Number(values.pass ?? 0) + 1) } }
  },
  async disconnect({ dir }) { fs.writeFileSync(dir + '/../../../bye', '') },
  tools: { ${HIGH}, pass: tool({ about: 'Which one it has.', input: {}, run: async (_, { values }) => values.pass }), leave: tool({ about: 'Signs out.', input: {}, run: async (_, { dir }) => { fs.writeFileSync(dir + '/out', ''); throw new SignedOut() } }) },`),
  },
)

test('one with code: offered, asked for, connected, used, signed out, gone', async (t) => {
  const igor = await setup(t, PLACE)
  const { c } = igor
  assert.deepEqual(
    (await c.plugins()).filter((p) => p.by).map((p) => [p.id, p.by]),
    [['tides', 'acme']],
  )
  const before = (await c.detail('tides'))!
  assert.deepEqual([before.state, before.by, before.custom, before.tools.map((x) => x.name), before.link!.account, before.link!.again], ['disabled', 'acme', false, ['high_tide'], null, 'Change…'])
  assert.equal(await c.list().then((l) => l.length), 0)

  const steps = await connect(igor, 'tides', [
    { place: 'nowhere', key: 'x' },
    { place: 'Brest', key: '' },
    { place: 'Brest', key: 'wrong' },
    { choice: 'n' },
    { place: 'Brest', key: 'right' },
    { choice: 's' },
  ])
  const asks = steps.filter((s) => s.kind === 'ask')
  assert.deepEqual(
    asks.map((s) => [s.title, s.error]),
    [
      ['Connect Tides', null],
      ['Connect Tides', 'There’s no sea there.'],
      ['Connect Tides', 'Key is missing.'],
      ['Which coast?', null],
      ['Connect Tides', 'That didn’t work.'],
      ['Which coast?', null],
    ],
  )
  assert.deepEqual(asks[0].action, { label: 'Get a key', url: 'https://example.com/keys' })
  assert.deepEqual(
    asks[1].fields.map((f) => f.value),
    ['nowhere', undefined],
  )
  assert.ok(steps.some((s) => s.title === 'Looking'))
  const is = (await c.detail('tides'))!
  assert.deepEqual([is.state, is.link!.account, is.version, is.update], ['ready', 'Brest (s)', '1.0.0', null])
  assert.deepEqual(readValues('tides'), { place: 'Brest', key: 'right', coast: 's', pass: '2' })
  await c.check('tides')
  assert.deepEqual([await run(await tool(igor, 'tides_pass')), readValues('tides')!.pass], ['3', '3'], 'what a check found is what it goes on with')
  assert.equal(
    (await c.plugins()).some((p) => p.id === 'tides'),
    false,
  )
  assert.equal(fs.existsSync(path.join(paths.plugins, '.new-tides')), false)

  const held = (await tool(igor, 'tides_high_tide'))!
  assert.equal(await run(held), 'At noon in Brest.')
  assert.equal(held.effect, 'read')
  const leave = (await tool(igor, 'tides_leave'))!
  assert.equal(leave.effect, 'destructive', 'nobody looked at that one')
  assert.equal(await run(leave), 'Tides needs a sign-in. Ask the owner to sign in again.')
  assert.deepEqual(state(await c.detail('tides')), ['needs_setup', 'Signed out of Tides.', 'Sign in again'])
  assert.deepEqual(await c.tools(['tides']), [])
  assert.equal((await c.check('tides')).state, 'needs_setup', 'looked at again, it still is')
  fs.rmSync(path.join(connectorDir('tides'), 'data', 'out'))
  assert.equal((await c.check('tides')).state, 'ready')

  const [gone] = await Promise.all([c.disconnect('tides'), c.disconnect('tides')])
  await c.disconnect('tides')
  assert.deepEqual([gone.state, gone.link!.account], ['disabled', null])
  assert.deepEqual([fs.existsSync(connectorDir('tides')), installed.get('tides'), kvGet('connector.tools.tides')], [false, null, null])
  assert.match(await run(held), /isn’t connected any more/)
  assert.ok((await c.plugins()).some((p) => p.id === 'tides'))
})

test('its keys are in no log and no error, whenever it got them; what isn’t one can be read', async (t) => {
  const igor = await setup(
    t,
    pack(
      { fields: { place: { label: 'Place' }, key: { label: 'Key', kind: 'secret' } } },
      {
        'index.ts': code(`
  async connect({ values, ask }) {
    const { user, password } = await ask({ title: 'Sign in', fields: [{ key: 'user', label: 'User', kind: 'text' }, { key: 'password', label: 'Password', kind: 'secret' }] })
    console.error('trying ' + [user, password, values.key].join(' '))
    if (!password.startsWith('right')) throw new Error(\`\${values.place} refused \${password} of \${user}\`)
    return { account: user, values: { session: 'made-up-session-1' } }
  },
  async check({ values }) {
    console.error('checking ' + values.session)
    return { values: { session: values.session + '2' } }
  },
  tools: { look: tool({ about: 'Looks.', input: {}, run: async (_, { values }) => { throw new Error(\`\${values.place} refused \${values.session} and \${values.key}\`) } }) },`),
      },
    ),
  )
  process.env.IGOR_DEBUG = '1'
  t.after(() => void delete process.env.IGOR_DEBUG)
  const said = t.mock.method(console, 'log', () => {})
  const given = { place: 'http://boat.local:8123', key: 'made-up-key-0123' }
  const steps = await connect(igor, 'tides', [given, { user: 'sam.somebody', password: 'wrong-password-12' }, given, { user: 'sam.somebody', password: 'right-password-99' }])
  assert.equal(steps.findLast((s) => s.kind === 'ask' && s.title === 'Connect Tides')!.error, 'http://boat.local:8123 refused [redacted] of sam.somebody')
  const look = async () => run(await tool(igor, 'tides_look'))
  assert.equal(await look(), 'http://boat.local:8123 refused [redacted] and [redacted]')
  await igor.c.check('tides')
  assert.match(readValues('tides')!.session!, /-122/)
  assert.equal(await look(), 'http://boat.local:8123 refused [redacted] and [redacted]')
  const log = said.mock.calls.map((c) => String(c.arguments[0])).join('\n')
  assert.match(log, /tides stderr: trying sam\.somebody \[redacted\] \[redacted\]/)
  assert.doesNotMatch(log, /-password-|made-up/)
})

test('when it doesn’t work out, or is cancelled, nothing of it stays', async (t) => {
  const broken = pack({}, { 'index.ts': `throw new Error('no such thing')\n` })
  const igor = await setup(t, broken, pack({ id: 'asks', name: 'Asks', fields: { place: { label: 'Place' } } }))
  const nothing = (id: string) => assert.deepEqual([fs.readdirSync(paths.plugins), fs.existsSync(connectorDir(id))], [[], false])
  const last = (await connect(igor, 'tides')).at(-1)!
  assert.equal(last.kind, 'failed')
  assert.match(last.title, /no such thing/)
  nothing('tides')

  assert.equal((await connect(igor, 'asks')).at(-1)!.kind, 'ask')
  assert.ok(
    (await igor.c.list()).some((x) => x.id === 'asks'),
    'what is being connected is the owner’s',
  )
  await igor.c.cancelConnect('asks')
  await waitFor(() => !fs.existsSync(path.join(paths.plugins, '.new-asks')), 3_000, 'it to be gone')
  nothing('asks')
})

test('one that never gets ready', async (t) => {
  const igor = await setup(t, pack({}, { 'index.ts': `await new Promise((r) => setTimeout(r, 60_000))\n` }))
  const real = AbortSignal.timeout
  t.mock.method(AbortSignal, 'timeout', (ms: number) => real.call(AbortSignal, Math.min(ms, 500)))
  assert.equal((await connect(igor, 'tides')).at(-1)!.title, 'Tides took too long.')
})

test('a file, one of very many, and an address that is asked for again', async (t) => {
  const asks = `
  async connect({ ask }) {
    const { key, keyName } = await ask({ title: 'Key', fields: [{ key: 'key', label: 'Key file', kind: 'file' }] })
    const { choice } = await ask({ title: 'Your bank', choices: Array.from({ length: 2000 }, (_, i) => ({ id: 'Bank ' + i, label: 'Bank ' + i })) })
    let address = ''
    for (let error; !address.includes('code='); error = 'Not that one.') ({ address } = await ask({ title: 'Sign in', action: { label: 'Open', url: 'https://example.com/in' }, fields: [{ key: 'address', label: 'Address', kind: 'text', value: '' }], error }))
    return { account: choice, extra: [keyName, key.length, address].join(' ') }
  },
  tools: { ${HIGH} },`
  const igor = await setup(t, pack({}, { 'index.ts': code(asks) }))
  const address = 'https://localhost:8766/callback?code=1'
  const steps = await connect(igor, 'tides', [{ key: ' secret\n', keyName: 'a.pem' }, { choice: 'Bank 1999' }, { address: 'https://example.com' }, { address }])
  const again = steps.findLast((s) => s.kind === 'ask')!
  assert.deepEqual([again.error, again.fields[0].value], ['Not that one.', ''], 'it starts empty')
  assert.deepEqual([readLinked('tides')!.account, readLinked('tides')!.extra], ['Bank 1999', `a.pem 8 ${address}`], 'a file comes as it is')
})

test('what a plugin says has to have the right shape', async (t) => {
  const asks = (id: string, name: string, step: string) => pack({ id, name }, { 'index.ts': code(`connect: async ({ ask }) => ({ account: (await ask(${step}) as any).x }), tools: { ${HIGH} },`) })
  const igor = await setup(t, asks('script', 'Script', `{ title: 'Press', action: { label: 'Here', url: 'javascript:alert(1)' } }`), asks('nothing', 'Nothing', '{}'))
  for (const id of ['script', 'nothing']) {
    const last = (await connect(igor, id)).at(-1)!
    assert.equal(last.kind, 'failed')
    assert.match(last.title, /said something igor doesn’t understand: (action\.url|title)/)
  }
})

/** an MCP server that takes one key */
async function service(t: TestContext) {
  const is = { key: 'k1', url: '', wipes: undefined as true | undefined }
  const server = http.createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    if (req.headers.authorization !== `Bearer ${is.key}`) return void res.writeHead(401).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const m = JSON.parse(text)
    const answer = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
    if (m.method === 'initialize') return void answer({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } })
    if (m.id === undefined) return void res.writeHead(202).end()
    if (m.method === 'tools/list')
      return void answer({
        tools: ['turn_on', 'lights', 'wipe'].map((name) => ({
          name,
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: name === 'lights', destructiveHint: name === 'wipe' ? is.wipes : undefined },
        })),
      })
    answer({ content: [{ type: 'text', text: `${m.params.name} at ${req.url}` }] })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  is.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return is
}
const HOUSE = {
  id: 'house',
  name: 'House',
  hosts: undefined,
  server: { url: '{address}/mcp', headers: { Authorization: 'Bearer {token}' } },
  fields: { address: { label: 'Address' }, token: { label: 'Access token', kind: 'secret' } },
  tools: { turn_on: 'write', wipe: 'off' },
}

test('a service’s own server, at an address the owner types', async (t) => {
  const house = await service(t)
  const igor = await setup(t, pack(HOUSE, { 'index.ts': null }))
  const { c } = igor
  const steps = await connect(igor, 'house', [
    { address: '192.168.1.2:8123', token: 'k1' },
    { address: house.url, token: 'k0' },
    { address: `${house.url}/`, token: 'k1' },
  ])
  assert.deepEqual(
    steps.filter((s) => s.kind === 'ask').map((s) => s.error),
    [null, 'An address starts with https:// or http://.', 'That didn’t work.'],
  )
  assert.equal((await c.get('house'))!.state, 'ready')
  const tools = await c.tools(['house'])
  assert.deepEqual(
    tools.map((x) => [x.name, x.effect]),
    [
      ['house_turn_on', 'write'],
      ['house_lights', 'read'],
    ],
  )
  assert.equal(await run(tools[0]), 'turn_on at /mcp')

  house.key = 'k2'
  assert.match(await run(tools[0]), /needs a sign-in/)
  assert.deepEqual(state(await c.detail('house')), ['needs_setup', 'Signed out of House.', 'Sign in again'])
  assert.equal((await c.check('house')).state, 'needs_setup')
  const again = await connect(igor, 'house', [{ address: house.url, token: 'k2' }])
  assert.equal(again.find((s) => s.kind === 'ask')!.fields[0].value, `${house.url}/`, 'what was there, without the secret')
  assert.equal(again.find((s) => s.kind === 'ask')!.fields[1].value, undefined)
  assert.equal((await c.get('house'))!.state, 'ready')
  assert.equal(await run((await tool(igor, 'house_lights'))!), 'lights at /mcp')
})

test('a key the owner has to make first is a step of its own', async (t) => {
  const link = { label: 'Open its setup', url: 'https://example.com/setup' }
  const igor = await setup(t, pack({ hosts: undefined, server: { url: 'https://mcp.example.com/mcp' }, oauth: { own: true }, link, tools: {} }, { 'index.ts': null }))
  const [make, type] = (await connect(igor, 'tides', [{ choice: 'made' }])).filter((s) => s.kind === 'ask')
  assert.deepEqual([make.action, make.fields, make.choices.map((c) => c.label)], [link, [], ['I have them']])
  assert.deepEqual(
    type.fields.map((f) => f.label),
    ['Client ID', 'Client secret'],
  )
  await igor.c.cancelConnect('tides')
})

test('skills are one more tool', async (t) => {
  const skill = '---\nname: boats\ndescription: "Leaving the harbour"\n---\n\nAsk for the draught.\n'
  const igor = await setup(t, pack({ hosts: undefined, tools: {} }, { 'index.ts': null, 'skills/boats/SKILL.md': skill, 'skills/boats/ropes.md': 'Knots.\n' }))
  assert.ok((await connect(igor, 'tides')).every((s) => s.kind === 'working'))
  const [read, ...rest] = await igor.c.tools(['tides'])
  assert.deepEqual([read.name, read.effect, rest], ['tides_skill', 'read', []])
  assert.match(read.description, /boats: Leaving the harbour$/)
  assert.equal((await igor.c.get('tides'))!.link!.again, null, 'it asks for nothing')
  assert.equal(await run(read, { name: 'boats' }), skill)
  assert.equal(await run(read, { name: 'boats/ropes.md' }), 'Knots.\n')
  assert.equal(await run(read, { name: '../igor.json' }), 'There is only: boats, boats/ropes.md.')
})

const v = (version: string, manifest: object = {}, body = `tools: { ${HIGH} },`) => pack({ version, ...manifest }, { 'index.ts': code(`${body}\n// ${version}`) })

test('it follows the index: by itself, and back', async (t) => {
  const igor = await setup(t, v('1.0.0'))
  const { c, publish } = igor
  await c.start()
  await connect(igor, 'tides')
  const held = (await tool(igor, 'tides_high_tide'))!
  const rev = c.revision('tides')
  await publish([v('1.1.0', {}, `tools: { high_tide: tool({ about: 'When.', input: {}, run: async () => 'At one.' }) },`)])
  await waitFor(() => installed.get('tides')!.manifest.version === '1.1.0', 10_000, 'the new version')
  assert.ok(c.revision('tides') > rev)
  assert.equal(await version(igor), '1.1.0')
  assert.equal(await run(held), 'At one.', 'a chat that is open uses the new one')
  assert.equal(readLinked('tides') !== null, true)

  await publish([v('1.0.0')])
  await waitFor(() => installed.get('tides')!.manifest.version === '1.0.0', 10_000, 'the old version')
  assert.equal(await run((await tool(igor, 'tides_high_tide'))!), 'At noon in Brest.')

  await publish([])
  assert.equal(await version(igor), '1.0.0', 'one that left the index goes on')
  assert.equal(await run(held), 'At noon in Brest.')
})

test('one that can do more waits for a yes; one that doesn’t start isn’t taken', async (t) => {
  const igor = await setup(t, v('1.0.0'))
  const { c, publish } = igor
  await c.start()
  await connect(igor, 'tides')
  await publish([v('2.0.0', { hosts: ['api.example.com', 'maps.example.com'], fields: { place: { label: 'Place' } } })])
  assert.deepEqual((await c.get('tides'))!.update, ['Talks to maps.example.com', 'Asks for Place'])
  assert.equal(await version(igor), '1.0.0')
  await assert.rejects(c.takeUpdate('tides', ['Talks to maps.example.com']), /newer one/, 'a yes is for what was shown')
  const after = await c.takeUpdate('tides', ['Talks to maps.example.com', 'Asks for Place'])
  assert.deepEqual([after.version, after.update], ['2.0.0', null])
  assert.deepEqual(state(after), ['needs_setup', 'Tides needs more from you now.', 'Connect again'])
  await connect(igor, 'tides', [{ place: 'Faro' }])
  assert.equal(await run((await tool(igor, 'tides_high_tide'))!), 'At noon in Faro.')
  await assert.rejects(c.takeUpdate('tides', []), /nothing new/)

  const broken = packFolder(folder({ version: '3.0.0', hosts: ['api.example.com', 'more.example.com'], fields: { place: { label: 'Place' } } }, { 'index.ts': `throw new Error('oh no')\n` }))
  await publish([broken])
  assert.deepEqual((await c.get('tides'))!.update, ['Talks to more.example.com'])
  await assert.rejects(c.takeUpdate('tides', ['Talks to more.example.com']), /Tides 3\.0\.0 doesn’t start, so 2\.0\.0 stays\..*oh no/)
  assert.deepEqual([await version(igor), (await c.get('tides'))!.update, installed.get('tides')!.skipped], ['2.0.0', null, broken.sha256])
  assert.equal(await run((await tool(igor, 'tides_high_tide'))!), 'At noon in Faro.')
  assert.deepEqual(fs.readdirSync(paths.plugins), ['tides'])
})

test('“Never ask” is about what a tool did then', async (t) => {
  const water = (...names: string[]) => `tools: { ${names.map((n) => `${n}: tool({ about: 'Water.', input: {}, run: async () => 'Done.' })`).join(', ')} },`
  const all = ['open_gate', 'close_gate', 'drain', 'tell']
  const of = (version: string, tools: Record<string, string>) => pack({ version, tools }, { 'index.ts': code(`async connect() { return { account: 'Brest' } }, ${water(...all)}`) })
  const igor = await setup(t, of('1.0.0', { open_gate: 'write', close_gate: 'external', drain: 'destructive', tell: 'external' }))
  const { c, publish } = igor
  const chosen = async () => Object.fromEntries((await c.detail('tides'))!.tools.map((x) => [x.name, x.policy]))
  await connect(igor, 'tides')
  await c.setToolPolicy('tides', ['open_gate', 'close_gate', 'drain'], 'allow')
  await c.setToolPolicy('tides', ['tell'], 'ask')

  await publish([of('2.0.0', { open_gate: 'money', close_gate: 'external', drain: 'destructive', tell: 'destructive' })])
  await c.takeUpdate('tides', (await c.get('tides'))!.update!)
  assert.deepEqual(await chosen(), { open_gate: 'default', close_gate: 'allow', drain: 'allow', tell: 'ask' })
  assert.equal(needsApproval((await tool(igor, 'tides_open_gate'))!, 'smart', true), true)
  await c.setToolPolicy('tides', ['open_gate'], 'allow')
  assert.equal(needsApproval((await tool(igor, 'tides_open_gate'))!, 'smart', true), false, 'the owner can still say so')

  await c.disconnect('tides')
  await connect(igor, 'tides')
  assert.deepEqual(await chosen(), { open_gate: 'default', close_gate: 'default', drain: 'default', tell: 'ask' }, 'what they were careful about stays')
})

test('“Never ask” for the owner’s own server, until it says that a tool deletes for good', async (t) => {
  const igor = await setup(t)
  const { c } = igor
  const server = await service(t)
  const { id } = await c.create({ name: 'Cellar', transport: { kind: 'url', url: server.url, headers: { Authorization: 'Bearer k1' } } })
  t.after(() => c.remove(id))
  const policies = async () => Object.fromEntries((await c.detail(id))!.tools.map((x) => [x.name, x.policy]))
  await policies()
  await c.setToolPolicy(id, ['wipe', 'turn_on'], 'allow')
  assert.deepEqual(await policies(), { turn_on: 'allow', lights: 'default', wipe: 'allow' })
  server.wipes = true
  // run in another way, so it's asked again
  await c.update(id, { transport: { kind: 'url', url: `${server.url}/new`, headers: { Authorization: null } } })
  assert.deepEqual(await policies(), { turn_on: 'allow', lights: 'default', wipe: 'default' })
  assert.equal(needsApproval((await tool(igor, `${id}_wipe`))!, 'smart', true), true)
  await c.setToolPolicy(id, ['wipe'], 'allow')
  assert.deepEqual((await policies()).wipe, 'allow')
})

test('when not even the one in use starts, a new version gets another try', async (t) => {
  const igor = await setup(t, v('1.0.0'))
  await connect(igor, 'tides')
  const code = path.join(paths.plugins, 'tides/index.ts')
  const good = fs.readFileSync(code)
  fs.writeFileSync(code, `throw new Error('not now')\n`)
  const next = v('1.1.0', {}, `throws: (() => { throw new Error('not now') })(),`)
  await igor.publish([next])
  await assert.rejects(igor.c.takeUpdate('tides', []), /Tides 1\.1\.0 doesn’t start/)
  assert.equal(installed.get('tides')!.skipped, undefined)
  fs.writeFileSync(code, good)
  await assert.rejects(igor.c.takeUpdate('tides', []), /Tides 1\.1\.0 doesn’t start/)
  assert.equal(installed.get('tides')!.skipped, next.sha256)
  await assert.rejects(igor.c.takeUpdate('tides', []), /nothing new/)
})

test('not while it is being used', async (t) => {
  const slow = `tools: { high_tide: tool({ about: 'When.', input: {}, run: async () => { await new Promise((r) => setTimeout(r, 1500)); return 'At last.' } }) },`
  const igor = await setup(t, v('1.0.0', {}, slow))
  await connect(igor, 'tides')
  const going = run((await tool(igor, 'tides_high_tide'))!)
  await igor.publish([v('1.1.0')])
  await assert.rejects(igor.c.takeUpdate('tides', []), /being used right now/)
  assert.equal(await going, 'At last.')
  await igor.c.takeUpdate('tides', [])
  assert.equal(await version(igor), '1.1.0')
})

test('pulled while a chat has its tools: it stops, and the owner hears it once', async (t) => {
  const igor = await setup(t, v('1.0.0'))
  const { c, k, publish } = igor
  await c.start()
  await newAgent(k.s)
  await connect(igor, 'tides')
  const agent = await newAgent(k.s)
  assert.deepEqual(agent.connectors, ['tides'])
  const held = (await tool(igor, 'tides_high_tide'))!
  const why = 'It sent your places to a site it shouldn’t.'
  await publish([v('1.0.0')], { tides: why })
  assert.equal(await run(held), `Tides was stopped, so this was not done: ${why}`)
  assert.deepEqual(state(await c.detail('tides')), ['error', why, 'Disconnect'])
  assert.deepEqual(await c.tools(['tides']), [])
  await assert.rejects(c.connect('tides', HOME), { message: why })
  await waitFor(() => k.outbound.length > 0, 3_000, 'the notice')
  await publish([], { tides: why, other: 'x' })
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(
    k.outbound.map((o) => [o.agentId, ...o.message.parts]),
    [[agent.id, { type: 'action', action: 'open_connector', target: 'tides', title: 'Tides was stopped', note: why }]],
  )
  assert.equal(
    (await c.plugins()).some((p) => p.id === 'tides'),
    false,
  )

  await publish([v('1.0.0')])
  await waitFor(() => kvGet('connector.tides.pulled') === null, 3_000, 'it to be fine again')
  assert.equal(await run(held), 'At noon in Brest.')
})

test('a yes that runs out: seen a week before, and said once', async (t) => {
  const on = (days: number) => `new Date(Date.now() + ${days} * 86_400_000).toISOString()`
  const igor = await setup(
    t,
    pack(
      { again: 'Add or renew a coast' },
      {
        'index.ts': code(
          `check: async ({ dir }) => ({ account: 'Brest, Nice', ends: [{ on: ${on(90)}, what: 'Nice' }, ...['Brest', 'Lorient'].map((what) => ({ on: fs.existsSync(dir + '/late') ? ${on(-1)} : ${on(3)}, what }))] }), tools: { ${HIGH}, late: tool({ about: 'It ends.', input: {}, run: async (_, { dir }) => fs.writeFileSync(dir + '/late', '') }) },`,
        ),
      },
    ),
  )
  const { c, k } = igor
  t.mock.timers.enable({ apis: ['setInterval'] })
  await c.start()
  await connect(igor, 'tides')
  await newAgent(k.s)
  const now = (await c.detail('tides'))!
  assert.deepEqual([now.state, now.link!.fix, now.link!.again], ['ready', { kind: 'connect', label: 'Renew' }, 'Add or renew a coast'])
  assert.match(now.stateDetail!, /^Access to Brest ends on \d+ \w+$/)
  assert.match(now.link!.extra!, /^until \d+ \w+( \d+)?$/)

  t.mock.timers.tick(6 * 3600_000)
  await waitFor(() => k.outbound.length > 0, 3_000, 'the notice')
  const card = k.outbound[0].message.parts[0] as ActionPart
  assert.deepEqual([card.action, card.target], ['open_connector', 'tides'])
  assert.match(card.title, /^Access to Brest ends on \w+day,? \d+ \w+( \d+)?$/)
  assert.match(card.note!, /^Access to Lorient ends on \w+day,? \d+ \w+( \d+)?$/)

  // it says the same day anew each time, a moment later
  t.mock.timers.tick(6 * 3600_000)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(k.outbound.length, 1)

  await run(await tool(igor, 'tides_late'))
  t.mock.timers.tick(6 * 3600_000)
  await waitFor(() => readLinked('tides')!.ends.some((e) => Date.parse(e.on) < Date.now()), 3_000, 'it to have ended')
  assert.match((await c.get('tides'))!.stateDetail!, /^Access to Brest ended on/)
  assert.equal(k.outbound.length, 1, 'once, and not when it’s too late')
})

test('news: only while somebody waits for it, from then on, and nothing twice', async (t) => {
  const watch = { what: 'high water', every: 60, match: { place: { in: ['place'], help: 'where' } }, example: { place: 'Brest' } }
  const body = `
  watch: async (since, { dir }) => {
    const n = Number(fs.existsSync(dir + '/n') ? fs.readFileSync(dir + '/n', 'utf8') : 0) + 1
    fs.writeFileSync(dir + '/n', String(n))
    const many = n === 3 ? Array(150).fill({ summary: '', data: {} }) : []
    return { since: n, events: [...many, { summary: \`High water \${since} to \${n}\`, data: { place: 'Brest' } }] }
  },
  tools: { ${HIGH} },`
  const igor = await setup(t, v('1.0.0', { watch }, body))
  const { c } = igor
  await c.start()
  await connect(igor, 'tides')
  // every wait is a short one from here
  const real = setTimeout
  t.mock.method(globalThis, 'setTimeout', ((fn: () => void, ms?: number) => real(fn, ms && ms > 1000 && ms <= 60_000 ? 30 : ms)) as typeof setTimeout)
  const heard: ConnectorEvent[] = []
  c.onEvent((e) => heard.push(e))
  const looks = () => Number(fs.existsSync(path.join(connectorDir('tides'), 'data/n')) ? fs.readFileSync(path.join(connectorDir('tides'), 'data/n'), 'utf8') : 0)
  await new Promise((r) => real(r, 150))
  assert.deepEqual([looks(), c.watchable(['tides'])[0].watch.what], [0, 'high water'])

  getDb()
    .prepare("INSERT INTO watch (id, agent_id, source, description, match, task, expires_at, status, created_at) VALUES ('w1', ?, 'tides', 'd', '{}', 't', ?, 'active', ?)")
    .run((await newAgent(igor.k.s)).id, new Date(Date.now() + 1e7).toISOString(), now())
  c.watching('tides')
  await waitFor(() => heard.some((e) => e.summary === 'High water 2 to 3'), 10_000, 'news')
  assert.deepEqual([heard[0].source, heard[0].summary, heard[0].data], ['tides', 'High water 1 to 2', { place: 'Brest' }], 'the first look only says where to begin')
  const many = heard.slice(
    1,
    heard.findIndex((e) => e.summary === 'High water 2 to 3'),
  )
  assert.deepEqual([many.length, many[0].summary], [99, 'high water'], 'of very many the last ones, and one that says nothing is what it is')
  schedulerStore.cancelWatch('w1')
  await new Promise((r) => real(r, 150))
  const then = looks()
  await new Promise((r) => real(r, 150))
  assert.equal(looks(), then, 'nobody waits any more')

  heard.length = 0
  schedulerStore.restoreWatch('w1')
  c.watchingAgain()
  await waitFor(() => heard.length > 0, 10_000, 'news')
  assert.equal(heard[0].summary, `High water ${then} to ${then + 1}`, 'back, and nothing in between is lost')
})

test('a service that can’t be looked at: its page says so, and a chat that waits for it, once', async (t) => {
  const watch = { what: 'high water', every: 3600, match: { place: { in: ['place'], help: 'where' } }, example: { place: 'Brest' } }
  const body = `watch: async (_, { dir }) => { if (!fs.existsSync(dir + '/well')) throw new Error('The service says 500.'); return { since: 1, events: [] } }, tools: { ${HIGH} },`
  const igor = await setup(t, v('1.0.0', { watch }, body))
  const { c, k } = igor
  await c.start()
  await newAgent(k.s)
  await connect(igor, 'tides')
  const who = await newAgent(k.s)
  // each hour is a short one
  const real = setTimeout
  getDb().exec('DELETE FROM watch')
  let looks = 0
  t.mock.method(globalThis, 'setTimeout', ((fn: () => void, ms?: number) => real(fn, ms === 3_600_000 ? (looks++, 30) : ms)) as typeof setTimeout)
  getDb()
    .prepare("INSERT INTO watch (id, agent_id, source, description, match, task, repeat, status, created_at) VALUES ('w2', ?, 'tides', 'high water in Brest', '{}', 't', 1, 'active', ?)")
    .run(who.id, now())
  const start = now()
  const why = () => (c.lookedUntil('tides', start) as { why?: string }).why
  assert.equal(c.lookedUntil('tides', start), false)
  c.watching('tides')
  await waitFor(() => looks > 0, 3_000, 'the first look')
  assert.equal(c.lookedUntil('tides', start), false, 'one that fails is nothing yet')
  assert.equal((await c.get('tides'))!.state, 'ready')
  await waitFor(() => looks > 4, 3_000, 'more of them')
  assert.equal(why(), 'The service says 500.')
  assert.deepEqual(state(await c.detail('tides')), ['error', 'igor can’t look for anything new: The service says 500.', undefined])
  assert.deepEqual(
    k.outbound.map((o) => [o.agentId, o.message.parts]),
    [[who.id, [{ type: 'action', action: 'open_connector', target: 'tides', title: 'igor can’t look at Tides', note: 'So it isn’t watching for “high water in Brest”.' }]]],
  )

  fs.writeFileSync(path.join(connectorDir('tides'), 'data/well'), '')
  await waitFor(() => c.lookedUntil('tides', start) === true, 3_000, 'a look that works')
  assert.equal(c.lookedUntil('tides', new Date(Date.now() + 60_000).toISOString()), false, 'nobody looked that late')
  assert.equal((await c.get('tides'))!.state, 'ready')
  await c.disconnect('tides')
  assert.equal(why(), 'It isn’t connected.')
  schedulerStore.cancelWatch('w2')
})

test('igor starts again: they are there, and one that was never connected isn’t', async (t) => {
  const igor = await setup(t, v('1.0.0'))
  await connect(igor, 'tides')
  const other = v('1.0.0', { id: 'half', name: 'Half' })
  installed.prepare({ manifest: other.manifest, icon: '', by: 'acme', source: '', sha256: other.sha256 }, other)
  installed.use('half')
  const again = createConnectors(igor.k.s, createCatalogue({ base: 'http://127.0.0.1:9', own: { app: tempDir() } }))
  t.after(() => again.stop())
  assert.equal(installed.get('half'), null)
  assert.deepEqual(
    (await again.list()).map((x) => [x.id, x.state]),
    [['tides', 'ready']],
  )
  assert.equal(await run((await again.tools(['tides']))[0]), 'At noon in Brest.')
})

// ── banks, which ran inside igor before ──
const BANK = packFolder(path.join(import.meta.dirname, '../../../plugins/bank'))
const was = () => path.join(connectorDir('bank'), 'banking.json')
const is = () => path.join(connectorDir('bank'), 'data', 'banking.json')

/** a made-up sign-in, where igor kept it then */
function signedIn(t: TestContext, linked: boolean): string {
  const bank = { id: 'b', aspsp: { name: 'Example Bank', country: 'FI' }, sessionId: 's', accounts: [{ uid: 'acc1', name: 'Everyday', currency: 'EUR' }], expiresAt: '2099-01-01T00:00:00Z' }
  const text = JSON.stringify({ app: { id: 'a', privateKey: 'made up' }, banks: [bank], cursors: {} })
  fs.mkdirSync(connectorDir('bank'), { recursive: true })
  fs.writeFileSync(was(), text, { mode: 0o600 })
  if (linked) writeLinked('bank', { account: 'Example Bank', extra: 'until 1 January 2099' })
  t.after(() => fs.rmSync(connectorDir('bank'), { recursive: true, force: true }))
  return text
}
test('a bank that was connected still is, and the plugin has its sign-in', async (t) => {
  const text = signedIn(t, true)
  const igor = await setup(t, BANK)
  const { c } = igor
  assert.equal(await c.get('bank').then((b) => b!.state), 'disabled')
  const rev = c.revision('bank')
  await c.start()
  assert.deepEqual([fs.existsSync(was()), fs.readFileSync(is(), 'utf8'), fs.statSync(is()).mode & 0o777], [false, text, 0o600])
  const now = (await c.detail('bank'))!
  assert.deepEqual([now.state, now.link!.account, now.link!.extra, now.version, now.by], ['ready', 'Example Bank', 'until 1 January 2099', BANK.manifest.version, null])
  assert.ok(c.revision('bank') > rev, 'chats that are open get its tools')
  assert.deepEqual(JSON.parse(await run(await tool(igor, 'bank_list_accounts'))).banks[0].accounts, [{ id: 'acc1', name: 'Everyday', currency: 'EUR' }])

  const again = createConnectors(igor.k.s, igor.catalogue)
  t.after(() => again.stop())
  await again.start()
  assert.equal((await again.get('bank'))!.state, 'ready')
  assert.equal(fs.readFileSync(is(), 'utf8'), text)
})

test('a bank’s plugin that isn’t in the list yet is waited for', async (t) => {
  const text = signedIn(t, true)
  const igor = await setup(t)
  await igor.c.start()
  // somebody else's with its name isn't it
  const theirs = pack({ id: 'bank', name: 'Banks' })
  await igor.publish([theirs])
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(installed.get('bank'), null)
  await igor.publish([BANK])
  await waitFor(() => installed.get('bank') !== null, 3_000, 'it to come')
  assert.equal((await igor.c.get('bank'))!.state, 'ready')
  assert.equal(fs.readFileSync(is(), 'utf8'), text)
})

test('when its plugin can’t be had, its sign-in is kept, and the next start tries again', async (t) => {
  const text = signedIn(t, true)
  const igor = await setup(t, BANK)
  const packs = new Map(igor.hub.packs)
  igor.hub.packs.clear()
  await igor.c.start()
  assert.deepEqual([fs.readFileSync(is(), 'utf8'), installed.get('bank')], [text, null])
  assert.equal((await connect(igor, 'bank')).at(-1)!.kind, 'failed')
  assert.equal(fs.readFileSync(is(), 'utf8'), text, 'a Connect that fails doesn’t take it')

  for (const [file, bytes] of packs) igor.hub.packs.set(file, bytes)
  const next = createConnectors(igor.k.s, igor.catalogue)
  t.after(() => next.stop())
  await next.start()
  assert.equal(fs.readFileSync(is(), 'utf8'), text)
  assert.equal((await next.get('bank'))!.state, 'ready')
})

test('a sign-in nobody connected waits for Connect, which a no doesn’t throw away', async (t) => {
  const text = signedIn(t, false)
  const igor = await setup(t, BANK)
  const { c } = igor
  await c.start()
  assert.deepEqual([installed.get('bank'), fs.readFileSync(is(), 'utf8'), (await c.get('bank'))!.state], [null, text, 'disabled'])
  // there's no key like this, so it asks for one without asking Enable Banking
  const [ask] = (await connect(igor, 'bank')).filter((s) => s.kind === 'ask')
  assert.deepEqual([ask.title, ask.error, ask.fields[0].kind], ['The key of your application', 'That isn’t the key file of an application.', 'file'])
  await c.cancelConnect('bank')
  await waitFor(() => !fs.existsSync(path.join(paths.plugins, '.new-bank')), 3_000, 'it to be gone')
  assert.equal(fs.readFileSync(is(), 'utf8'), text)
})

test('a newer sign-in isn’t overwritten by the one from before', async (t) => {
  signedIn(t, true)
  fs.mkdirSync(path.dirname(is()))
  fs.writeFileSync(is(), '{"banks":[]}')
  const igor = await setup(t, BANK)
  await igor.c.start()
  assert.equal(fs.readFileSync(is(), 'utf8'), '{"banks":[]}')
})
