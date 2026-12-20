// igor's tools for Claude, delivered in-process: an SDK MCP server whose messages travel over the same
// stdio pipe as the conversation (docker exec), so no port and no tool token ever reaches the computer.
// Every call runs through the registry (approvals, activity, deadlines) with the current run's ctx.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { RESERVED_IDS } from '@shared/plugin'
import { getDb } from '../db'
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

/** How far back the calls go that put a plugin first */
const USED_MS = 14 * 24 * 60 * 60_000

/**
 * The plugins that don't fit: Claude sees only the names of their tools, and looks one up when it needs it (its ToolSearch).
 * What the assistant called most goes first, the smaller first when even; one plugin takes half the room at most.
 */
export function lookedUp(tools: ToolDef[], used = new Map<string, number>()): Set<string> {
  const size = new Map<string, number>()
  const calls = new Map<string, number>()
  for (const t of tools) {
    if (RESERVED_IDS.has(t.origin)) continue
    size.set(t.origin, (size.get(t.origin) ?? 0) + JSON.stringify(toMcpTool(t)).length)
    calls.set(t.origin, (calls.get(t.origin) ?? 0) + (used.get(t.name) ?? 0))
  }
  let room = ROOM
  const order = [...size].sort(([a, m], [b, n]) => calls.get(b)! - calls.get(a)! || m - n)
  return new Set(order.flatMap(([id, n]) => (n > Math.min(room, ROOM / 2) ? [id] : ((room -= n), []))))
}

/** How often each tool was called by an assistant lately, by name */
export function toolUse(agentId: string): Map<string, number> {
  const rows = getDb()
    .prepare(
      `SELECT p.value ->> '$.name' AS name, COUNT(*) AS n FROM message m JOIN thread t ON t.id = m.thread_id, json_each(m.parts) p
        WHERE t.agent_id = ? AND m.created_at > ? AND instr(m.parts, '"type":"tool"') AND p.value ->> '$.type' = 'tool' GROUP BY name`,
    )
    .all(agentId, new Date(Date.now() - USED_MS).toISOString()) as { name: string; n: number }[]
  return new Map(rows.map((r) => [r.name, r.n]))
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
export function igorSdkServer(
  name: string,
  tools: ToolDef[],
  execute: Execute,
  ctx: () => ToolContext | null,
  later = lookedUp(tools),
  heartbeatMs = PROGRESS_HEARTBEAT_MS,
): McpSdkServerConfigWithInstance {
  const server = new Server({ name, version: '0.2.0' }, { capabilities: { tools: {} } })
  const byName = new Map(tools.map((t) => [t.name, t]))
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
