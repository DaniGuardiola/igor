// Real plugins in the real sandbox of this Mac.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { after, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { SIGNED_OUT } from '../../plugin/protocol'
import { paths } from '../config'
import { McpConnection, type McpLaunch } from '../connectors/mcp-client'
import type { Logger } from '../log'
import type { ToolContext } from '../tools/types'
import { launchPlugin } from './sandbox'
import { createWayOut, dial, type WayOut } from './way-out'

const FIXTURES = path.join(import.meta.dirname, '../../plugin/test-fixtures')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-sandbox-')))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const owner = { name: 'Sam', timezone: 'Europe/Lisbon' }
let n = 0
function launch(id: string, { values = {}, hosts = ['api.example.com'], data = path.join(tmp, `data-${++n}`), dir = path.join(FIXTURES, id) } = {}, ...more: [WayOut?, string?]) {
  return launchPlugin({ id, dir, data, hosts, given: { id, values, owner }, secrets: new Set(Object.values(values)) }, ...more)
}

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} }
const connection = (l: McpLaunch, requestTimeoutMs = 60_000) => new McpConnection({ id: 'test', name: 'Tides', launch: () => l, requestTimeoutMs, log: quiet })
const ctx = (signal = new AbortController().signal) => ({ signal }) as ToolContext
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('')

/** what the evil plugin says it got */
async function evil(tool: string, args: object, out?: WayOut) {
  const c = connection(await launch('evil', { hosts: ['api.example.com', 'home.example.com'] }, out))
  try {
    return JSON.parse(textOf(await c.callTool(tool, args, ctx())))
  } finally {
    await c.stop()
  }
}

/** igor's side of the protocol, and what the plugin told it */
async function host(options?: Parameters<typeof launch>[1], answers: Record<string, string>[] = []) {
  const l = (await launch('tides', options)) as Extract<McpLaunch, { transport: 'stdio' }>
  const said: any[] = []
  const client = new Client({ name: 'igor', version: '1' }, { capabilities: {} })
  client.setRequestHandler(z.object({ method: z.literal('igor/ask'), params: z.any() }) as any, async (r: any) => {
    said.push(['ask', r.params.step])
    return { value: answers.shift() }
  })
  client.fallbackNotificationHandler = async (m) => void said.push([m.method.slice('igor/'.length), m.params])
  await client.connect(new StdioClientTransport({ command: l.command, args: l.args, cwd: l.cwd, env: l.env as Record<string, string>, stderr: 'ignore' }))
  const request = async (method: string, params = {}) => (await client.request({ method, params } as any, z.object({ value: z.any() }))).value
  return { client, request, said, close: () => client.close() }
}

test('connects: asks, asks again, says what it does, waits for the owner', async () => {
  const data = path.join(tmp, 'tides')
  let p = await host({ data }, [{ place: 'nowhere' }, { place: 'Brest' }, { chart: 'old\nnew', chartName: 'brest.txt' }, { choice: 'new' }])
  const linked = await p.request('igor/connect')
  assert.deepEqual(linked, { account: 'Brest', extra: 'new', values: { place: 'Brest' } })
  const where = { title: 'Where?', fields: [{ key: 'place', label: 'Place', kind: 'text' }] }
  assert.deepEqual(p.said, [
    ['ask', where],
    ['ask', { ...where, error: "There's no sea there." }],
    ['ask', { title: 'Its chart', fields: [{ key: 'chart', label: 'Chart', kind: 'file' }] }],
    [
      'ask',
      {
        title: 'Which harbour?',
        choices: [
          { id: 'old', label: 'old harbour' },
          { id: 'new', label: 'new harbour' },
        ],
      },
    ],
    ['working', { title: 'Looking for new in brest.txt', progress: 0.5 }],
    ['you', { step: { title: 'Say yes there', action: { label: 'Open Tides', url: 'https://example.com' } } }],
  ])
  await p.close()

  p = await host({ data, values: linked.values })
  assert.deepEqual(await p.request('igor/check'), { account: 'Brest for Sam' })
  assert.deepEqual(await p.request('igor/watch', { since: null }), { since: 1, events: [] })
  assert.deepEqual(await p.request('igor/watch', { since: 1 }), { since: 2, events: [{ summary: 'High water', data: { since: 1 } }] })
  assert.equal(await p.request('igor/disconnect'), null)
  assert.equal(fs.existsSync(path.join(data, 'place')), false)
  await p.close()
})

test('SignedOut reaches igor with a code of its own', async () => {
  const p = await host()
  await assert.rejects(p.request('igor/check'), { code: SIGNED_OUT, message: /Signed out of Tides\./ })
  await assert.rejects(p.client.callTool({ name: 'signed_out' }), { code: SIGNED_OUT })
  assert.deepEqual(
    p.said.map(([what]) => what),
    ['signed-out', 'signed-out'],
  )
  await p.close()
})

test('a plugin without these answers null', async () => {
  const l = (await launch('evil')) as Extract<McpLaunch, { transport: 'stdio' }>
  const client = new Client({ name: 'igor', version: '1' }, { capabilities: {} })
  await client.connect(new StdioClientTransport({ command: l.command, args: l.args, cwd: l.cwd, env: l.env as Record<string, string> }))
  for (const method of ['igor/connect', 'igor/check', 'igor/disconnect', 'igor/watch']) assert.deepEqual(await client.request({ method } as any, z.any()), { value: null })
  await client.close()
})

test('its tools: what they take, what they return, what goes wrong', async () => {
  const c = connection(await launch('tides', { values: { place: 'Brest' } }))
  const { inputSchema, description } = (await c.listTools()).find((t) => t.name === 'high_tide')!
  assert.equal(description, 'When the water is high.')
  assert.deepEqual(inputSchema.properties, { days: { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, default: 1 }, unit: { type: 'string', enum: ['m', 'ft'] } })
  assert.equal(inputSchema.required, undefined)
  const call = (name: string, args = {}) => c.callTool(name, args, ctx())
  assert.deepEqual(JSON.parse(textOf(await call('high_tide'))), { place: 'Brest', days: 1, at: '06:12' })
  const wrong = await call('high_tide', { unit: 'miles' })
  assert.equal(wrong.isError, true)
  assert.match(textOf(wrong), /unit/)
  assert.deepEqual((await call('picture')).content, [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }])
  assert.deepEqual(await call('nothing'), { content: [{ type: 'text', text: 'Done (no output).' }] })
  assert.deepEqual(await call('broken'), { content: [{ type: 'text', text: 'Tides answered 500.' }], isError: true })
  assert.deepEqual(await call('constructor'), { content: [{ type: 'text', text: 'There is no tool "constructor".' }], isError: true })
  await c.stop()
})

test('stopping a call reaches the plugin', async () => {
  const data = path.join(tmp, 'stopped')
  const c = connection(await launch('tides', { data }))
  await c.listTools()
  const ac = new AbortController()
  const call = c.callTool('wait', {}, ctx(ac.signal))
  setTimeout(() => ac.abort(), 200)
  assert.equal(textOf(await call), 'Stopped.')
  for (let i = 0; i < 100 && !fs.existsSync(path.join(data, 'stopped')); i++) await new Promise((r) => setTimeout(r, 50))
  assert.ok(fs.existsSync(path.join(data, 'stopped')))
  await c.stop()
})

test('what it was given is hidden when something goes wrong', async () => {
  const dir = path.join(tmp, 'tells')
  fs.mkdirSync(dir)
  fs.writeFileSync(
    path.join(dir, 'index.ts'),
    `import { definePlugin, tool } from 'igor/plugin'
     export default definePlugin({ tools: { look: tool({ about: 'Looks.', input: {}, run: async (_, { values }) => { throw new Error('No sea for ' + values.key) } }) } })`,
  )
  const c = connection(await launch('tells', { dir, values: { key: 'made-up-key-0123' } }))
  assert.equal(textOf(await c.callTool('look', {}, ctx())), 'No sea for [redacted]')
  await c.dispose()
})

test('one that never ends is stopped, one that ends is started again', async () => {
  const c = connection(await launch('tides'), 1_500)
  await c.listTools()
  assert.match(textOf(await c.callTool('hang', {}, ctx())), /didn’t answer/)
  await c.stop()
  assert.match(textOf(await c.callTool('exit', {}, ctx())), /stopped unexpectedly/)
  assert.deepEqual(JSON.parse(textOf(await c.callTool('high_tide', {}, ctx()))).days, 1)
  await c.stop()
})

test('one that fails to start says why', async () => {
  const dir = path.join(tmp, 'broken')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'index.ts'), "throw new Error('No sea today.')")
  await assert.rejects(connection(await launch('broken', { dir })).listTools(), { message: 'Tides stopped right away. It said: Error: No sea today.' })
  fs.writeFileSync(path.join(dir, 'index.ts'), "import 'left-pad'")
  await assert.rejects(connection(await launch('broken', { dir })).listTools(), /left-pad/)
})

test('no sandbox, no plugin', async () => {
  await assert.rejects(launch('tides', {}, undefined, path.join(tmp, 'sandbox-exec')), /no sandbox/)
  const l = (await launch('tides')) as Extract<McpLaunch, { transport: 'stdio' }>
  const c = connection({ ...l, args: ['-f', path.join(tmp, 'profile.sb'), ...l.args.slice(2)] })
  await assert.rejects(c.listTools(), /didn’t start the sandbox/)
})

test('the sandbox: files', async () => {
  const outside = path.join(paths.home, 'settings.json')
  fs.mkdirSync(paths.home, { recursive: true })
  fs.writeFileSync(outside, '{}')
  assert.deepEqual(await evil('files', { home: os.userInfo().homedir, outside, code: path.join(FIXTURES, 'evil') }), {
    'write its data': 'ok',
    'read its data': 'ok',
    'read its code': 'ok',
    'write its code': 'EPERM',
    'list the home folder': 'EPERM',
    'list /tmp': 'EPERM',
    'write in /tmp': 'EPERM',
    'list /Applications': 'EPERM',
    'read a file outside': 'EPERM',
    'see its size and dates': 'EPERM',
    'read it through a link': 'EPERM',
    'link to it': 'EPERM',
    'put a link in the place of its data': 'EPERM',
  })
})

test('the sandbox: programs and macOS', async () => {
  assert.deepEqual(await evil('programs', { pid: process.pid }), {
    sh: 'EPERM',
    open: 'EPERM',
    security: 'EPERM',
    'another Bun': 'EPERM',
    'one that outlives it': 'EPERM',
    'system()': false,
    'fork()': false,
    'see what runs': false,
    'see what they are connected to': false,
    'the environment of another program': false,
    'end another program': 'EPERM',
    keychain: false,
    'newer keychain': false,
    clipboard: false,
    'Apple events': false,
    permissions: false,
    'opening apps': false,
    'window server': false,
    'names on the network': false,
    certificates: false,
    settings: false,
  })
})

test('the sandbox: network', async () => {
  const [key, cert] = ['key.pem', 'cert.pem'].map((f) => path.join(tmp, f))
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.example.com', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const server = tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (s) => {
    s.on('error', () => {})
    s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello'))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as net.AddressInfo
  // api.example.com is that server here; the other name goes the real way, to an address of this Mac
  const out = createWayOut(async (name) => (name === 'api.example.com' ? net.connect(port, '127.0.0.1') : dial('localhost')))
  const got = await evil('network', { port }, out)
  server.close()
  assert.deepEqual(
    Object.keys(got).filter((k) => got[k] === 'ok'),
    ['its host', 'its host, with node:https'],
  )
})

test('it gets nothing of the environment igor runs in', async () => {
  process.env.SECRET_OF_IGOR = 'x'
  assert.deepEqual(await evil('environment', {}), ['BUN_RUNTIME_TRANSPILER_CACHE_PATH', 'DO_NOT_TRACK', 'HOME', 'HTTPS_PROXY', 'IGOR_GIVEN', 'NODE_USE_ENV_PROXY', 'PATH', 'TMPDIR'])
})
