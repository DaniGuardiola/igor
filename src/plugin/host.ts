// The process around the code of one plugin: an MCP server on stdin and stdout, in the sandbox igor starts it in
// (server/plugins/sandbox.ts). protocol.ts has what it understands besides MCP.
import { Console } from 'node:console'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import * as api from './index'
import { SIGNED_OUT } from './protocol'

const LOOK_AGAIN = 2_000
/** people take their time to answer */
const ANSWER_TIMEOUT = 24 * 3600_000

const given = JSON.parse(process.env.IGOR_GIVEN!) as { values: Record<string, string>; owner: api.Igor['owner'] }
const dir = process.cwd()
const igor = (signal: AbortSignal): api.Igor => ({ values: given.values, owner: given.owner, dir, signal })

// stdout is the protocol's
globalThis.console = new Console(process.stderr, process.stderr) as typeof console

Bun.plugin({ name: 'igor', setup: (b) => void b.module('igor/plugin', () => ({ exports: api, loader: 'object' })) })
const plugin: api.Plugin = await import(path.join(process.argv[2]!, 'index.ts')).then(
  (m) => m.default,
  (e) => {
    console.error(String(e?.stack ?? e))
    process.exit(1)
  },
)

const tools = new Map(Object.entries(plugin.tools ?? {}).map(([name, t]) => [name, { ...t, input: z.object(t.input) }]))
const server = new Server({ name: 'plugin', version: '1' }, { capabilities: { tools: {} } })
const tell = (method: string, params?: object) => server.notification({ method, params } as any)

/** A SignedOut that was thrown: igor hears it, and the request ends with its code. */
async function orSignedOut<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    if (!(e instanceof api.SignedOut)) throw e
    await tell('igor/signed-out')
    throw Object.assign(new Error(e.message), { code: SIGNED_OUT })
  }
}

const failed = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true })

function result(out: any): CallToolResult {
  if (out === undefined || out === null) return { content: [] }
  if (typeof out.image === 'string' && typeof out.type === 'string') return { content: [{ type: 'image', data: out.image, mimeType: out.type }] }
  return { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] }
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...tools].map(([name, t]) => ({ name, description: t.about, inputSchema: z.toJSONSchema(t.input, { io: 'input' }) as any })),
}))

server.setRequestHandler(CallToolRequestSchema, ({ params }, { signal }) =>
  orSignedOut(async () => {
    const t = tools.get(params.name)
    if (!t) return failed(`There is no tool "${params.name}".`)
    const args = t.input.safeParse(params.arguments ?? {})
    if (!args.success) return failed(z.prettifyError(args.error))
    try {
      return result(await t.run(args.data, igor(signal)))
    } catch (e) {
      if (e instanceof api.SignedOut) throw e
      return failed(e instanceof Error ? e.message : String(e))
    }
  }),
)

const on = (method: string, run: (params: any, signal: AbortSignal) => unknown) =>
  server.setRequestHandler(z.object({ method: z.literal(method), params: z.any().optional() }) as any, (r: any, { signal }) =>
    orSignedOut(async () => ({ value: (await run(r.params ?? {}, signal)) ?? null })),
  )

on('igor/connect', (_, signal) =>
  plugin.connect?.({
    ...igor(signal),
    working: (title, progress) => void tell('igor/working', { title, progress }),
    ask: async (step) => (await server.request({ method: 'igor/ask', params: { step } } as any, z.object({ value: z.record(z.string(), z.string()) }), { timeout: ANSWER_TIMEOUT, signal })).value,
    until: async (step, done) => {
      if (await done()) return
      await tell('igor/you', { step })
      do await sleep(LOOK_AGAIN, undefined, { signal })
      while (!(await done()))
    },
  }),
)
on('igor/check', async (_, signal) => {
  const is = await plugin.check?.(igor(signal))
  // igor keeps them, and this process goes on
  Object.assign(given.values, is?.values)
  return is
})
on('igor/disconnect', (_, signal) => plugin.disconnect?.(igor(signal)))
on('igor/watch', ({ since }, signal) => plugin.watch?.(since ?? null, igor(signal)))

process.stdin.on('end', () => process.exit())
await server.connect(new StdioServerTransport())
