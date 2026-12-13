// Approvals: a tool call that needs the owner's OK waits here until they answer on the web or Matrix,
// the run is stopped, or 30 minutes pass. Meanwhile the run doesn't count as one that's working.
import { nanoid } from 'nanoid'
import type { Approval, ToolEffect, ToolWords } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { bus } from '../bus'
import { getDb, now } from '../db'
import { logger } from '../log'
import type { ApprovalAnswer, ApprovalsService, Services } from '../services'
import { ownerName } from '../owner'
import { errorResult, type ToolContext, type ToolResult } from './types'

const log = logger('approvals')
export const APPROVAL_TIMEOUT_MS = 30 * 60_000

interface Row {
  id: string
  agent_id: string
  thread_id: string
  run_id: string | null
  tool_name: string
  title: string
  detail: string
  effect: string
  status: string
  always: number
  created_at: string
  resolved_at: string | null
  resolved_via: string | null
}

export function createApprovals(s: Services, opts: { timeoutMs?: number } = {}): ApprovalsService {
  const timeoutMs = opts.timeoutMs ?? APPROVAL_TIMEOUT_MS
  /** id → wake function of the waiting tool call (only approvals this process can still answer) */
  const waiters = new Map<string, (answer: ApprovalAnswer) => void>()
  const listeners = new Set<(a: Approval) => void>()
  let orphansExpired = false

  /** a tool of something connected can be let through for good; money and what can't be undone never, nor for one that asks before everything */
  const canAlways = (r: Row, words: ToolWords | null) => r.effect !== 'money' && r.effect !== 'destructive' && s.agents.get(r.agent_id)?.approvals !== 'always' && !!words

  const toApproval = (r: Row, words = s.connectors.words(r.tool_name)): Approval => ({
    id: r.id,
    agentId: r.agent_id,
    threadId: r.thread_id,
    runId: r.run_id,
    toolName: r.tool_name,
    title: r.title,
    detail: r.detail,
    effect: r.effect as ToolEffect,
    canAlways: canAlways(r, words),
    words,
    status: r.status as Approval['status'],
    always: r.always === 1,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    resolvedVia: r.resolved_via as Approval['resolvedVia'],
  })

  const getRow = (id: string) => getDb().prepare('SELECT * FROM approval WHERE id = ?').get(id) as Row | undefined

  /**
   * Rows left pending by a previous process can never be answered: mark them expired once, and
   * announce each (igor.approval + approvals.changed) so the web and Matrix close their cards.
   */
  function expireOrphans() {
    if (orphansExpired) return
    orphansExpired = true
    const rows = getDb().prepare("SELECT id FROM approval WHERE status = 'pending'").all() as { id: string }[]
    const stale = rows.filter((r) => !waiters.has(r.id))
    if (!stale.length) return
    const upd = getDb().prepare("UPDATE approval SET status = 'expired', resolved_at = ?, resolved_via = 'timeout' WHERE id = ? AND status = 'pending'")
    const expired: Approval[] = []
    for (const r of stale) {
      if (Number(upd.run(now(), r.id).changes) === 0) continue
      const row = getRow(r.id)
      if (row) expired.push(toApproval(row))
    }
    log.info(`expired ${stale.length} approval(s) left over from a previous run`)
    for (const a of expired) emit(a)
  }

  function append(threadId: string, runId: string | null, a: Approval) {
    try {
      s.threads.appendEvent(threadId, runId, { type: 'CUSTOM', name: IgorEvent.approval, value: a, timestamp: Date.now() })
    } catch (e) {
      log.warn('could not append approval event', e)
    }
  }

  /** In its own thread, and for a background task in the chat, too: that's where the owner looks. */
  function emit(a: Approval) {
    append(a.threadId, a.runId, a)
    const main = s.agents.get(a.agentId)?.mainThreadId
    if (main && main !== a.threadId) append(main, null, a)
    bus.publish({ type: 'approvals.changed', agentId: a.agentId })
  }

  /** Moves a pending row to its final state. Returns the updated approval, or null if it wasn't pending. */
  function finish(id: string, status: ApprovalAnswer, via: Approval['resolvedVia'], always = false): Approval | null {
    const res = getDb().prepare("UPDATE approval SET status = ?, always = ?, resolved_at = ?, resolved_via = ? WHERE id = ? AND status = 'pending'").run(status, Number(always), now(), via, id)
    if (Number(res.changes) === 0) return null
    const row = getRow(id)
    if (!row) return null
    const a = toApproval(row)
    emit(a)
    const wake = waiters.get(id)
    waiters.delete(id)
    wake?.(status)
    return a
  }

  return {
    request(ctx: ToolContext, a: { toolName: string; title: string; detail: string; effect: ToolEffect }): Promise<ApprovalAnswer> {
      expireOrphans()
      if (ctx.signal.aborted) return Promise.resolve('expired')
      const id = nanoid()
      const createdAt = now()
      getDb()
        .prepare(
          `INSERT INTO approval (id, agent_id, thread_id, run_id, tool_name, title, detail, effect, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .run(id, ctx.agentId, ctx.threadId, ctx.runId, a.toolName, a.title, a.detail, a.effect, createdAt)

      return new Promise<ApprovalAnswer>((resolve) => {
        let timer: NodeJS.Timeout | undefined
        const goOn = ctx.pause?.()
        const onAbort = () => finish(id, 'expired', 'timeout')
        waiters.set(id, (answer) => {
          clearTimeout(timer)
          goOn?.()
          ctx.signal.removeEventListener('abort', onAbort)
          resolve(answer)
        })
        timer = setTimeout(() => finish(id, 'expired', 'timeout'), timeoutMs)
        timer.unref?.()
        ctx.signal.addEventListener('abort', onAbort, { once: true })

        const row = getRow(id)!
        const approval = toApproval(row)
        emit(approval)
        for (const fn of listeners) {
          try {
            fn(approval)
          } catch (e) {
            log.warn('approval listener failed', e)
          }
        }
      })
    },

    get(id) {
      expireOrphans()
      const row = getRow(id)
      return row ? toApproval(row) : null
    },

    resolve(id, approved, via, always) {
      expireOrphans()
      return finish(id, approved ? 'approved' : 'denied', via, approved && always) ?? this.get(id)
    },

    pending(agentId?: string) {
      expireOrphans()
      const rows = (agentId
        ? getDb().prepare("SELECT * FROM approval WHERE status = 'pending' AND agent_id = ? ORDER BY created_at").all(agentId)
        : getDb().prepare("SELECT * FROM approval WHERE status = 'pending' ORDER BY created_at").all()) as unknown as Row[]
      return rows.map((r) => toApproval(r))
    },

    over(thread, { from, to, runIds }) {
      expireOrphans()
      const [column, of] = thread.kind === 'main' ? ['agent_id', thread.agentId] : ['thread_id', thread.id]
      const rows = getDb()
        .prepare(
          `SELECT * FROM approval WHERE ${column} = ? AND status != 'pending'
              AND (created_at BETWEEN ? AND ? OR run_id IN (SELECT value FROM json_each(?))) ORDER BY created_at`,
        )
        .all(of, from, to, JSON.stringify(runIds)) as unknown as Row[]
      return rows.map((r) => toApproval(r))
    },

    latestPending(agentId: string) {
      expireOrphans()
      const row = getDb().prepare("SELECT * FROM approval WHERE status = 'pending' AND agent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(agentId) as Row | undefined
      return row ? toApproval(row) : null
    },

    onRequested(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}

/** "Not approved:" is what DENIED_RE (src/shared/tool-result.ts) looks for */
export const notApproved = (answer: 'denied' | 'expired', ctx: Pick<ToolContext, 'signal'>): ToolResult =>
  errorResult(
    ctx.signal.aborted
      ? `The run was stopped before ${ownerName()} answered; nothing was done.`
      : `Not approved: ${answer === 'denied' ? `${ownerName('The user')} said no` : `${ownerName('The user')} didn't answer in time, which isn't a no`}, so it was not done. Don't retry unless they ask.`,
  )
