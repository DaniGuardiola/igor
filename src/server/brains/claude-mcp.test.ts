import { makeServices, newAgent } from '../threads/testkit'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { ToolContext, ToolDef } from '../tools/types'
import { IGOR_TOOL_TIMEOUT_MS, igorSdkServer, lookedUp, toolUse } from './claude-mcp'

const tool: ToolDef = {
  name: 'echo',
  origin: 'igor',
  effect: 'read',
  description: 'Echo it',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run() {
    throw new Error('run through execute only')
  },
}

const ctxOf = (runId: string): ToolContext => ({
  agentId: 'a',
  threadId: 't',
  mainThreadId: 't',
  runId,
  trigger: 'web',
  userInitiated: true,
  signal: new AbortController().signal,
  markSent: () => {},
  activity: () => {},
})

async function connect(server: ReturnType<typeof igorSdkServer>) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.instance.connect(a)
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(b)
  return client
}

test("igor's tools as an in-process SDK server: listed, run with the current run's ctx through execute", async () => {
  let current: ToolContext | null = null
  const calls: { name: string; args: unknown; runId: string }[] = []
  const server = igorSdkServer(
    'igor',
    [tool],
    async (t, args, ctx) => {
      calls.push({ name: t.name, args, runId: ctx.runId })
      assert.ok(ctx.signal instanceof AbortSignal)
      return { content: [{ type: 'text', text: `echo: ${(args as { text: string }).text}` }] }
    },
    () => current,
  )
  assert.equal(server.type, 'sdk')
  assert.equal(server.name, 'igor')
  assert.equal(server.timeout, IGOR_TOOL_TIMEOUT_MS)
  const client = await connect(server)

  const list = await client.listTools()
  assert.deepEqual(
    list.tools.map((t) => t.name),
    ['echo'],
  )
  assert.deepEqual(list.tools[0].inputSchema, tool.inputSchema)
  assert.equal(list.tools[0].annotations?.readOnlyHint, true)

  // between runs nothing runs
  const idle = await client.callTool({ name: 'echo', arguments: { text: 'x' } })
  assert.equal(idle.isError, true)
  assert.equal(calls.length, 0)

  current = ctxOf('run-1')
  const r = await client.callTool({ name: 'echo', arguments: { text: 'hi' } })
  assert.deepEqual(r.content, [{ type: 'text', text: 'echo: hi' }])
  assert.deepEqual(calls, [{ name: 'echo', args: { text: 'hi' }, runId: 'run-1' }])

  const unknown = await client.callTool({ name: 'nope', arguments: {} })
  assert.equal(unknown.isError, true)
  await client.close()
})

test('a tool error comes back as an error result, not a crash', async () => {
  const server = igorSdkServer(
    'igor',
    [tool],
    async () => ({ content: [{ type: 'text', text: 'Not approved: no' }], isError: true }),
    () => ctxOf('r'),
  )
  const client = await connect(server)
  const r = await client.callTool({ name: 'echo', arguments: { text: 'x' } })
  assert.equal(r.isError, true)
  const thrown = igorSdkServer(
    'igor',
    [tool],
    async () => {
      throw new Error('boom')
    },
    () => ctxOf('r'),
  )
  const c2 = await connect(thrown)
  const r2 = await c2.callTool({ name: 'echo', arguments: { text: 'x' } })
  assert.equal(r2.isError, true)
  assert.match(JSON.stringify(r2.content), /boom/)
  await client.close()
  await c2.close()
})

test('a slow tool call sends progress heartbeats', async () => {
  const server = igorSdkServer(
    'igor',
    [tool],
    async () => (await new Promise((r) => setTimeout(r, 250)), { content: [{ type: 'text', text: 'done' }] }),
    () => ctxOf('r'),
    new Set(),
    40,
  )
  const client = await connect(server)
  const beats: number[] = []
  const r = await client.callTool({ name: 'echo', arguments: { text: 'x' } }, undefined, { onprogress: (p) => beats.push(p.progress) })
  assert.deepEqual(r.content, [{ type: 'text', text: 'done' }])
  assert.ok(beats.length >= 3, `expected heartbeats, got ${beats.length}`)
  await client.close()
})

test('a plugin with very many tools is looked up, the rest stays in view', async () => {
  const of = (origin: string, n: number, about = 200): ToolDef[] => Array.from({ length: n }, (_, i) => ({ ...tool, name: `${origin}_${i}`, origin, description: 'x'.repeat(about) }))
  const own = of('igor', 60, 1000)
  assert.deepEqual([...lookedUp([...own, ...of('mail', 11), ...of('weather', 2)])], [], 'igor’s own don’t count')
  // 100 and 40 of them don’t fit together: the big one goes, however they’re ordered
  const tools = [...own, ...of('linear', 100), ...of('mail', 11), ...of('home', 40)]
  assert.deepEqual([...lookedUp(tools)], ['linear'])
  assert.deepEqual([...lookedUp(of('github', 51, 1000))], ['github'], 'too big on its own')
  const used = new Map([
    ['linear_3', 9],
    ['home_0', 1],
  ])
  assert.deepEqual([...lookedUp([...of('linear', 45), ...of('mail', 11), ...of('home', 45)], used)], ['mail'], 'what it calls comes first, however big')
  assert.deepEqual([...lookedUp([...of('linear', 70), ...of('mail', 11)], used)], ['linear'], 'and takes half the room at most')

  const client = await connect(
    igorSdkServer(
      'igor',
      tools,
      async () => ({ content: [] }),
      () => null,
    ),
  )
  const inView = (await client.listTools()).tools.filter((t) => t._meta?.['anthropic/alwaysLoad'])
  assert.deepEqual([...new Set(inView.map((t) => t.name.split('_')[0]))], ['igor', 'mail', 'home'])
  await client.close()
})

test('what an assistant called lately, by tool', async () => {
  const k = makeServices()
  try {
    const agent = await newAgent(k.s)
    const call = (name: string) => ({ type: 'tool' as const, toolCallId: name, name, args: '{}', status: 'done' as const })
    k.s.threads.addMessage({ threadId: agent.mainThreadId, role: 'assistant', parts: [call('beeper_list'), call('beeper_list'), call('mail_read')], source: 'web', runId: null })
    assert.deepEqual(
      toolUse(agent.id),
      new Map([
        ['beeper_list', 2],
        ['mail_read', 1],
      ]),
    )
    assert.equal(toolUse('someone-else').size, 0)
  } finally {
    await k.dispose()
  }
})
