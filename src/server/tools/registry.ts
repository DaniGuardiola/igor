// Tool registry: collects tools from providers (igor, scheduler, computer, connectors) per agent and
// runs them with approval gating, a live activity line, a timeout and error capture.
import type { Agent } from '@shared/types'
import { logger } from '../log'
import { withTimeout } from '../timeout'
import type { Services, ToolsService } from '../services'
import { activityLine } from '@shared/tool-labels'
import { describeCall, detailOf, needsApproval, truncate } from './policy'
import { notApproved } from './approvals'
import { errorResult, type ToolContext, type ToolDef, type ToolResult } from './types'

const log = logger('tools')

export const DEFAULT_TOOL_TIMEOUT_MS = 120_000
const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/

type Provider = (agent: Agent) => ToolDef[] | Promise<ToolDef[]>

export function createTools(s: Services): ToolsService {
  const providers: { origin: string; fn: Provider }[] = []

  async function forAgent(agent: Agent): Promise<ToolDef[]> {
    const out: ToolDef[] = []
    const seen = new Set<string>()
    for (const p of providers) {
      let tools: ToolDef[]
      try {
        tools = await withTimeout(
          Promise.resolve().then(() => p.fn(agent)),
          30_000,
          `tool provider "${p.origin}"`,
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
    try {
      if (ctx.signal.aborted) return errorResult('The run was stopped; the tool was not run.')

      const agent = s.agents.get(ctx.agentId)
      const mode = agent?.approvals ?? 'smart'
      const review = tool.review?.(input, ctx.agentId)
      // A proposed T3 answer needs confirmation even during a foreground conversation.
      if (review !== 'read' && needsApproval(tool, mode, ctx.userInitiated && !review)) {
        const answer = await s.approvals.request(ctx, {
          toolName: tool.name,
          title: review?.title ?? (await describeCall(tool, input)),
          detail: review?.detail ?? detailOf(input),
          effect: tool.effect,
        })
        if (answer !== 'approved') {
          return notApproved(answer, ctx)
        }
      }

      if (tool.origin !== 'igor') {
        try {
          ctx.activity(review === 'read' ? 'Checking T3 Code' : (tool.words?.doing ?? activityLine(tool.name) ?? (await describeCall(tool, input))))
        } catch {}
      }

      const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
      const ac = new AbortController()
      const signal = AbortSignal.any([ctx.signal, ac.signal])
      const deadline = pausableDeadline(timeoutMs, `${tool.name} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`, () => ac.abort(new Error('tool timeout')))
      const callCtx: ToolContext = {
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
