// Tool registry: collects tools from providers (igor, scheduler, computer, connectors) per agent and
// runs them with approval gating, a live activity line, a timeout and error capture.
import type { Agent } from '@shared/types'
import { settings } from '../config'
import { logger } from '../log'
import type { Services, ToolsService } from '../services'
import { createMcpEndpoints } from './mcp-endpoint'
import { describeCall, detailOf, needsApproval, truncate } from './policy'
import { errorResult, type ToolContext, type ToolDef, type ToolResult } from './types'
import { ownerName } from '../owner'

const log = logger('tools')

export const DEFAULT_TOOL_TIMEOUT_MS = 120_000
const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/

/**
 * Optional extra fields a ToolDef may carry (kept out of the shared contract on purpose):
 *  - timeoutMs: per-tool limit (computer/connector tools that legitimately take longer)
 *  - quiet: don't show an activity line for this tool (igor's own bookkeeping tools)
 */
export type ToolDefExtras = { timeoutMs?: number; quiet?: boolean }

/**
 * Extra field the registry puts on the ToolContext it hands to `tool.run`: pauses the per-call
 * deadline (e.g. while an MCP server waits on the owner's approval) and returns the resume function.
 * Time spent paused doesn't count. Read it through `pauseDeadline(ctx)`.
 * TODO(integrator): fold into ToolContext in tools/types.ts.
 */
export type DeadlineControl = { pauseDeadline?: () => () => void }

/** Pause the registry deadline of the call `ctx` belongs to; returns resume (a no-op without a deadline). */
export function pauseDeadline(ctx: ToolContext): () => void {
  try {
    return (ctx as ToolContext & DeadlineControl).pauseDeadline?.() ?? (() => {})
  } catch {
    return () => {}
  }
}
type Provider = (agent: Agent) => ToolDef[] | Promise<ToolDef[]>

export function createTools(s: Services): ToolsService {
  const providers: { origin: string; fn: Provider }[] = []
  const mcp = createMcpEndpoints(
    (tool, args, ctx) => execute(tool, args, ctx),
    () => `http://127.0.0.1:${settings().port}`,
  )

  async function forAgent(agent: Agent): Promise<ToolDef[]> {
    const out: ToolDef[] = []
    const seen = new Set<string>()
    for (const p of providers) {
      let tools: ToolDef[]
      try {
        tools = await withTimeout(
          Promise.resolve().then(() => p.fn(agent)),
          30_000,
          `tool provider "${p.origin}" took too long`,
        )
      } catch (e) {
        log.warn(`skipping tools from "${p.origin}" for ${agent.slug}: ${(e as Error)?.message ?? e}`)
        continue
      }
      for (const t of tools ?? []) {
        if (!t || !NAME_RE.test(t.name)) {
          log.warn(`skipping tool with invalid name from "${p.origin}": ${t?.name}`)
          continue
        }
        if (seen.has(t.name)) {
          log.warn(`duplicate tool name "${t.name}" from "${p.origin}"; keeping the first`)
          continue
        }
        seen.add(t.name)
        out.push(t)
      }
    }
    return out
  }

  async function execute(tool: ToolDef, args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    const extras = tool as ToolDef & ToolDefExtras
    try {
      if (ctx.signal.aborted) return errorResult('The run was stopped; the tool was not run.')

      const agent = s.agents.get(ctx.agentId)
      const mode = agent?.approvals ?? 'smart'
      if (needsApproval(tool, mode, ctx.userInitiated)) {
        const ok = await s.approvals.request(ctx, {
          toolName: tool.name,
          title: describeCall(tool, input),
          detail: detailOf(input),
          effect: tool.effect,
        })
        if (!ok) {
          return errorResult(
            ctx.signal.aborted
              ? `The run was stopped before ${ownerName()} answered; nothing was done.`
              : // stable "Not approved:" prefix: src/shared/tool-result.ts DENIED_RE matches it
                `Not approved: ${ownerName('The user')} declined this (or didn't answer in time), so it was not done. Don't retry unless they ask.`,
          )
        }
      }

      if (!extras.quiet && tool.origin !== 'igor') {
        try {
          ctx.activity(describeCall(tool, input))
        } catch {}
      }

      const timeoutMs = extras.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
      const ac = new AbortController()
      const signal = AbortSignal.any([ctx.signal, ac.signal])
      const deadline = pausableDeadline(timeoutMs, `${tool.name} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`, () => ac.abort(new Error('tool timeout')))
      const callCtx: ToolContext & DeadlineControl = {
        ...ctx,
        signal,
        markSent: () => ctx.markSent(),
        activity: (t: string) => ctx.activity(t),
        pauseDeadline: () => deadline.pause(),
      }
      const started = Date.now()
      try {
        const result = await Promise.race([tool.run(input, callCtx), deadline.expired])
        const ms = Date.now() - started
        if (ms > 10_000) log.info(`${tool.name} took ${ms} ms`)
        return normalize(result)
      } finally {
        deadline.clear()
        ac.abort()
      }
    } catch (e) {
      const msg = errMessage(e)
      log.warn(`tool ${tool.name} failed: ${msg}`)
      return errorResult(truncate(msg, 2000))
    }
  }

  return {
    addProvider(origin, provider) {
      providers.push({ origin, fn: provider })
    },
    forAgent,
    execute,
    openMcp(tools, ctx) {
      return mcp.open(tools, ctx)
    },
    mcpRoutes() {
      return mcp.routes()
    },
  }
}

function normalize(r: ToolResult | undefined | null): ToolResult {
  if (!r || !Array.isArray(r.content)) return { content: [{ type: 'text', text: r ? String(r) : 'Done.' }] }
  if (r.content.length === 0) return { ...r, content: [{ type: 'text', text: r.isError ? 'Failed.' : 'Done.' }] }
  return r
}

export function errMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name
  if (typeof e === 'string') return e
  try {
    return JSON.stringify(e)
  } catch {
    return String(e)
  }
}

/**
 * A deadline that can be paused (nested pauses count; the time spent paused doesn't count).
 * `expired` rejects with `message` when it runs out; `onTimeout` runs right after the rejection.
 */
export function pausableDeadline(ms: number, message: string, onTimeout?: () => void) {
  let timer: NodeJS.Timeout | undefined
  let remaining = ms
  let armedAt = 0
  let paused = 0
  let done = false
  let reject!: (e: Error) => void
  const expired = new Promise<never>((_, rej) => (reject = rej))
  expired.catch(() => {}) // only observed through a race
  const arm = () => {
    armedAt = Date.now()
    timer = setTimeout(
      () => {
        done = true
        reject(new Error(message))
        try {
          onTimeout?.()
        } catch {}
      },
      Math.max(0, remaining),
    )
  }
  arm()
  return {
    expired,
    pause(): () => void {
      if (done) return () => {}
      if (paused++ === 0) {
        clearTimeout(timer)
        remaining -= Date.now() - armedAt
      }
      let resumed = false
      return () => {
        if (resumed) return
        resumed = true
        if (--paused === 0 && !done) arm()
      }
    },
    clear() {
      done = true
      clearTimeout(timer)
    },
  }
}

/** Resolves/rejects with `p`, or rejects with `message` after `ms` (calling `onTimeout` first). */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first so the race is lost even if aborting makes the task settle at once.
      reject(new Error(message))
      try {
        onTimeout?.()
      } catch {}
    }, ms)
  })
  return Promise.race([p, t]).finally(() => clearTimeout(timer))
}
