// igor's tools for Claude, delivered in-process: an SDK MCP server whose messages travel over the same
// stdio pipe as the conversation (docker exec), so no port and no tool token ever reaches the computer.
// Every call runs through the registry (approvals, activity, deadlines) with the current run's ctx.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { RESERVED_IDS } from '@shared/plugin'
import { logger } from '../log'
import type { ToolContext, ToolDef, ToolResult } from '../tools/types'

const log = logger('claude-mcp')

/** Claude's per-call limit for igor's tools: above the 30-minute approval wait, below the silence watchdog. */
export const IGOR_TOOL_TIMEOUT_MS = 45 * 60_000

/** How often a long tool call tells the client it is still alive (Claude Code drops calls silent for 300 s). */
const PROGRESS_HEARTBEAT_MS = 30_000

type Execute = (tool: ToolDef, args: unknown, ctx: ToolContext) => Promise<ToolResult>

/** What plugins' tools may take up in every conversation, in characters of JSON: about 15,000 tokens. GitHub's 51 tools take 20,000. */
const ROOM = 40_000

/**
 * The plugins that don't fit: Claude sees only the names of their tools, and looks one up when it needs it (its ToolSearch).
 * The small ones go first, so what it uses all the time, mail and the calendar, stays in view.
 */
export function lookedUp(tools: ToolDef[]): Set<string> {
  const size = new Map<string, number>()
  for (const t of tools) if (!RESERVED_IDS.has(t.origin)) size.set(t.origin, (size.get(t.origin) ?? 0) + JSON.stringify(toMcpTool(t)).length)
  let room = ROOM
  return new Set([...size].sort(([, a], [, b]) => a - b).flatMap(([id, n]) => ((room -= n) < 0 ? [id] : [])))
}

/** MCP `tools/list` entry for a ToolDef. */
function toMcpTool(t: ToolDef) {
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

/**
 * An SDK MCP server (`mcpServers: { igor: … }`) serving `tools`. `ctx` returns the context of the run
 * in progress, or null between runs (a call then fails without running).
 */
export function igorSdkServer(name: string, tools: ToolDef[], execute: Execute, ctx: () => ToolContext | null, heartbeatMs = PROGRESS_HEARTBEAT_MS): McpSdkServerConfigWithInstance {
  const server = new Server({ name, version: '0.2.0' }, { capabilities: { tools: {} } })
  const byName = new Map(tools.map((t) => [t.name, t]))
  const later = lookedUp(tools)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({ ...toMcpTool(t), ...(later.has(t.origin) ? {} : { _meta: { 'anthropic/alwaysLoad': true } }) })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const tool = byName.get(req.params.name)
    if (!tool) return { content: [{ type: 'text' as const, text: `Unknown tool "${req.params.name}".` }], isError: true }
    const run = ctx()
    if (!run) return { content: [{ type: 'text' as const, text: 'No run is active for this session; the tool was not run.' }], isError: true }
    // Stop the tool when Claude gives up on the call (interrupt, cancel) or the run stops.
    const signal = AbortSignal.any([run.signal, extra.signal])
    const callCtx: ToolContext = { ...run, signal, markSent: () => run.markSent(), activity: (t: string) => run.activity(t) }
    // Progress heartbeats keep slow calls (approvals, long connector work) from hitting client idle timeouts.
    const progressToken = req.params._meta?.progressToken
    let beats = 0
    const heartbeat =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: ++beats, message: `${tool.name} is still running` } }).catch(() => {})
          }, heartbeatMs)
    heartbeat?.unref?.()
    try {
      const result = await execute(tool, req.params.arguments ?? {}, callCtx)
      return { content: result.content, ...(result.isError ? { isError: true } : {}) }
    } catch (e) {
      log.warn(`${tool.name} failed`, e)
      return { content: [{ type: 'text' as const, text: `${tool.name} failed: ${(e as Error)?.message ?? e}` }], isError: true }
    } finally {
      if (heartbeat) clearInterval(heartbeat)
    }
  })
  // The SDK only needs connect()/close() from the instance; the low-level Server takes our JSON schemas as-is.
  return { type: 'sdk', name, timeout: IGOR_TOOL_TIMEOUT_MS, instance: server as unknown as McpSdkServerConfigWithInstance['instance'] }
}
