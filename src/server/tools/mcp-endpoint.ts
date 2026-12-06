// The MCP endpoint brains use to call igor's tools: POST /mcp/:token (Streamable HTTP, stateless).
//
// Each brain session gets its own random token that maps to a fixed tool list and a getter for the
// current run's ToolContext. Every HTTP request builds a fresh low-level MCP `Server` + transport, so
// nothing is held between requests (a quiet half hour can't expire anything). Tool calls stream their
// response as SSE, which carries keep-alive comments while a long call (or an approval) is waiting.
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { logger } from '../log'
import type { ToolContext, ToolDef, ToolResult } from './types'

const log = logger('mcp')

export interface McpEntry {
  tools: ToolDef[]
  ctx: () => ToolContext | null
}

export type Execute = (tool: ToolDef, args: unknown, ctx: ToolContext) => Promise<ToolResult>

/** MCP `tools/list` entry for a ToolDef. */
export function toMcpTool(t: ToolDef) {
  return {
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: {
      readOnlyHint: t.effect === 'read',
      destructiveHint: t.effect === 'destructive',
      openWorldHint: t.effect === 'external' || t.effect === 'money',
    },
  }
}

/** How often a long tool call tells the client it is still alive (Claude Code drops calls silent for 300 s). */
export const PROGRESS_HEARTBEAT_MS = 30_000

function buildServer(entry: McpEntry, execute: Execute, request: Request, heartbeatMs: number) {
  const server = new Server({ name: 'igor', version: '0.1.0' }, { capabilities: { tools: {} } })
  const byName = new Map(entry.tools.map((t) => [t.name, t]))
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: entry.tools.map(toMcpTool) }))
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const tool = byName.get(req.params.name)
    if (!tool) return { content: [{ type: 'text' as const, text: `Unknown tool "${req.params.name}".` }], isError: true }
    const ctx = entry.ctx()
    if (!ctx) return { content: [{ type: 'text' as const, text: 'No run is active for this session; the tool was not run.' }], isError: true }
    // Stop the tool when the brain gives up on the call (interrupt, cancel, dropped connection).
    const signal = AbortSignal.any([ctx.signal, extra.signal, request.signal])
    const callCtx: ToolContext = { ...ctx, signal, markSent: () => ctx.markSent(), activity: (t: string) => ctx.activity(t) }
    // Progress heartbeats keep slow calls (approvals, long connector work) from hitting client idle timeouts.
    const progressToken = req.params._meta?.progressToken
    let beats = 0
    const heartbeat =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            if (++beats === 1) log.debug(`${tool.name}: sending progress heartbeats`)
            extra
              .sendNotification({ method: 'notifications/progress', params: { progressToken, progress: beats, message: `${tool.name} is still running` } })
              .catch(() => {})
          }, heartbeatMs)
    heartbeat?.unref?.()
    let result: ToolResult
    try {
      result = await execute(tool, req.params.arguments ?? {}, callCtx)
    } finally {
      if (heartbeat) clearInterval(heartbeat)
    }
    return { content: result.content, ...(result.isError ? { isError: true } : {}) }
  })
  return server
}

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i

/** Only local processes (the brains) may call: no tunnel/proxy headers, loopback Host. */
export function isLocalRequest(headers: Headers): boolean {
  if (headers.get('cf-connecting-ip') || headers.get('cf-ray') || headers.get('x-forwarded-for')) return false
  const host = headers.get('host') ?? ''
  return LOOPBACK_HOST.test(host)
}

export function createMcpEndpoints(execute: Execute, baseUrl: () => string, opts: { heartbeatMs?: number } = {}) {
  const heartbeatMs = opts.heartbeatMs ?? PROGRESS_HEARTBEAT_MS
  const entries = new Map<string, McpEntry>()

  function open(tools: ToolDef[], ctx: () => ToolContext | null) {
    const token = randomBytes(24).toString('base64url')
    entries.set(token, { tools, ctx })
    return {
      token,
      url: `${baseUrl()}/mcp/${token}`,
      close: () => {
        entries.delete(token)
      },
    }
  }

  async function handle(req: Request, token: string): Promise<Response> {
    if (!isLocalRequest(req.headers)) return new Response('not found', { status: 404 })
    const entry = entries.get(token)
    if (!entry) return Response.json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unknown or closed igor tool session' }, id: null }, { status: 404 })
    if (req.method !== 'POST') {
      // Stateless: no standalone SSE stream and no sessions to delete.
      return new Response(null, { status: 405, headers: { Allow: 'POST' } })
    }
    const server = buildServer(entry, execute, req, heartbeatMs)
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    try {
      await server.connect(transport)
      return await transport.handleRequest(req)
    } catch (e) {
      log.error('MCP request failed', e)
      void server.close().catch(() => {})
      return Response.json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }, { status: 500 })
    }
  }

  function routes(): Hono {
    const app = new Hono()
    app.all('/mcp/:token', (c) => handle(c.req.raw, c.req.param('token')))
    return app
  }

  return { open, handle, routes, size: () => entries.size }
}
