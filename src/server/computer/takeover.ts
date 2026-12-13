// Takeovers: the agent asks the owner to use the computer themselves (captcha, login, 2FA, payment).
// Non-blocking: the agent's tool call returns at once; when the owner presses Done (or Can't) a message
// is posted into the agent's thread, which starts its next turn. While a takeover is open igor keeps
// /run/igor/takeover in the computer and the `browser` wrapper refuses, so the agent never fights the
// owner for the mouse (and never sees what they type).
import { randomBytes, randomUUID } from 'node:crypto'
import type { Takeover } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { bus } from '../bus'
import { getDb, now } from '../db'
import { logger } from '../log'
import type { Services } from '../services'
import { ownerName } from '../owner'

const log = logger('takeover')

/** an open takeover older than this is cancelled and the agent told */
export const TAKEOVER_TTL_MS = 24 * 60 * 60 * 1000

interface Row {
  id: string
  token: string
  agent_id: string
  thread_id: string
  reason: string
  status: Takeover['status']
  created_at: string
  ended_at: string | null
}

export const takeoverUrl = (token: string) => `/takeover/${token}`

/** in the computer while a takeover is open (a tmpfs: gone after a restart, so igor re-asserts it) */
export const TAKEOVER_FLAG = '/run/igor/takeover'

/** argv (run as root in the computer) that makes the flag match `open`: written with the reason, or removed */
export function takeoverFlagArgv(open: Pick<Takeover, 'reason'> | null): string[] {
  if (!open) return ['rm', '-f', TAKEOVER_FLAG]
  return ['sh', '-c', 'printf "%s\\n" "$1" > "$2.tmp" && mv -f "$2.tmp" "$2"', 'takeover-flag', open.reason, TAKEOVER_FLAG]
}

function toTakeover(r: Row): Takeover {
  return {
    id: r.id,
    agentId: r.agent_id,
    threadId: r.thread_id,
    reason: r.reason,
    status: r.status,
    url: takeoverUrl(r.token),
    createdAt: r.created_at,
  }
}

const OPEN = `status IN ('requested', 'active')`

export function byToken(token: string): Row | null {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null
  return (getDb().prepare('SELECT * FROM takeover WHERE token = ?').get(token) as Row | undefined) ?? null
}

/** the open takeover (requested or active), newest first; the computer is shared, so any agent's counts */
export function openTakeoverRow(agentId?: string): Row | null {
  const sql = agentId ? `SELECT * FROM takeover WHERE ${OPEN} AND agent_id = ? ORDER BY created_at DESC LIMIT 1` : `SELECT * FROM takeover WHERE ${OPEN} ORDER BY created_at DESC LIMIT 1`
  const stmt = getDb().prepare(sql)
  return ((agentId ? stmt.get(agentId) : stmt.get()) as Row | undefined) ?? null
}

export function openTakeover(): Takeover | null {
  const r = openTakeoverRow()
  return r ? toTakeover(r) : null
}

/** "<owner> finished on the computer: …" — the message the agent gets when a takeover ends */
export function finishText(outcome: 'done' | 'cant' | 'expired', reason: string, note?: string): string {
  const who = ownerName('The user')
  const n = note?.trim() ? ` Their note: "${note.trim()}"` : ''
  if (outcome === 'done') return `${who} finished on the computer: done (you had asked: ${reason}).${n} Take a fresh snapshot or screenshot before you continue; the page may have changed.`
  if (outcome === 'cant')
    return `${who} finished on the computer: they couldn't do it (you had asked: ${reason}).${n} Don't ask again for the same thing right away; find another way or tell them what's blocked.`
  return `Your request for ${ownerName()} to use the computer expired without an answer (you had asked: ${reason}). The computer is yours again.`
}

/** `onChange`: a takeover was requested, opened or ended (the computer's flag follows it) */
export function createTakeovers(s: Services, hooks: { onChange?: () => void } = {}) {
  const append = (threadId: string, t: Takeover) => {
    try {
      s.threads.appendEvent(threadId, null, { type: 'CUSTOM', name: IgorEvent.takeover, value: t, timestamp: Date.now() })
    } catch (e) {
      log.warn('could not append takeover event', e)
    }
  }

  const mainThreadOf = (agentId: string): string | null => {
    try {
      return s.agents.get(agentId)?.mainThreadId || null
    } catch (e) {
      log.warn('could not look up the main thread for a takeover', e)
      return null
    }
  }

  /**
   * Post the takeover's state to its thread and, when that is a task thread, to the agent's main
   * thread too, which shows the same card ("needs your hands") and must see it end.
   */
  const emit = (t: Takeover, mainThreadId: string | null = mainThreadOf(t.agentId)) => {
    append(t.threadId, t)
    if (mainThreadId && mainThreadId !== t.threadId) append(mainThreadId, { ...t, threadId: mainThreadId })
    bus.publish({ type: 'computer.changed' })
    try {
      hooks.onChange?.()
    } catch (e) {
      log.warn('takeover change hook failed', e)
    }
  }

  const setStatus = (r: Row, status: Takeover['status']): Row => {
    const ended = status === 'done' || status === 'cancelled' ? now() : null
    getDb().prepare('UPDATE takeover SET status = ?, ended_at = ? WHERE id = ?').run(status, ended, r.id)
    return { ...r, status, ended_at: ended }
  }

  return {
    /**
     * Ask the owner to take over. Re-uses an agent's open request instead of piling up links.
     * Returns the takeover and whether it is new.
     */
    request(opts: { agentId: string; threadId: string; mainThreadId: string; reason: string }): { takeover: Takeover; created: boolean } {
      const existing = openTakeoverRow(opts.agentId)
      if (existing) return { takeover: toTakeover(existing), created: false }
      const row: Row = {
        id: randomUUID(),
        token: randomBytes(24).toString('base64url'),
        agent_id: opts.agentId,
        thread_id: opts.threadId,
        reason: opts.reason.trim().slice(0, 500) || 'help on the computer',
        status: 'requested',
        created_at: now(),
        ended_at: null,
      }
      getDb()
        .prepare('INSERT INTO takeover (id, token, agent_id, thread_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, row.token, row.agent_id, row.thread_id, row.reason, row.status, row.created_at)
      const t = toTakeover(row)
      emit(t, opts.mainThreadId)
      return { takeover: t, created: true }
    },

    /** The owner opened the link: requested → active. */
    open(token: string): Takeover | null {
      const r = byToken(token)
      if (!r) return null
      if (r.status !== 'requested') return toTakeover(r)
      const t = toTakeover(setStatus(r, 'active'))
      emit(t)
      return t
    },

    /** The owner pressed Done / Can't (or the request expired). Idempotent: a second call changes nothing. */
    async finish(token: string, outcome: 'done' | 'cant' | 'expired', note?: string): Promise<Takeover | null> {
      const r = byToken(token)
      if (!r) return null
      if (r.status === 'done' || r.status === 'cancelled') return toTakeover(r)
      const t = toTakeover(setStatus(r, outcome === 'done' ? 'done' : 'cancelled'))
      emit(t)
      try {
        // an expired request isn't the owner acting: it must not count as them talking to the agent
        const source = outcome === 'expired' ? 'system' : 'takeover'
        await s.conversation.post(r.thread_id, { text: '', context: finishText(outcome, r.reason, note), source })
      } catch (e) {
        log.error('could not tell the agent the takeover ended', e)
      }
      return t
    },

    /** cancel open takeovers older than the TTL (called from the health loop) */
    async expireOld(): Promise<void> {
      const cutoff = new Date(Date.now() - TAKEOVER_TTL_MS).toISOString()
      const rows = getDb().prepare(`SELECT * FROM takeover WHERE ${OPEN} AND created_at < ?`).all(cutoff) as unknown as Row[]
      for (const r of rows) await this.finish(r.token, 'expired')
    },
  }
}

export type Takeovers = ReturnType<typeof createTakeovers>
