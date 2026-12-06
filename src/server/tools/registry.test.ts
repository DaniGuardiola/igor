import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { dummyTools, makeCtx, prepareHome, stubServices, testAgent } from '../brains/smoke-harness'
import type { ToolDef } from './types'

const { home, port } = await prepareHome()
const { openDb } = await import('../db')
const { createTools } = await import('./registry')
const { createApprovals } = await import('./approvals')
const { isLocalRequest, createMcpEndpoints } = await import('./mcp-endpoint')
const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
openDb()

const agent = testAgent()
const s = stubServices(agent, home, [])
s.approvals = createApprovals(s)
const tools = createTools(s)
s.tools = tools
const ctx = (runId = 'run-1', userInitiated = true, signal = new AbortController().signal) => ({ ...makeCtx(agent, runId, signal), userInitiated })
const tool = (over: Partial<ToolDef> & { timeoutMs?: number }): ToolDef => ({
  name: 'thing',
  origin: 'mail',
  effect: 'read',
  description: 'd',
  inputSchema: { type: 'object' },
  run: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  ...over,
})

const app = new Hono()
app.route('/', tools.mcpRoutes())
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port })
after(() => server.close())

test('forAgent concatenates providers, dedupes names and skips failing providers', async () => {
  tools.addProvider('a', () => [tool({ name: 'one' }), tool({ name: 'two' })])
  tools.addProvider('broken', () => {
    throw new Error('connector down')
  })
  tools.addProvider('b', async () => [tool({ name: 'two', origin: 'b' }), tool({ name: 'bad name!' }), tool({ name: 'three' })])
  const list = await tools.forAgent(agent)
  assert.deepEqual(
    list.map((t) => `${t.origin}:${t.name}`),
    ['mail:one', 'mail:two', 'mail:three'],
  )
})

test('execute: errors and throws become short isError results', async () => {
  const r = await tools.execute(
    tool({
      run: async () => {
        throw new Error('IMAP said no')
      },
    }),
    {},
    ctx(),
  )
  assert.deepEqual(r, { content: [{ type: 'text', text: 'IMAP said no' }], isError: true })
  const empty = await tools.execute(tool({ run: async () => ({ content: [] }) }), {}, ctx())
  assert.equal(empty.content[0].type === 'text' && empty.content[0].text, 'Done.')
})

test('execute: per-tool timeout aborts the call', async () => {
  let aborted = false
  const slow = tool({
    timeoutMs: 50,
    run: (_a, c) =>
      new Promise((resolve) => {
        c.signal.addEventListener('abort', () => {
          aborted = true
          resolve({ content: [{ type: 'text', text: 'late' }] })
        })
      }),
  })
  const r = await tools.execute(slow, {}, ctx())
  assert.equal(r.isError, true)
  assert.match((r.content[0] as { text: string }).text, /took longer than/)
  assert.equal(aborted, true)
})

test('execute: money asks for approval; a no means not run', async () => {
  let ran = 0
  const pay = tool({ name: 'bank_pay', effect: 'money', run: async () => (ran++, { content: [{ type: 'text', text: 'paid' }] }) })
  const off = s.approvals.onRequested((a) => setTimeout(() => s.approvals.resolve(a.id, false, 'web'), 10))
  const r = await tools.execute(pay, { amount: 5 }, ctx())
  off()
  assert.equal(r.isError, true)
  assert.equal(ran, 0)
  const off2 = s.approvals.onRequested((a) => setTimeout(() => s.approvals.resolve(a.id, true, 'web'), 10))
  const r2 = await tools.execute(pay, { amount: 5 }, ctx())
  off2()
  assert.equal(r2.isError, undefined)
  assert.equal(ran, 1)
})

test('execute: external asks only in background runs', async () => {
  let asked = 0
  const off = s.approvals.onRequested((a) => (asked++, s.approvals.resolve(a.id, true, 'web')))
  const send = tool({ name: 'mail_send', effect: 'external' })
  await tools.execute(send, {}, ctx('r', true))
  assert.equal(asked, 0)
  await tools.execute(send, {}, ctx('r', false))
  assert.equal(asked, 1)
  off()
})

test('MCP endpoint: list + call through a real MCP client, closed tokens stop working', async () => {
  let current: ReturnType<typeof ctx> | null = ctx('run-mcp')
  const ep = tools.openMcp(dummyTools(), () => current)
  assert.equal(ep.url, `http://127.0.0.1:${port}/mcp/${ep.token}`)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(ep.url)))
  const listed = await client.listTools()
  assert.deepEqual(
    listed.tools.map((t) => t.name),
    ['echo', 'wait_seconds', 'pay'],
  )
  assert.equal(listed.tools[0].annotations?.readOnlyHint, true)
  const res = await client.callTool({ name: 'echo', arguments: { text: 'hi' } })
  assert.deepEqual(res.content, [{ type: 'text', text: 'echo: hi' }])
  const unknown = await client.callTool({ name: 'nope', arguments: {} })
  assert.equal(unknown.isError, true)
  current = null
  const noRun = await client.callTool({ name: 'echo', arguments: { text: 'x' } })
  assert.equal(noRun.isError, true)
  await client.close()
  ep.close()
  const gone = await fetch(ep.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  })
  assert.equal(gone.status, 404)
})

test('MCP endpoint sends progress heartbeats while a slow tool runs', async () => {
  const eps = createMcpEndpoints(
    (t, a, c) => t.run(a as Record<string, unknown>, c),
    () => 'http://127.0.0.1',
    { heartbeatMs: 40 },
  )
  const hbServer = serve({ fetch: eps.routes().fetch, hostname: '127.0.0.1', port: 0 })
  await new Promise((r) => hbServer.once('listening', r))
  const hbPort = (hbServer.address() as { port: number }).port
  const slow = tool({ name: 'slow', run: async () => (await new Promise((r) => setTimeout(r, 250)), { content: [{ type: 'text', text: 'done' }] }) })
  const ep = eps.open([slow], () => ctx('run-hb'))
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${hbPort}/mcp/${ep.token}`)))
  const beats: number[] = []
  const res = await client.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: (p) => beats.push(p.progress) })
  assert.deepEqual(res.content, [{ type: 'text', text: 'done' }])
  assert.ok(beats.length >= 3, `expected heartbeats, got ${beats.length}`)
  await client.close()
  ep.close()
  hbServer.close()
})

test('MCP endpoint refuses requests that came through the tunnel', async () => {
  const ep = tools.openMcp(dummyTools(), () => ctx())
  const r = await fetch(ep.url, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4' }, body: '{}' })
  assert.equal(r.status, 404)
  ep.close()
  assert.equal(isLocalRequest(new Headers({ host: '127.0.0.1:7420' })), true)
  assert.equal(isLocalRequest(new Headers({ host: 'igor.example.org' })), false)
  assert.equal(isLocalRequest(new Headers({ host: 'localhost:7420', 'x-forwarded-for': '1.1.1.1' })), false)
})
