// The conversation actor: one queue per thread, at most one brain run per thread, a global cap on
// concurrent runs, brain sessions kept warm per thread, and the delivery rules for what reaches the owner.
import { nanoid } from 'nanoid'
import { cleanToolName } from '@shared/fold'
import type { Agent, BrainId, BrainStatus, Message, MessagePart, MessageSource, Thread } from '@shared/types'
import { IgorEvent } from '@shared/types'
import type { AguiEvent, BrainInput, BrainSession } from '../brains/types'
import type { ToolContext } from '../tools/types'
import type { ConversationService, IncomingMessage, Outbound, Services } from '../services'
import { bus } from '../bus'
import { getDb, kvGet, kvSet, now } from '../db'
import { logger } from '../log'
import { assignFileThread, getFiles, isImage, type StoredFile } from '../files'
import { RunFold } from './fold'
import { problem, shortError, soThat } from './problem'
import { redactSecrets, seesKey, type StoredSees } from '../agents/sees'
import { ownerName, ownerTimezone } from '../owner'
import { localParts, shortDay } from '../scheduler/time'

const log = logger('conversation')

export const nudgeText = () => `${ownerName()} hasn't seen your reply: text here stays private. If they should see it, call send_to_user now. If not, you're done.`

/** Sources that mean "a fresh message from the owner" */
const USER_SOURCES = new Set<MessageSource>(['web', 'matrix', 'takeover'])
/** Sources whose text the owner wrote themselves (a steered one is presented to the model as their words) */
const OWNER_WROTE = new Set<MessageSource>(['web', 'matrix'])

/** why a helper didn't finish */
const RESTARTED = 'igor restarted'

const SOURCE_LABEL: Record<MessageSource, string> = {
  web: 'web',
  matrix: 'matrix',
  schedule: 'scheduled task',
  watch: 'watch',
  agent: 'from another agent',
  system: 'igor',
  takeover: 'takeover',
}

export interface ConversationOptions {
  idleCloseMs?: number
  maxSessions?: number
  maxConcurrentRuns?: number
  runTimeLimitMs?: number
  /** how long to wait for a brain to wind down after an interrupt before abandoning the turn */
  interruptGraceMs?: number
  openTimeoutMs?: number
  controlTimeoutMs?: number
  /** how often background work waiting for its brain looks again (brains.changed also wakes it) */
  heldRetryMs?: number
}

interface QueuedInput {
  message: Message
  files: StoredFile[]
  /** kickoff: igor asks it to speak first (a hello); the owner is there, but didn't write */
  kind: 'message' | 'nudge' | 'kickoff'
  /**
   * the trigger a run started by this input gets, when it isn't the message's source: for nudges,
   * the trigger of the run being followed up; for a takeover note in a task thread, the trigger of
   * the thread's own work (the owner acted in the takeover view, not in this thread)
   */
  trigger?: MessageSource
}

/** the source that decides a run's trigger and priority */
const triggerOf = (q: QueuedInput): MessageSource => q.trigger ?? q.message.source

interface LiveRun {
  id: string
  trigger: MessageSource
  phase: 'preparing' | 'streaming' | 'finishing'
  /** inputs that arrived while the session was opening; they join the opening input */
  early: QueuedInput[]
  session: BrainSession | null
  sent: boolean
  interrupted: boolean
  abort: AbortController
  /** what it has done so far */
  fold: RunFold
  /** done once every message steered in so far was taken or refused: they go in one at a time, in order */
  steering: Promise<void>
  /** the owner wrote into this run (batch, early or steered): it's their turn, so its reply reaches them */
  ownerInput: boolean
  /** only a hello igor asked for: a failure stays in the app */
  kickoff: boolean
  /** inputs steered into the turn in progress; requeued if the run fails before answering them */
  steered: QueuedInput[]
}

interface Actor {
  threadId: string
  queue: QueuedInput[]
  run: LiveRun | null
  looping: boolean
}

interface SessionEntry {
  threadId: string
  /** brain|model|effort|approvals|connectors — a change reopens the session */
  key: string
  brain: BrainId
  session: BrainSession
  /** its plugins' tools that change something, or send it */
  acts: Set<string>
  busy: boolean
  idleTimer: NodeJS.Timeout | null
}

class TimeoutError extends Error {}

/** Resolve or reject within `ms`. If `p` settles late with a value, `onLate` cleans it up. */
function withTimeout<T>(p: Promise<T>, ms: number, what: string, onLate?: (v: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    const t = setTimeout(() => {
      done = true
      reject(new TimeoutError(`${what} took too long`))
    }, ms)
    p.then(
      (v) => {
        if (done) return onLate?.(v)
        done = true
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        if (done) return
        done = true
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

/** A counting semaphore; user-initiated work goes first, then FIFO. */
class Slots {
  private active = 0
  private seq = 0
  private waiters: { priority: number; seq: number; resolve: (release: () => void) => void }[] = []
  constructor(private max: number) {}

  get busy() {
    return this.active >= this.max
  }

  acquire(priority: number): Promise<() => void> {
    return new Promise((resolve) => {
      this.waiters.push({ priority, seq: this.seq++, resolve })
      this.waiters.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
      this.pump()
    })
  }

  private pump() {
    while (this.active < this.max && this.waiters.length) {
      const w = this.waiters.shift()!
      this.active++
      let released = false
      w.resolve(() => {
        if (released) return
        released = true
        this.active--
        this.pump()
      })
    }
  }

  /** shutdown: let every waiter through (they see `stopping` and leave) */
  drain() {
    this.max = Number.MAX_SAFE_INTEGER
    this.pump()
  }
}

function formatShort(d: Date, timezone: string): string {
  try {
    return `${shortDay(d, timezone)} ${localParts(d, timezone).time}`
  } catch {
    return d.toISOString()
  }
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** "[matrix · Sat 6 Dec 10:42]" or, for a message that waited, "[web · sent Sat 6 Dec 10:42 · now 10:50]" */
export function inputHeader(m: Pick<Message, 'source' | 'createdAt'>, nowDate = new Date(), timezone = 'UTC'): string {
  const label = SOURCE_LABEL[m.source] ?? m.source
  const sent = new Date(m.createdAt)
  const sentLabel = formatShort(sent, timezone)
  if (nowDate.getTime() - sent.getTime() > 2 * 60_000) {
    return `[${label} · sent ${sentLabel} · now ${formatShort(nowDate, timezone)}]`
  }
  return `[${label} · ${sentLabel}]`
}

/** The brain input for one or more queued messages (each with its header line). */
export function buildBrainInput(items: { message: Message; files: StoredFile[] }[], timezone: string, nowDate = new Date()): BrainInput {
  const blocks: string[] = []
  const images: { path: string; mime: string }[] = []
  for (const { message, files } of items) {
    const text = message.parts
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim()
    const lines = [inputHeader(message, nowDate, timezone)]
    if (message.context) lines.push(message.context)
    if (text) lines.push(text)
    for (const f of files) {
      if (isImage(f.mime)) {
        images.push({ path: f.path, mime: f.mime })
        lines.push(`[image attached: ${f.name}]`)
      } else {
        lines.push(`[file attached: ${f.name} (${f.mime}, ${sizeLabel(f.size)}) at ${f.path}]`)
      }
    }
    blocks.push(lines.join('\n'))
  }
  return images.length ? { text: blocks.join('\n\n'), images } : { text: blocks.join('\n\n') }
}

const brainName = (brain: BrainId) => (brain === 'chatgpt' ? 'ChatGPT' : 'Claude')

/** Turn a thrown brain/setup error into one calm line for the thread. */
function describeError(e: unknown, brain: BrainId): string {
  const name = brainName(brain)
  const msg = e instanceof Error ? e.message : String(e)
  if (e instanceof TimeoutError) return `${name} didn’t respond in time (${msg}). Try again in a moment.`
  // brains already phrase their errors for people ("Claude is signed out — …"): keep those as they are
  if (/^(claude|chatgpt|codex)\b/i.test(msg)) return shortError(msg.slice(0, 500))
  return `${name} hit a problem: ${msg.slice(0, 500)}`
}

export function createConversation(
  s: Services,
  opts: ConversationOptions = {},
): ConversationService & {
  /** test/diagnostics: number of open brain sessions */
  openSessions(): number
} {
  const idleCloseMs = opts.idleCloseMs ?? 10 * 60_000
  const maxSessions = opts.maxSessions ?? 4
  const runTimeLimitMs = opts.runTimeLimitMs ?? 2 * 60 * 60_000
  const interruptGraceMs = opts.interruptGraceMs ?? 15_000
  const openTimeoutMs = opts.openTimeoutMs ?? 90_000
  const controlTimeoutMs = opts.controlTimeoutMs ?? 10_000
  const heldRetryMs = opts.heldRetryMs ?? 60_000

  const actors = new Map<string, Actor>()
  const sessions = new Map<string, SessionEntry>() // insertion order = LRU order
  const slots = new Slots(opts.maxConcurrentRuns ?? 3)
  const outboundFns = new Set<(o: Outbound) => void>()
  /** threads whose background work waits for a brain, and for which */
  const held = new Map<string, BrainId>()
  /** agents already told their background work waits, and for which brain */
  const heldNoticed = new Map<string, BrainId>()
  let heldTimer: NodeJS.Timeout | null = null
  let stopping = false

  const db = () => getDb()
  const tz = () => ownerTimezone()

  queueMicrotask(recoverCutOff)
  const offBus = bus.on((e) => {
    if (e.type === 'brains.changed' || e.type === 'computer.changed') void resumeHeld()
  })

  // ── helpers ──────────────────────────────────────────────────────────────

  function custom(threadId: string, runId: string | null, name: string, value: unknown) {
    try {
      s.threads.appendEvent(threadId, runId, { type: 'CUSTOM', name, value })
    } catch (e) {
      log.warn(`could not append ${name} event`, e)
    }
  }

  function emitOutbound(o: Outbound) {
    for (const fn of outboundFns) {
      try {
        fn(o)
      } catch (e) {
        log.warn('outbound listener failed', e)
      }
    }
  }

  function actorFor(threadId: string): Actor {
    let a = actors.get(threadId)
    if (!a) {
      a = { threadId, queue: [], run: null, looping: false }
      actors.set(threadId, a)
    }
    return a
  }

  function forgetIfIdle(a: Actor) {
    if (!a.run && !a.queue.length && !a.looping) actors.delete(a.threadId)
  }

  function changed(threadId: string) {
    const agentId = s.threads.get(threadId)?.agentId
    if (agentId) bus.publish({ type: 'thread.changed', threadId, agentId })
  }

  /** what waits goes in the order it came in, whatever happened to it on the way */
  function enqueue(a: Actor, ...items: QueuedInput[]) {
    a.queue = [...a.queue, ...items].sort((x, y) => x.message.createdAt.localeCompare(y.message.createdAt))
  }

  const working = (a: Actor) => !!a.run || (a.queue.length > 0 && !held.has(a.threadId))
  const isBackground = (src: MessageSource) => src === 'schedule' || src === 'watch'

  /** whether an input still waits for a turn that takes it: after a restart those go on */
  function setWaits(items: QueuedInput[], waits: boolean) {
    for (const { message } of items)
      db()
        .prepare('UPDATE message SET waits = ? WHERE id = ?')
        .run(waits ? 1 : 0, message.id)
  }

  /** a stored message, as a turn takes it */
  function inputOf(message: Message): QueuedInput {
    const files = getFiles(message.parts.flatMap((p) => (p.type === 'file' ? [p.fileId] : [])))
    const thread = message.source === 'takeover' ? s.threads.get(message.threadId) : null
    return { message, files, kind: 'message', ...(thread?.kind === 'task' ? { trigger: takeoverTrigger(thread) } : {}) }
  }

  /** Runs still "running" when igor stopped or was killed: mark them interrupted and say so. What no turn had taken yet goes on. */
  function recoverCutOff() {
    let waiting: Message[] = []
    try {
      // before anybody is told anything, which waits, too
      waiting = stillWaiting()
      const stale = db().prepare(`SELECT id, thread_id, trigger FROM run WHERE status = 'running'`).all() as { id: string; thread_id: string; trigger: MessageSource }[]
      if (stale.length) {
        const ts = now()
        db().prepare(`UPDATE run SET status = 'interrupted', error = ?, ended_at = ? WHERE status = 'running'`).run(RESTARTED, ts)
        db().prepare(`UPDATE thread SET status = 'idle' WHERE status = 'running'`).run()
        for (const threadId of new Set(stale.map((r) => r.thread_id))) {
          if (!s.threads.get(threadId)) continue
          const runId = stale.findLast((r) => r.thread_id === threadId)!.id
          deliver(threadId, { role: 'system', parts: problem('igor restarted, so this didn’t finish.'), source: 'system', runId })
          // whoever saw it start sees it end
          for (const r of stale) if (r.thread_id === threadId) custom(threadId, r.id, IgorEvent.run, { runId: r.id, status: 'interrupted', at: ts })
        }
        // one that goes on with what waits for it says itself what came of it; what the owner wrote to it is between the two
        tellCutOff(stale.filter((r) => !waiting.some((m) => m.threadId === r.thread_id && !USER_SOURCES.has(m.source))))
        log.info(`marked ${stale.length} unfinished runs as interrupted`)
      }
    } catch (e) {
      log.warn('could not end what the restart cut off', e)
    }
    for (const m of waiting) {
      const a = actorFor(m.threadId)
      if (a.queue.some((q) => q.message.id === m.id)) continue
      enqueue(a, inputOf(m))
      pump(a)
    }
    if (waiting.length) log.info(`${waiting.length} messages from before the restart go on`)
  }

  /** What no turn had taken when igor stopped, unless that's days ago. */
  function stillWaiting(): Message[] {
    const since = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString()
    const rows = db().prepare('SELECT id FROM message WHERE waits = 1 AND created_at > ? ORDER BY created_at, rowid').all(since) as { id: string }[]
    return rows.map((r) => s.threads.findMessage(r.id)!)
  }

  const nameOf = (t: Thread) => (t.kind === 'task' && t.title ? `“${t.title}”` : 'a background task')

  /** Tasks a restart cut off: not run again (they may have half-acted), but the owner hears which, once, and of a helper whoever started it. */
  function tellCutOff(stale: { id: string; thread_id: string; trigger: MessageSource }[]) {
    const byAgent = new Map<string, { runId: string; name: string }[]>()
    for (const r of stale) {
      const t = s.threads.get(r.thread_id)
      if (t?.parentThreadId && !USER_SOURCES.has(r.trigger)) reportToParent(t, 'was stopped', RESTARTED)
      if (!t || t.kind !== 'task' || t.parentThreadId || !isBackground(r.trigger)) continue
      byAgent.set(t.agentId, [...(byAgent.get(t.agentId) ?? []), { runId: r.id, name: nameOf(t) }])
    }
    for (const [agentId, cut] of byAgent) {
      const mainThreadId = s.agents.get(agentId)?.mainThreadId
      if (!mainThreadId) continue
      const one = cut.length === 1 ? cut[0] : null
      const text = soThat(RESTARTED, one ? `${one.name} didn’t finish` : `these didn’t finish: ${cut.map((c) => c.name).join(', ')}`)
      deliver(mainThreadId, { role: 'system', parts: problem(text), source: 'system', runId: one?.runId, push: true })
    }
  }

  // ── background work waits while its brain can't work ───────────────────────

  async function brainStatus(brain: BrainId): Promise<BrainStatus | null> {
    try {
      return await withTimeout(
        Promise.resolve().then(() => s.brains.get(brain).status()),
        controlTimeoutMs,
        'checking the brain',
      )
    } catch (e) {
      log.warn(`could not check ${brain}`, e)
      return null
    }
  }

  /** unknown: the run says what's wrong, if anything. Waiting (the computer isn't up): a turn starts it */
  const cantWork = (st: BrainStatus | null): st is BrainStatus => !!st && st.state !== 'ready' && st.state !== 'waiting'

  /** Holds the thread's background work while its agent's brain isn't ready; says so once per agent and outage. */
  async function waitsForBrain(a: Actor): Promise<boolean> {
    const thread = s.threads.get(a.threadId)
    const agent = thread && s.agents.get(thread.agentId)
    if (!agent || !a.queue.length) return false
    const st = await brainStatus(agent.brain)
    if (st?.state === 'ready') heldNoticed.delete(agent.id)
    if (!cantWork(st) || !a.queue.length) return false
    held.set(a.threadId, agent.brain)
    changed(a.threadId)
    if (heldNoticed.get(agent.id) !== agent.brain && agent.mainThreadId) {
      heldNoticed.set(agent.id, agent.brain)
      const name = brainName(agent.brain)
      const why = st.state === 'signed_out' ? `${name} is signed out` : (st.detail ?? `${name} can’t work right now`)
      deliver(agent.mainThreadId, { role: 'system', parts: problem(soThat(why, `${nameOf(thread)} is waiting`)), source: 'system', push: true })
    }
    syncHeldTimer()
    return true
  }

  async function resumeHeld() {
    if (stopping || (!held.size && !heldNoticed.size)) return
    const out = new Set<BrainId>()
    for (const brain of new Set([...held.values(), ...heldNoticed.values()])) {
      const st = await brainStatus(brain)
      if (cantWork(st)) out.add(brain)
      if (st?.state === 'ready') for (const [agentId, b] of heldNoticed) if (b === brain) heldNoticed.delete(agentId)
    }
    for (const [id, brain] of held) {
      // it may have another one by now
      if (out.has(brain) && s.agents.get(s.threads.get(id)?.agentId ?? '')?.brain === brain) continue
      held.delete(id)
      changed(id)
      const a = actors.get(id)
      if (a) pump(a)
    }
    syncHeldTimer()
  }

  function syncHeldTimer() {
    if ((held.size || heldNoticed.size) && !stopping) {
      if (heldTimer) return
      heldTimer = setInterval(() => void resumeHeld(), heldRetryMs)
      heldTimer.unref()
    } else if (heldTimer) {
      clearInterval(heldTimer)
      heldTimer = null
    }
  }

  /** the computer's memory peak when each run started (a run that raised it shows as a positive delta) */
  const memAtStart = new Map<string, Promise<{ peak: number; current: number } | null>>()
  const sampleMemory = () => (s.computer.memorySample ? s.computer.memorySample().catch(() => null) : Promise.resolve(null))

  function insertRun(id: string, threadId: string, trigger: MessageSource) {
    db().prepare(`INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES (?, ?, ?, 'running', ?)`).run(id, threadId, trigger, now())
    memAtStart.set(id, sampleMemory())
  }

  function keepActed(id: string, threadId: string) {
    db().prepare('UPDATE run SET acted = coalesce((SELECT acted FROM run WHERE thread_id = ? AND id != ? ORDER BY started_at DESC, rowid DESC LIMIT 1), 0) WHERE id = ?').run(threadId, id, id)
  }

  function endRun(id: string, status: 'done' | 'error' | 'interrupted', error: string | null) {
    db().prepare('UPDATE run SET status = ?, error = ?, ended_at = ? WHERE id = ?').run(status, error, now(), id)
    const start = memAtStart.get(id)
    memAtStart.delete(id)
    // per-turn container memory (leaks show up as a trend); best effort, never holds the run up
    if (start)
      void Promise.all([start, sampleMemory()]).then(([a, b]) => {
        if (!b) return
        try {
          db()
            .prepare('UPDATE run SET mem_peak_bytes = ?, mem_peak_delta_bytes = ? WHERE id = ?')
            .run(b.peak, a ? Math.max(0, b.peak - a.peak) : null, id)
        } catch (e) {
          log.debug('could not store the run memory', e)
        }
      })
  }

  /** "What it sees": the prompt and tools of the session that just opened (the prompt holds no secrets) */
  function storeSees(agent: Agent, systemPrompt: string, tools: { name: string; origin: string; effect: StoredSees['tools'][number]['effect'] }[]) {
    try {
      const rec: StoredSees = { systemPrompt: redactSecrets(systemPrompt), openedAt: now(), brain: agent.brain, model: agent.model, tools, reported: null }
      kvSet(seesKey(agent.id), rec)
    } catch (e) {
      log.debug('could not store what the agent sees', e)
    }
  }
  function storeReported(agent: Agent, info: { tools: string[]; model?: string }) {
    try {
      const rec = kvGet<StoredSees>(seesKey(agent.id))
      if (rec) kvSet(seesKey(agent.id), { ...rec, reported: info.tools, model: info.model || rec.model } satisfies StoredSees)
    } catch {}
  }

  function storeInput(threadId: string, msg: IncomingMessage, role: 'user' | 'system'): Message {
    const files = getFiles(msg.fileIds)
    const parts: MessagePart[] = []
    const text = msg.text.trim()
    if (text) parts.push({ type: 'text', text })
    for (const f of files) {
      assignFileThread(f.id, threadId)
      parts.push({ type: 'file', fileId: f.id, name: f.name, mime: f.mime, size: f.size })
    }
    const message = s.threads.addMessage({
      id: msg.id,
      threadId,
      role: parts.length ? role : 'system',
      parts,
      source: msg.source,
      runId: null,
      context: msg.context,
      fromAgent: msg.fromAgent,
      externalId: msg.externalId,
      waits: true,
    })
    if (parts.length) {
      custom(threadId, null, IgorEvent.userMessage, message)
      // they answer in the chat, so they have read it
      if (OWNER_WROTE.has(msg.source)) s.threads.markRead(threadId, message.createdAt)
      changed(threadId)
    }
    return message
  }

  // ── sessions ─────────────────────────────────────────────────────────────

  // a connector's revision changes when the owner edits it (tool rules, on/off, how it runs), so the
  // next turn opens a session with the new tool list instead of the one captured earlier
  // so does the agent's own revision (the owner edited its name, description or instructions)
  const sessionKey = (a: Agent) =>
    [
      a.brain,
      a.model,
      a.effort,
      a.approvals,
      [...a.connectors]
        .sort()
        .map((id) => `${id}@${s.connectors.revision(id)}`)
        .join(','),
      s.agents.revision?.(a.id) ?? 0,
    ].join('|')

  function scheduleIdleClose(entry: SessionEntry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null
      if (!entry.busy) void closeSession(entry, 'idle')
    }, idleCloseMs)
    entry.idleTimer.unref()
  }

  async function closeSession(entry: SessionEntry, why: string) {
    if (sessions.get(entry.threadId) === entry) sessions.delete(entry.threadId)
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    entry.idleTimer = null
    try {
      await withTimeout(
        Promise.resolve().then(() => entry.session.close()),
        controlTimeoutMs,
        'closing the brain session',
      )
    } catch (e) {
      log.warn(`closing session for ${entry.threadId} failed`, e)
    }
    log.debug(`closed session for ${entry.threadId} (${why})`)
  }

  async function makeRoom() {
    while (sessions.size >= maxSessions) {
      const victim = [...sessions.values()].find((e) => !e.busy)
      if (!victim) return // every session is mid-run; allow going over briefly
      await closeSession(victim, 'least recently used')
    }
  }

  async function acquireSession(thread: Thread, agent: Agent): Promise<SessionEntry> {
    const key = sessionKey(agent)
    const existing = sessions.get(thread.id)
    if (existing && existing.key === key) {
      if (existing.idleTimer) clearTimeout(existing.idleTimer)
      existing.idleTimer = null
      sessions.delete(thread.id) // move to the most-recent end
      sessions.set(thread.id, existing)
      return existing
    }
    if (existing) await closeSession(existing, 'agent settings changed')
    await makeRoom()

    const brain = s.brains.get(agent.brain)
    const tools = await withTimeout(
      Promise.resolve().then(() => s.tools.forAgent(agent)),
      openTimeoutMs,
      'loading tools',
    )
    const prev = s.threads.getSession(thread.id)
    const systemPrompt = s.agents.buildSystemPrompt(agent, { threadKind: thread.kind })
    storeSees(
      agent,
      systemPrompt,
      tools.map((t) => ({ name: t.name, origin: t.origin, effect: t.effect })),
    )
    const session = await withTimeout(
      Promise.resolve().then(() =>
        brain.open({
          threadId: thread.id,
          agentId: agent.id,
          resumeSessionId: prev.brain === agent.brain ? prev.sessionId : null,
          model: agent.model,
          effort: agent.effort,
          systemPrompt,
          tools,
          onInit: (info) => storeReported(agent, info),
          onSessionId: (id) => {
            try {
              s.threads.setSession(thread.id, agent.brain, id)
            } catch (e) {
              log.warn('could not store session id', e)
            }
          },
        }),
      ),
      openTimeoutMs,
      'starting the brain',
      (late) => void late.close().catch(() => {}),
    )
    const acts = new Set(tools.filter((t) => t.words && t.effect !== 'read').map((t) => t.name))
    const entry: SessionEntry = { threadId: thread.id, key, brain: agent.brain, session, acts, busy: false, idleTimer: null }
    sessions.set(thread.id, entry)
    return entry
  }

  // ── runs ─────────────────────────────────────────────────────────────────

  function pump(a: Actor) {
    if (a.looping || stopping || !a.queue.length) return
    void loop(a)
  }

  async function loop(a: Actor) {
    a.looping = true
    try {
      while (a.queue.length && !stopping) {
        const ownerTurn = () => a.queue.some((q) => USER_SOURCES.has(triggerOf(q)))
        const priority = ownerTurn() ? 0 : 1
        if (slots.busy) {
          custom(a.threadId, null, IgorEvent.activity, { runId: null, text: 'Waiting for another task to finish' })
          changed(a.threadId)
        }
        const release = await slots.acquire(priority)
        try {
          if (stopping) break
          if (!ownerTurn() && (await waitsForBrain(a)) && !ownerTurn()) break
          held.delete(a.threadId)
          let batch = a.queue.splice(0)
          // the owner wrote: that turn is theirs, and a reminder about a private turn must not ride along with it
          if (hasOwner(batch)) batch = batch.filter((b) => b.kind !== 'nudge')
          setWaits(batch, false)
          if (batch.length) await executeRun(a, batch)
        } catch (e) {
          log.error(`run loop failed for ${a.threadId}`, e)
        } finally {
          a.run = null
          release()
        }
      }
    } finally {
      a.looping = false
      if (a.queue.length && !stopping && !held.has(a.threadId)) pump(a)
      else forgetIfIdle(a)
    }
  }

  /** Consume the brain's stream; returns 'abandoned' if it didn't wind down after an interrupt. */
  async function consume(iterable: AsyncIterable<AguiEvent>, live: LiveRun, onEvent: (ev: AguiEvent) => void) {
    const it = iterable[Symbol.asyncIterator]()
    let graceTimer: NodeJS.Timeout | null = null
    let onAbort: (() => void) | null = null
    const abandoned = new Promise<'abandoned'>((resolve) => {
      onAbort = () => {
        graceTimer = setTimeout(() => resolve('abandoned'), interruptGraceMs)
        graceTimer.unref()
      }
      if (live.abort.signal.aborted) onAbort()
      else live.abort.signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      while (true) {
        const r = await Promise.race([it.next(), abandoned])
        if (r === 'abandoned') {
          void Promise.resolve()
            .then(() => it.return?.())
            .catch(() => {})
          return 'abandoned' as const
        }
        if (r.done) return 'ended' as const
        onEvent(r.value)
      }
    } finally {
      if (graceTimer) clearTimeout(graceTimer)
      if (onAbort) live.abort.signal.removeEventListener('abort', onAbort)
    }
  }

  async function interruptRun(live: LiveRun, why: string) {
    if (live.interrupted) return
    live.interrupted = true
    log.info(`interrupting run ${live.id} (${why})`)
    live.abort.abort()
    if (live.session && live.phase === 'streaming') {
      try {
        await withTimeout(
          Promise.resolve().then(() => live.session!.interrupt()),
          controlTimeoutMs,
          'stopping the brain',
        )
      } catch (e) {
        log.warn(`interrupt of run ${live.id} failed`, e)
      }
    }
  }

  function pickTrigger(batch: QueuedInput[]): MessageSource {
    const nudge = batch.find((b) => b.kind === 'nudge')
    if (nudge?.trigger) return nudge.trigger
    return triggerOf(batch.find((b) => USER_SOURCES.has(triggerOf(b))) ?? batch[0])
  }

  const hasOwner = (items: QueuedInput[]) => items.some((b) => USER_SOURCES.has(b.message.source))
  /** a main-thread turn nobody started from the owner's side: what it says stays private, only send_to_user reaches them */
  const isPrivate = (thread: Thread, live: LiveRun) => thread.kind === 'main' && !USER_SOURCES.has(live.trigger) && !live.ownerInput

  /**
   * The trigger for a takeover note posted to a task thread: that of the thread's latest run (the
   * one that asked, or the work it belongs to), so delivery, approvals and the helper guard keep the
   * background rules. On the main thread a takeover note stays 'takeover' (the owner acted for it).
   */
  function takeoverTrigger(thread: Thread): MessageSource {
    try {
      const row = db().prepare(`SELECT trigger FROM run WHERE thread_id = ? AND trigger != 'takeover' ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(thread.id) as
        | { trigger: MessageSource }
        | undefined
      if (row?.trigger) return row.trigger
    } catch (e) {
      log.warn('could not look up the task thread trigger', e)
    }
    return thread.parentThreadId ? 'agent' : 'system'
  }

  async function executeRun(a: Actor, batch: QueuedInput[]) {
    const thread = s.threads.get(a.threadId)
    if (!thread) return
    const agent = s.agents.get(thread.agentId)
    if (!agent) return
    const trigger = pickTrigger(batch)
    const isNudge = batch.some((b) => b.kind === 'nudge')
    const userInitiated = USER_SOURCES.has(trigger)
    const runId = nanoid(16)
    const live: LiveRun = {
      id: runId,
      trigger,
      phase: 'preparing',
      early: [],
      session: null,
      sent: false,
      interrupted: false,
      abort: new AbortController(),
      fold: new RunFold(),
      steering: Promise.resolve(),
      ownerInput: hasOwner(batch),
      kickoff: batch.every((b) => b.kind === 'kickoff'),
      steered: [],
    }
    insertRun(runId, thread.id, trigger)
    // it goes on with what the last one did
    if (isNudge || batch[0].message.source === 'takeover') keepActed(runId, thread.id)
    a.run = live
    s.threads.setStatus(thread.id, 'running')
    custom(thread.id, runId, IgorEvent.run, { runId, status: 'running', ...(isPrivate(thread, live) ? { private: true } : {}) })

    const ctx: ToolContext = {
      agentId: agent.id,
      threadId: thread.id,
      mainThreadId: agent.mainThreadId,
      runId,
      trigger,
      userInitiated,
      signal: live.abort.signal,
      markSent: () => {
        changed(thread.id)
        if (live.sent) return
        live.sent = true
        try {
          db().prepare('UPDATE run SET sent_to_user = 1 WHERE id = ?').run(runId)
        } catch (e) {
          log.warn('could not mark run as sent', e)
        }
      },
      activity: (text) => custom(thread.id, runId, IgorEvent.activity, { runId, text: String(text ?? '').slice(0, 200) }),
    }

    const { fold } = live
    // an action card streams to the web as soon as its show_action call went through
    fold.onAction = (toolCallId, part) => custom(thread.id, runId, IgorEvent.action, { runId, toolCallId, part })
    let status: 'done' | 'error' | 'interrupted' = 'done'
    let error: string | null = null
    let entry: SessionEntry | null = null
    let brokenSession = false
    /** the owner's change notes this turn carries: put back if it fails, so the next turn still hears them */
    let notes: Record<string, string> | null = null
    const limit = setTimeout(() => void interruptRun(live, 'time limit'), runTimeLimitMs)
    limit.unref()

    try {
      entry = await acquireSession(thread, agent)
      entry.busy = true
      live.session = entry.session
      if (live.interrupted) throw new Error('interrupted')
      const early = live.early.splice(0)
      setWaits(early, false)
      if (hasOwner(early)) ownerJoined(thread, live)
      const input = buildBrainInput([...batch, ...early], tz())
      // what the owner changed about the agent by hand since its last turn here
      notes = thread.kind === 'main' ? (s.agents.takeNotes?.(agent.id) ?? null) : null
      const noteLines = notes ? Object.values(notes) : []
      if (noteLines.length) input.text = `[igor · changes the owner made]\n${noteLines.join('\n')}\n\n${input.text}`
      live.phase = 'streaming'
      const outcome = await consume(entry.session.send(input, { runId, ctx }), live, (ev) => {
        if (ev.type === 'TOOL_CALL_START') {
          // kept with the call, so it reads the same everywhere, also when the plugin is gone
          const words = s.connectors.words(cleanToolName(String(ev.toolCallName ?? '')))
          if (words) ev = { ...ev, words }
        }
        if (ev.type === 'RUN_ERROR' && typeof ev.message === 'string') ev = { ...ev, message: shortError(ev.message) }
        s.threads.appendEvent(thread.id, runId, ev)
        fold.add(ev)
      })
      if (outcome === 'abandoned') brokenSession = true
      if (fold.error && !live.interrupted) {
        status = 'error'
        error = fold.error
      }
    } catch (e) {
      if (!live.interrupted) {
        status = 'error'
        error = describeError(e, agent.brain)
        log.warn(`run ${runId} failed`, e)
        brokenSession = true
      } else if (live.phase === 'streaming') {
        brokenSession = true
      }
    } finally {
      clearTimeout(limit)
      live.phase = 'finishing'
    }
    if (live.interrupted) status = 'interrupted'
    // nothing joins anymore; what was on its way in is part of this turn, or waits for the next
    await live.steering

    // Inputs that never got an answer go back on the queue, ahead of anything newer: on an error,
    // what was still waiting to join and what was steered in (the failed turn or the closed session
    // dropped it); on a stop, only what never reached the brain (steered input was part of the
    // stopped turn, like the rest of it).
    const unanswered = status === 'error' ? [...live.early.splice(0), ...live.steered] : status === 'interrupted' ? live.early.splice(0) : []
    setWaits(unanswered, true)
    enqueue(a, ...unanswered)
    if (status === 'error' && notes && Object.keys(notes).length) {
      try {
        s.agents.restoreNotes(agent.id, notes)
      } catch (e) {
        log.warn('could not put the change notes back', e)
      }
    }

    if (entry) {
      entry.busy = false
      if (brokenSession || status === 'error') void closeSession(entry, status === 'error' ? 'error' : 'abandoned')
      else scheduleIdleClose(entry)
    }

    // the folded assistant message. A private turn's text is kept as a note: the owner sees what it sent, not this
    const quiet = isPrivate(thread, live)
    const parts = fold.result({ interrupted: status === 'interrupted' }).map((p) => (quiet && p.type === 'text' ? { ...p, private: true as const } : p))
    const finalText = status === 'done' ? fold.finalText() : ''
    let message: Message | null = null
    if (parts.length) {
      try {
        message = s.threads.addMessage({ threadId: thread.id, role: 'assistant', parts, source: trigger, runId })
        custom(thread.id, runId, IgorEvent.message, message)
      } catch (e) {
        log.error('could not store the assistant message', e)
      }
    }
    // the owner's turn in the main chat: its reply goes everywhere they talk to it (web and Matrix)
    const everywhere = thread.kind === 'main' && !quiet
    if (status === 'error' && error) {
      const notice = deliver(thread.id, { role: 'system', parts: problem(error), source: 'system', runId })
      if (everywhere && !live.kickoff) emitOutbound({ agentId: agent.id, threadId: thread.id, message: notice, kind: 'reply' })
      else if (!userInitiated) reportBackgroundError(agent, thread, runId, error)
    }
    // igor is stopping: the next start ends it and tells whoever should hear (recoverCutOff)
    const cutOff = stopping && status === 'interrupted'
    try {
      if (parts.some((p) => p.type === 'tool' && p.status === 'done' && entry?.acts.has(p.name))) db().prepare('UPDATE run SET acted = 1 WHERE id = ?').run(runId)
      if (!cutOff) endRun(runId, status, error)
    } catch (e) {
      log.warn('could not end run row', e)
    }
    custom(thread.id, runId, IgorEvent.run, { runId, status, at: now(), ...(error ? { error } : {}) })
    a.run = null
    s.threads.setStatus(thread.id, status === 'error' ? 'error' : 'idle')
    if (cutOff) return

    try {
      afterRun({ a, thread, agent, trigger, userInitiated, everywhere, isNudge, live, status, error, finalText, message, runId })
    } catch (e) {
      log.error('delivery after run failed', e)
    }
  }

  /** A background run failed: tell the owner in the main thread. The same problem pushes at most every few hours; each task is still named. */
  const lastErrorPush = new Map<string, { text: string; at: number }>()
  function reportBackgroundError(agent: Agent, thread: Thread, runId: string, error: string) {
    if (thread.kind !== 'task' || thread.parentThreadId || !agent.mainThreadId) return // helpers report to their parent
    const prev = lastErrorPush.get(agent.id)
    const repeat = !!prev && prev.text === error && Date.now() - prev.at < 6 * 60 * 60_000
    if (!repeat) lastErrorPush.set(agent.id, { text: error, at: Date.now() })
    deliver(agent.mainThreadId, { role: 'system', parts: problem(soThat(error, `${nameOf(thread)} didn’t finish`)), source: 'system', runId, push: !repeat })
  }

  /** Delivery rules: what of this run reaches the owner, and follow-ups. */
  function afterRun(r: {
    a: Actor
    thread: Thread
    agent: Agent
    trigger: MessageSource
    userInitiated: boolean
    everywhere: boolean
    isNudge: boolean
    live: LiveRun
    status: 'done' | 'error' | 'interrupted'
    error: string | null
    finalText: string
    message: Message | null
    runId: string
  }) {
    const { a, thread, agent, trigger, live, finalText, message } = r

    if (thread.kind === 'main' && !isPrivate(thread, live)) {
      const actions = message ? message.parts.filter((p) => p.type === 'action') : []
      if (r.status !== 'done' || (!finalText && !actions.length) || !message || !r.everywhere) return
      // the reply text and the run's action cards (Matrix shows each card as a line with a link)
      const reply: Message = { ...message, parts: [...(finalText ? [{ type: 'text' as const, text: finalText }] : []), ...actions] }
      emitOutbound({ agentId: agent.id, threadId: thread.id, message: reply, kind: 'reply' })
      return
    }

    // ── task thread, or a private main-thread turn ──
    if (r.userInitiated && thread.kind !== 'main') return // the owner is talking to it directly (web): they see the reply

    if (thread.parentThreadId) {
      // a helper: its result goes back to whoever started it, once its queue is done. A turn of the owner's doesn't tell them
      if (a.queue.length && !a.queue.some((q) => USER_SOURCES.has(triggerOf(q)))) return
      if (r.status === 'done') reportToParent(thread, 'finished', finalText || (live.sent ? `it already sent its result to ${ownerName()}.` : 'no result.'))
      else if (r.status === 'error') reportToParent(thread, 'failed', r.error ?? 'unknown error')
      else reportToParent(thread, 'was stopped')
      return
    }

    if (r.status !== 'done' || live.sent || !finalText) return
    // one reminder that only send_to_user reaches the owner, never stored or shown. Whatever it says back
    // stays here: sending its text for it once posted "I'm not sending this one" to the owner.
    if (r.isNudge) return
    a.queue.push({ message: unstored(thread.id, nudgeText()), files: [], kind: 'nudge', trigger })
  }

  /** what came of a helper, for the one who started it */
  function reportToParent(helper: Thread, what: 'finished' | 'failed' | 'was stopped', result?: string) {
    if (!helper.parentThreadId || !s.threads.get(helper.parentThreadId)) return
    const title = helper.title ? ` (“${helper.title}”)` : ''
    const context = `Helper ${what}${title}${result ? `: ${result}` : '.'}`
    void post(helper.parentThreadId, { text: '', context, source: 'system' }).catch((e) => log.warn('could not report helper result', e))
  }

  /** input only the brain reads: never stored or shown */
  function unstored(threadId: string, text: string): Message {
    return { id: `note-${nanoid(10)}`, threadId, role: 'system', parts: [{ type: 'text', text }], source: 'system', runId: null, taskId: null, fromAgent: null, context: null, createdAt: now() }
  }

  /** the owner wrote into a turn that started without them: it's theirs now, and its reply reaches them */
  function ownerJoined(thread: Thread, live: LiveRun) {
    const was = isPrivate(thread, live)
    live.ownerInput = true
    if (was) custom(thread.id, live.id, IgorEvent.run, { runId: live.id, status: 'running', private: false })
  }

  // ── public API ───────────────────────────────────────────────────────────

  async function post(threadId: string, msg: IncomingMessage): Promise<Message> {
    const thread = s.threads.get(threadId)
    if (!thread) throw new Error('Thread not found.')
    const before = (msg.id && s.threads.findMessage(msg.id)) || (msg.externalId && s.threads.findByExternalId(msg.externalId))
    if (before) return before
    if (!msg.text.trim() && !msg.context && !getFiles(msg.fileIds).length) throw new Error('The message is empty.')
    const message = storeInput(threadId, msg, msg.source === 'system' ? 'system' : 'user')
    if (stopping) return message

    const item = inputOf(message)
    const a = actorFor(threadId)
    const live = a.run
    // it stands where it was written, whichever turn takes it
    if (live && live.phase !== 'preparing' && message.role === 'user') live.fold.interject(message.id)
    if (live && !live.interrupted && live.phase === 'preparing') live.early.push(item)
    else if (live && !live.interrupted && live.phase === 'streaming' && live.session) steer(a, thread, live, live.session, item)
    else {
      enqueue(a, item)
      pump(a)
    }
    return message
  }

  /** Into the turn that's going, where it is now; when it's refused, into the next one. */
  function steer(a: Actor, thread: Thread, live: LiveRun, session: BrainSession, item: QueuedInput) {
    const { source } = item.message
    const input: BrainInput = { ...buildBrainInput([item], tz()), fromUser: OWNER_WROTE.has(source) }
    live.steering = live.steering
      .then(() => {
        // one from before waits for the next turn: this one must not get ahead of it. A stopped one would take it and say nothing
        if (a.queue.length || live.interrupted) throw new Error(live.interrupted ? 'the turn was stopped' : 'others are waiting')
        return withTimeout(session.steer(input), controlTimeoutMs, 'steering')
      })
      .then(
        () => {
          live.steered.push(item)
          setWaits([item], false)
          if (USER_SOURCES.has(source)) ownerJoined(thread, live)
        },
        (e) => {
          log.info(`steer failed, queueing for the next run: ${e instanceof Error ? e.message : e}`)
          enqueue(a, item)
          pump(a)
        },
      )
  }

  function deliver(threadId: string, m: { role: 'assistant' | 'system'; parts: MessagePart[]; source: MessageSource; runId?: string | null; push?: boolean }): Message {
    const message = s.threads.addMessage({ threadId, role: m.role, parts: m.parts, source: m.source, runId: m.runId ?? null })
    // sent from the turn that goes here: it stands where it was sent
    const run = actors.get(threadId)?.run
    const isInside = m.role === 'assistant' && !!run && run.id === m.runId
    if (isInside) run.fold.interject(message.id)
    custom(threadId, m.runId ?? null, isInside ? IgorEvent.sent : IgorEvent.message, message)
    const thread = s.threads.get(threadId)
    if (thread) {
      s.threads.setStatus(threadId, thread.status) // bumps updated_at + publishes thread.changed
      if (m.push) emitOutbound({ agentId: thread.agentId, threadId, message, kind: 'push' })
    }
    return message
  }

  function kickoff(threadId: string, text: string) {
    if (!s.threads.get(threadId)) throw new Error('Thread not found.')
    if (stopping) return
    const a = actorFor(threadId)
    a.queue.push({ message: unstored(threadId, `${text}\n[Your reply is the message they get.]`), files: [], kind: 'kickoff', trigger: 'web' })
    pump(a)
  }

  return {
    post,
    deliver,
    kickoff,

    async startTask(agentId, o) {
      const agent = s.agents.get(agentId)
      if (!agent) throw new Error('Agent not found.')
      const thread = s.threads.createTask(agentId, o.title, o.parentThreadId ?? null, o.from)
      await post(thread.id, { text: o.task, context: o.context, source: o.from.kind === 'helper' ? 'agent' : o.from.kind })
      return thread.id
    },

    retry(threadId) {
      if (s.threads.get(threadId)?.kind !== 'task') throw new Error('Only a task can be tried again.')
      const going = actors.get(threadId)
      if (going?.run || going?.queue.length) throw new Error('It’s still going.')
      const last = db().prepare('SELECT status FROM run WHERE thread_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(threadId) as { status: string } | undefined
      const first = db().prepare('SELECT id FROM message WHERE thread_id = ? ORDER BY created_at, rowid LIMIT 1').get(threadId) as { id: string } | undefined
      const message = first && s.threads.findMessage(first.id)
      if (!message || last?.status === 'done') throw new Error('There’s nothing to try again.')
      const a = actorFor(threadId)
      const again = inputOf(message)
      setWaits([again], true)
      enqueue(a, again)
      pump(a)
    },

    waiting(threadId) {
      const a = actors.get(threadId)
      if (!a?.queue.length || a.run) return null
      const brain = held.get(threadId)
      return { for: brain ? brainName(brain) : null }
    },

    async interrupt(threadId) {
      const a = actors.get(threadId)
      if (!a) return
      a.queue = a.queue.filter((q) => q.kind !== 'nudge')
      if (a.run) await interruptRun(a.run, 'stopped by the owner')
      else {
        const dropped = a.queue
        a.queue = []
        setWaits(dropped, false)
        held.delete(threadId)
        forgetIfIdle(a)
        const thread = s.threads.get(threadId)
        if (thread?.kind !== 'task' || !dropped.length) return
        // stopped before it started: its list says so
        try {
          db()
            .prepare(`INSERT INTO run (id, thread_id, trigger, status, error, started_at, ended_at) VALUES (?, ?, ?, 'interrupted', 'stopped before it started', ?, ?)`)
            .run(nanoid(16), threadId, triggerOf(dropped[0]), now(), now())
        } catch (e) {
          log.warn('could not note the stopped task', e)
        }
        s.threads.setStatus(threadId, 'idle')
        // what the owner wrote to a helper is between the two of them
        if (!USER_SOURCES.has(triggerOf(dropped[0]))) reportToParent(thread, 'was stopped')
      }
    },

    isRunning(threadId) {
      const a = actors.get(threadId)
      return !!a && working(a)
    },

    // work waiting for its brain doesn't hold up a restart: it goes on after it
    anyRunning: () => [...actors.values()].some(working),

    onOutbound(fn) {
      outboundFns.add(fn)
      return () => outboundFns.delete(fn)
    },

    async shutdown() {
      stopping = true
      offBus()
      syncHeldTimer()
      const runs = [...actors.values()].flatMap((a) => (a.run ? [a.run] : []))
      await Promise.allSettled(runs.map((r) => interruptRun(r, 'shutdown')))
      slots.drain()
      // give runs a moment to store what they have
      const deadline = Date.now() + Math.min(interruptGraceMs, 5_000)
      while ([...actors.values()].some((a) => a.run) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
      await Promise.allSettled([...sessions.values()].map((e) => closeSession(e, 'shutdown')))
      outboundFns.clear()
    },

    openSessions() {
      return sessions.size
    },
  }
}
