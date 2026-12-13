import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { z } from 'zod'
import type { Logger } from '../log'
import { launchPlugin } from '../plugins/sandbox'
import type { ToolContext } from '../tools/types'
import { callForElicitation, convertResult, McpConnection, SignedOutError, type ElicitParams } from './mcp-client'
import { childEnv } from './proc'

const FIXTURE = path.join(import.meta.dirname, 'test-fixtures/mcp-fixture.mjs')
const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} }
const ctx = (signal = new AbortController().signal): ToolContext =>
  ({ agentId: 'a', threadId: 't', mainThreadId: 't', runId: 'r', trigger: 'web', userInitiated: true, signal, markSent() {}, activity() {} }) as ToolContext
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('')
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function conn(over: Partial<ConstructorParameters<typeof McpConnection>[0]> = {}) {
  return new McpConnection({
    id: 'fixture',
    name: 'Fixture',
    launch: () => ({ transport: 'stdio', command: process.execPath, args: [FIXTURE], env: childEnv(), cwd: path.resolve(import.meta.dirname, '../../..') }),
    requestTimeoutMs: 5_000,
    log: quiet,
    ...over,
  })
}

test('starts lazily, lists tools, calls them, stops cleanly', async () => {
  const c = conn()
  assert.equal(c.state, 'stopped')
  const tools = await c.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), ['ask', 'crash', 'echo', 'fail', 'grandchild', 'slow'])
  assert.equal(tools.find((t) => t.name === 'echo')?.annotations?.readOnlyHint, true)
  assert.equal(tools.find((t) => t.name === 'echo')?.inputSchema.type, 'object')
  assert.equal(c.state, 'ready')
  assert.equal(textOf(await c.callTool('echo', { text: 'hi' }, ctx())), 'echo: hi')
  const err = await c.callTool('fail', {}, ctx())
  assert.equal(err.isError, true)
  assert.equal(textOf(err), 'it failed')
  await c.stop()
  assert.equal(c.state, 'stopped')
})

test('kills the whole process group on stop', async () => {
  const c = conn()
  const pid = Number(textOf(await c.callTool('grandchild', {}, ctx())))
  assert.ok(alive(pid))
  await c.stop()
  await sleep(100)
  assert.equal(alive(pid), false, 'grandchild died with the server')
})

test('a crash fails the call clearly and the next call restarts the server', async () => {
  const c = conn()
  await c.listTools()
  const r = await c.callTool('crash', {}, ctx())
  assert.equal(r.isError, true)
  assert.match(textOf(r), /Fixture stopped unexpectedly/)
  assert.equal(c.state, 'error')
  const t0 = Date.now()
  assert.equal(textOf(await c.callTool('echo', { text: 'back' }, ctx())), 'echo: back')
  assert.ok(Date.now() - t0 >= 900, 'waited for the 1 s backoff')
  assert.equal(c.state, 'ready')
  await c.stop()
})

test('request timeout gives a human message and restarts a wedged server', async () => {
  const c = conn({ requestTimeoutMs: 300 })
  const r = await c.callTool('slow', { ms: 5000 }, ctx())
  assert.equal(r.isError, true)
  assert.match(textOf(r), /didn’t answer within 1s/)
  await sleep(50)
  assert.equal(c.running, false, 'stopped after the timeout')
  assert.equal(textOf(await c.callTool('echo', { text: 'ok' }, ctx())), 'echo: ok')
  await c.stop()
})

test('abort signal stops the call', async () => {
  const c = conn()
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 100)
  const r = await c.callTool('slow', { ms: 3000 }, ctx(ac.signal))
  assert.equal(r.isError, true)
  assert.match(textOf(r), /Stopped/)
  await c.stop()
})

test('elicitation goes to onElicit with the calling context; deadline pauses meanwhile', async () => {
  const seen: { ctx: ToolContext; params: ElicitParams }[] = []
  const c = conn({
    requestTimeoutMs: 400,
    onElicit: async (cx, params) => {
      seen.push({ ctx: cx, params })
      await sleep(700) // longer than the request timeout: must not time out
      return { action: 'accept', content: { decision: 'Allow once' } }
    },
  })
  const mine = ctx()
  assert.equal(textOf(await c.callTool('ask', {}, mine)), 'accept:Allow once')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].ctx, mine)
  assert.equal(seen[0].params.message, 'Approve deleting X?')
  await c.stop()
})

test('elicitation also pauses the registry deadline of the call', async () => {
  let paused = 0
  let resumed = 0
  const mine = {
    ...ctx(),
    pauseDeadline: () => {
      paused++
      return () => resumed++
    },
  }
  const c = conn({ onElicit: async () => ({ action: 'accept', content: { decision: 'Allow once' } }) })
  assert.equal(textOf(await c.callTool('ask', {}, mine)), 'accept:Allow once')
  assert.deepEqual([paused, resumed], [1, 1])
  await c.stop()
})

test('elicitation goes to the call that asked, not the newest call in flight', async () => {
  const seen: ToolContext[] = []
  const c = conn({
    requestTimeoutMs: 400,
    onElicit: async (cx) => {
      seen.push(cx)
      await sleep(600) // the asking call's deadline must be the one paused
      return { action: 'accept', content: { decision: 'Allow once' } }
    },
  })
  await c.listTools()
  const asker = ctx()
  const other = ctx()
  const ask = c.callTool('ask', { tag: true, delayMs: 150 }, asker)
  await sleep(20)
  const slow = c.callTool('slow', { ms: 300 }, other) // started later, still in flight when the elicitation arrives
  assert.equal(textOf(await ask), 'accept:Allow once')
  assert.equal(textOf(await slow), 'slow done')
  assert.equal(seen.length, 1)
  assert.equal(seen[0], asker)
  await c.stop()
})

test('an untagged elicitation with several calls in flight is declined instead of guessed', async () => {
  let asked = 0
  const c = conn({
    onElicit: async () => {
      asked++
      return { action: 'accept', content: { decision: 'Allow once' } }
    },
  })
  await c.listTools()
  const ask = c.callTool('ask', { delayMs: 150 }, ctx())
  await sleep(20)
  const slow = c.callTool('slow', { ms: 300 }, ctx())
  assert.equal(textOf(await ask), 'decline:')
  await slow
  assert.equal(asked, 0)
  await c.stop()
})

test('callForElicitation: token match, single call fallback, otherwise null', () => {
  const a = { token: 'a' }
  const b = { token: 'b' }
  assert.equal(callForElicitation([a, b], { _meta: { 'igor/call': 'a' } }), a)
  assert.equal(callForElicitation([a, b], { _meta: { 'igor/call': 'zzz' } }), null)
  assert.equal(callForElicitation([a, b], {}), null)
  assert.equal(callForElicitation([b], {}), b)
  assert.equal(callForElicitation([], {}), null)
})

test('without an elicitation handler, requests are declined', async () => {
  const c = conn()
  assert.equal(textOf(await c.callTool('ask', {}, ctx())), 'decline:')
  await c.stop()
})

test('a launch error surfaces as the call result', async () => {
  const c = conn({
    launch: () => {
      throw new Error('Thing isn’t installed.')
    },
  })
  const r = await c.callTool('echo', { text: 'x' }, ctx())
  assert.equal(r.isError, true)
  assert.equal(textOf(r), 'Thing isn’t installed.')
  assert.equal(c.state, 'error')
  await assert.rejects(c.listTools(), /isn’t installed/)
})

test('a server that stops instead of answering: its own words, or plain ones', async () => {
  const dies = (explain?: (lines: string[]) => string | null) =>
    conn({
      launch: () => ({
        transport: 'stdio',
        command: process.execPath,
        args: ['-e', 'console.error("loading\\nError: API_KEY is required\\n    at main.js:1"); process.exit(1)'],
        env: childEnv(),
        explain,
      }),
    })
  await assert.rejects(dies().listTools(), { message: 'Fixture stopped right away. It said: Error: API_KEY is required' })
  await assert.rejects(dies((lines) => (lines[0] === 'loading' ? 'Say this.' : null)).listTools(), { message: 'Say this.' })
})

test('what igor gave a program is neither in the log nor in what an assistant reads', async () => {
  const logged: string[] = []
  const keep = (m: string, e?: unknown) => void logged.push(`${m} ${e ?? ''}`)
  const given = { API_KEY: 'made-up-key-0123', PEM: 'first made-up line\nsecond made-up line' }
  const c = conn({
    launch: () => ({
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', 'console.error(`Error: ${process.env.API_KEY} is invalid\\n${process.env.PEM}`); process.exit(1)'],
      env: childEnv(given),
      secrets: new Set(Object.values(given)),
    }),
    log: { debug: keep, info: keep, warn: keep, error: keep },
  })
  assert.equal(textOf(await c.callTool('echo', {}, ctx())), 'Fixture stopped right away. It said: Error: [redacted] is invalid')
  assert.ok(logged.includes('fixture stderr: Error: [redacted] is invalid '), logged.join('\n'))
  assert.doesNotMatch(logged.join('\n') + c.lastError, /made-up/)
})

test('a server that repeats the key it was asked with', async () => {
  const answers = http.createServer((req, res) => res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `No such key: ${req.headers['x-key']}` })))
  await new Promise<void>((r) => answers.listen(0, '127.0.0.1', r))
  try {
    const c = conn({
      launch: () => ({ transport: 'http', url: `http://127.0.0.1:${(answers.address() as AddressInfo).port}/mcp`, headers: { 'X-Key': 'made-up-key-0123' }, secrets: new Set(['made-up-key-0123']) }),
    })
    assert.equal(textOf(await c.callTool('echo', {}, ctx())), 'No such key: [redacted]')
  } finally {
    answers.close()
  }
})

test('dispose gives up a start still waiting out its crash backoff, and never starts again', async () => {
  let launches = 0
  let fail = true
  const c = conn({
    name: () => 'Renamed',
    launch: () => {
      launches++
      if (fail) throw new Error('nope')
      return { transport: 'stdio', command: process.execPath, args: [FIXTURE], env: childEnv() }
    },
  })
  await assert.rejects(c.listTools(), /nope/)
  await sleep(50)
  await assert.rejects(c.listTools(), /nope/) // second failure: the next start waits ~2 s first
  fail = false
  const pending = c.listTools().catch((e: Error) => e)
  const t0 = Date.now()
  await c.dispose()
  assert.match(String(await pending), /Renamed was changed or removed/)
  assert.ok(Date.now() - t0 < 500, 'the backoff wait was cut short')
  assert.equal(launches, 2, 'the pending start never launched')
  await assert.rejects(c.listTools(), /changed or removed/)
})

test('idle connections stop by themselves', async () => {
  const c = conn({ idleMs: 150 })
  await c.callTool('echo', { text: 'x' }, ctx())
  assert.equal(c.running, true)
  await sleep(400)
  assert.equal(c.running, false)
})

test('convertResult keeps text and images, clips huge text, describes the rest', () => {
  const r = convertResult({
    content: [
      { type: 'text', text: 'a'.repeat(70_000) },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'resource_link', uri: 'file:///x', name: 'x' },
    ],
  })
  assert.equal(r.content.length, 3)
  assert.ok((r.content[0] as { text: string }).text.length < 61_000)
  assert.match((r.content[0] as { text: string }).text, /cut/)
  assert.equal(r.content[1].type, 'image')
  assert.deepEqual(convertResult({ content: [], structuredContent: { a: 1 } }).content, [{ type: 'text', text: '{"a":1}' }])
  assert.equal(convertResult({ content: [], isError: true }).isError, true)
})

// ── a plugin with code, in its sandbox ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-mcp-client-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** `answer`: what the owner says to its question */
const plugin = (answer: (asked: unknown) => unknown = () => {}, over: Partial<ConstructorParameters<typeof McpConnection>[0]> = {}) =>
  conn({
    name: 'Tides',
    launch: () =>
      launchPlugin({
        id: 'tides',
        dir: path.join(import.meta.dirname, '../../plugin/test-fixtures/tides'),
        data: path.join(tmp, 'tides'),
        hosts: ['api.example.com'],
        given: { id: 'tides', values: {}, owner: { name: 'Sam', timezone: 'Europe/Lisbon' } },
        secrets: new Set(),
      }),
    setup: (client) =>
      client.setRequestHandler(z.object({ method: z.literal('igor/ask'), params: z.any() }) as never, (async (r: { params: unknown }) => ({ value: await answer(r.params) })) as never),
    ...over,
  })

test('igor’s own requests to a plugin, and what it asks back', async () => {
  const asked: unknown[] = []
  const c = plugin((question) => {
    asked.push(question, c.busy)
    return { place: 'Brest', chart: 'new', chartName: 'brest.txt', choice: 'new' }
  })
  assert.equal(c.busy, 0)
  assert.deepEqual(await c.request('igor/connect', {}, new AbortController().signal), { value: { account: 'Brest', extra: 'new', values: { place: 'Brest' } } })
  assert.deepEqual(asked.slice(0, 2), [{ step: { title: 'Where?', fields: [{ key: 'place', label: 'Place', kind: 'text' }] } }, 1])
  assert.equal(c.busy, 0)
  await c.stop()
})

test('a request ends with its signal, and says whether that was the time or somebody', async () => {
  const c = plugin(() => new Promise(() => {}))
  await c.listTools()
  await assert.rejects(c.request('igor/connect', {}, AbortSignal.timeout(150)), /Tides took too long/)
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 20)
  await assert.rejects(c.request('igor/connect', {}, ac.signal), /Stopped/)
  await c.stop()
})

test('a plugin that’s signed out says so', async () => {
  let out = 0
  const c = plugin(undefined, { onSignedOut: () => out++ })
  await assert.rejects(c.request('igor/check', {}, new AbortController().signal), SignedOutError)
  assert.equal(textOf(await c.callTool('signed_out', {}, ctx())), 'Tides needs a sign-in. Ask the owner to sign in again.')
  assert.equal(out, 2)
  await c.stop()
})

test('a server that wants a sign-in igor doesn’t have', async () => {
  let onAsked = () => {}
  const server = http.createServer((_q, r) => {
    onAsked()
    setTimeout(() => r.writeHead(401).end(), 20)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  let out = 0
  const make = () => conn({ launch: () => ({ transport: 'http', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` }), onSignedOut: () => out++ })
  const c = make()
  await assert.rejects(c.listTools(), SignedOutError)
  assert.equal(out, 1)
  assert.equal(c.lastError, 'Fixture needs a sign-in.')

  const replaced = make()
  const asked = new Promise<void>((ok) => (onAsked = ok))
  const late = assert.rejects(replaced.listTools(), SignedOutError)
  await asked
  await Promise.all([replaced.dispose(), late])
  assert.equal(out, 1, 'one that was replaced says nothing')
  server.close()
})

test('a server’s own words when it refuses, and plain ones for a page or nobody', async () => {
  const answers: Record<string, [number, string, Record<string, string>?]> = {
    '/off': [404, 'It is not configured'],
    '/rpc': [400, '{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"Bad request"}}'],
    '/oauth': [403, '{"error":"access_denied","error_description":"Your admin switched it off"}'],
    '/empty': [500, '{}'],
    '/page': [404, '<html>Not here</html>'],
    '/none': [404, '404: Not Found'],
    '/site': [200, '<html>Hello</html>', { 'content-type': 'text/html' }],
    '/moved': [301, '', { location: 'https://home.example.com/moved' }],
  }
  const server = http.createServer((q, r) => {
    const [status, body, headers] = answers[q.url!]
    r.writeHead(status, headers).end(body)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const says = async (url: string) => {
    const c = conn({ launch: () => ({ transport: 'http', url }) })
    await assert.rejects(c.listTools())
    return c.lastError
  }
  assert.equal(await says(`${at}/off`), 'It is not configured')
  assert.equal(await says(`${at}/rpc`), 'Bad request')
  assert.equal(await says(`${at}/oauth`), 'Your admin switched it off')
  assert.equal(await says(`${at}/empty`), 'Fixture answered 500.')
  assert.equal(await says(`${at}/page`), 'Fixture isn’t at that address.')
  assert.equal(await says(`${at}/none`), 'Fixture isn’t at that address.')
  assert.equal(await says(`${at}/site`), 'Something else answered instead of Fixture.')
  assert.equal(await says(`${at}/moved`), 'Fixture is at https://home.example.com now.')
  server.close()
  assert.equal(await says(`${at}/off`), 'Couldn’t reach Fixture. Is the app running?')
  assert.equal(await says('http://nobody.invalid/mcp'), 'Couldn’t reach Fixture.')
})
