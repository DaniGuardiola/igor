// The conversation actor: one queue per thread, at most one brain run per thread, a global cap on
// concurrent background runs, brain sessions kept warm per thread, and the delivery rules for what reaches the owner.
import fs from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { BLANK, cleanToolName, NOTE } from '@shared/fold'
import { asNotes } from '@shared/thread-reducer'
import { describeTool, isInChat, isPickedUp } from '@shared/tool-labels'
import { asEmoji, isAnswer } from '@shared/emoji'
import type { Agent, BrainId, BrainStatus, Effort, Message, MessagePart, MessageSource, ReplyPart, Thread } from '@shared/types'
import { IgorEvent } from '@shared/types'
import type { AguiEvent, BrainInput, BrainSession } from '../brains/types'
import { openTakeoverRow } from '../computer/takeover'
import { inCalls, notInCalls } from '../tools/policy'
import { USER_SOURCES, type ToolContext } from '../tools/types'
import { ReactionError, type ConversationService, type IncomingMessage, type Outbound, type Services } from '../services'
import { bus } from '../bus'
import { paths } from '../config'
import { TimeoutError, awakeTimeout, withTimeout } from '../timeout'
import { DISK_FULL, diskFull, getDb, kvGet, kvSet, now } from '../db'
import { logger } from '../log'
import { assignFileThread, getFiles, isImage, type StoredFile } from '../files'
import { handedOver, isSumUp, noteCall, noteHanded, sumUp, titleOf, type HowEnded } from './call-record'
import { chatBefore, fromCalls, inChat, reasonOf, type Told } from './calls'
import { RunFold } from './fold'
import { because, problem } from './problem'
import { quoted } from './quoted'
import { noteReaction, reactionLine, settleReactions, takeReactions, untakeReactions, type Reacted } from './reactions'
import { called, clip, pieceOf, plain, replyPart, visibleText } from './visible'
import { redactSecrets, seesKey, type StoredSees } from '../agents/sees'
import { ownerName, ownerTimezone } from '../owner'
import { localParts, shortDay } from '../scheduler/time'

const log = logger('conversation')

export const nudgeText = (isInCall = false) =>
  `${ownerName()} hasn't seen what you wrote last: only your tools reach them. If they should know it, tell them now with ${isInCall ? 'say_in_call or ' : ''}send_to_user. If not, you're done.`

/** For a chat from when its answers were what it wrote: it would go on like that, and be reminded turn after turn. */
export const toolsOnly = () =>
  `[igor · new since your last turn: only your tools reach ${ownerName()} here. Your earlier answers were sent for you as you wrote them; from now on what you write is a note nobody reads, so answer with send_to_user.]`
const toolsOnlyKey = (threadId: string) => `chat.tools-only.${threadId}`

/** Sources whose text the owner wrote themselves (a steered one is presented to the model as their words) */
const OWNER_WROTE = new Set<MessageSource>(['web', 'matrix'])

/** why a run didn't finish */
const RESTARTED = 'igor restarted'
/** … but what they had written themselves goes on */
const DROPPED = 'stopped in the call'
const LIMIT_HOURS = 2
/** what goes over by itself: background work that failed for it goes on a bit later */
const PASSES = new Set(['network', 'overloaded', 'rate_limit', 'computer'])
/** … and after this long the owner hears of it */
const STUCK_MS = 15 * 60_000

const SOURCE_LABEL: Record<MessageSource, string> = {
  web: 'web',
  matrix: 'matrix',
  schedule: 'scheduled task',
  watch: 'watch',
  agent: 'from another agent',
  system: 'igor',
  takeover: 'takeover',
  call: 'from your call with them',
}

export interface ConversationOptions {
  idleCloseMs?: number
  maxSessions?: number
  /** how many background runs work at once; the owner's own turns always start */
  maxConcurrentRuns?: number
  runTimeLimitMs?: number
  /** how long to wait for a brain to wind down after an interrupt before abandoning the turn */
  interruptGraceMs?: number
  openTimeoutMs?: number
  controlTimeoutMs?: number
  /** how often background work waiting for its brain looks again (brains.changed also wakes it) */
  heldRetryMs?: number
  stuckMs?: number
}

interface QueuedInput {
  message: Message
  files: StoredFile[]
  /**
   * kickoff: igor asks it to speak first (a hello); the owner is there, but didn't write.
   * reaction: the owner answered with one; what it says is in what waits to be told (reactions.ts)
   */
  kind: 'message' | 'kickoff' | 'reaction'
  /**
   * the trigger a run started by this input gets, when it isn't the message's source: for a takeover note, the trigger of the work it goes on
   * with, in a task thread or for a call (the owner acted in the takeover view, not in this thread)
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
  /** the last it did was to tell them something: it learned nothing since, and was asked nothing */
  told: boolean
  /** it wrote something since it last told them anything */
  wrote: boolean
  /** … or since it began, or was reminded */
  noted: boolean
  /** something came into it after it began, or was reminded: what it sends then may still be the answer to what was before */
  asked: boolean
  /** it writes the list of what happened in a call that is over: for the call's entry, and nobody hears it */
  sumsUp: boolean
  /** they got a card of it */
  hasCard: boolean
  /** where it told them something */
  inChat: boolean
  inCall: boolean
  interrupted: boolean
  /** stopped because the owner talked over it: what it had said is its reply */
  cut: boolean
  /** it ended before the brain was given anything */
  unread: boolean
  /** stopped because it took too long */
  overdue: boolean
  abort: AbortController
  /** what it has done so far */
  fold: RunFold
  /** done once every message steered in so far was taken or refused: they go in one at a time, in order */
  steering: Promise<void>
  /** the owner wrote into this run (batch, early or steered): it's their turn, so its reply reaches them */
  ownerInput: boolean
  /** something from a call is done in it */
  forCall: boolean
  /** they said to stop what the call had handed over; what else it was at goes on in a turn of its own */
  dropped: boolean
  /** … and in the chat, too: all of it */
  stopped: boolean
  /** what it began with */
  took: QueuedInput[]
  /** nobody wrote, the owner only reacted, and it hasn't said or done anything: there's nothing to see of it */
  quiet: boolean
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
  /** what the owner said and went on from before the brain saw it: their next message would make no sense without */
  unread: QueuedInput[]
  /** its runs fail for something that goes over by itself: since when, and when it last tried */
  stuck: { since: number; tried: number } | null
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

/** A run's place among those that work. */
interface Slot {
  release(): void
  /** it waits for the owner: another one may work. Returns what to call when it goes on, which is at once, even if that's one too many. */
  pause(): () => void
}
const FREE: Slot = { release() {}, pause: () => () => {} }

/** How many background runs work at once: first come, first served. */
class Slots {
  private working = 0
  private waiters: { who: Actor; go: (slot: Slot) => void }[] = []
  constructor(private max: number) {}

  get busy() {
    return this.working >= this.max
  }

  take(who: Actor): Promise<Slot> {
    return new Promise((go) => {
      this.waiters.push({ who, go })
      this.pump()
    })
  }

  /** these needn't wait any more */
  letThrough(is: (who: Actor) => boolean) {
    const through = this.waiters.filter((w) => is(w.who))
    this.waiters = this.waiters.filter((w) => !is(w.who))
    for (const w of through) w.go(FREE)
  }

  private pump() {
    while (!this.busy && this.waiters.length) this.waiters.shift()!.go(this.slot())
  }

  private slot(): Slot {
    this.working++
    let pauses = 0
    let over = false
    const leave = () => {
      this.working--
      this.pump()
    }
    return {
      release: () => {
        if (over) return
        over = true
        if (!pauses) leave()
      },
      pause: () => {
        if (!pauses++ && !over) leave()
        let resumed = false
        return () => {
          if (resumed) return
          resumed = true
          if (!--pauses && !over) this.working++
        }
      },
    }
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

const isSpoken = (m: Partial<Pick<Message, 'parts'>>) => !!m.parts?.some((p) => p.type === 'text' && p.spoken)
/** for a call: what it handed over, or that they helped with it on the computer */
const isHandedOver = (q: QueuedInput) => triggerOf(q) === 'call'
/** what tells them something, or can't be news */
const TELLS = new Set(['send_to_user', 'say_in_call', 'react', 'show_action', 'call_user'])

/** How the main chat works for a call, with what was handed over in it. */
let callRules: string | null = null
const forCalls = (isAsked: boolean, language: string | null | undefined) => {
  callRules ??= fs.readFileSync(path.join(paths.repo, 'prompts/handed-over.md'), 'utf8').trim()
  const rules = language ? `${callRules}\n- The call is in ${language}: say_in_call in ${language}, whatever this chat or the brief is in.` : callRules
  return rules.replace('{{who}}', isAsked ? 'They asked for it themselves.' : 'They had hung up by then and haven’t seen this: do what they asked for, and nothing that is only your idea.')
}

/** In a call it talks, and leaves the work to the main chat: that needn't be thought about for long, and they wait. */
const CALL_EFFORT: Effort = 'low'
/** a call's session is of no use once it's over and its last turn is */
const CALL_IDLE_MS = 20_000
/** send_to_user, on the phone */
const FROM_CALL = 'Put something in your chat with them that has to be read or kept: a list, a link, an address, a file. What you say they hear by itself: don’t send that, too.'
/** in the main chat, for what they type there meanwhile */
const ON_THE_PHONE =
  '[igor · you’re on a voice call with them right now, in a conversation of its own that sees this chat and hands over what it needs from you. If this only makes sense with what was said there, recall finds that.]'
const STOPPED_IN_CALL =
  '[igor · in the call they said to stop, so your last turn ended there: do no more of what was handed over from it. Go on only with what else you were given here, and say nothing twice.]'
const HUNG_UP =
  '[igor · the call is over, and nobody hears you any more. If they still wait for something they asked for, see to it: hand it over, or answer in the chat with send_to_user. Small talk, a goodbye and what they heard need nothing: then end with no text.]'

/**
 * "[matrix · Sat 6 Dec 10:42 · #k3J9xa]" or, for a message that waited, "[web · sent Sat 6 Dec 10:42 · now 10:50 · #k3J9xa]".
 * What the owner wrote has an id, for send_to_user and react.
 */
export function inputHeader(m: Pick<Message, 'source' | 'createdAt'> & Partial<Pick<Message, 'id' | 'parts'>>, nowDate = new Date(), timezone = 'UTC'): string {
  const label = isSpoken(m) ? 'said in a call' : (SOURCE_LABEL[m.source] ?? m.source)
  const id = m.id && OWNER_WROTE.has(m.source) ? ` · ${called(m.id)}` : ''
  const sent = new Date(m.createdAt)
  // a clock that was wrong once
  if (sent.getTime() - nowDate.getTime() > 2 * 60_000) return `[${label} · ${formatShort(nowDate, timezone)}${id}]`
  const sentLabel = formatShort(sent, timezone)
  if (nowDate.getTime() - sent.getTime() > 2 * 60_000) {
    return `[${label} · sent ${sentLabel} · now ${formatShort(nowDate, timezone)}${id}]`
  }
  return `[${label} · ${sentLabel}${id}]`
}

/** `[answers your message #Qm2v8c: "Want me to book it?"]`. `message`: the one it answers, as it's stored */
function replyLine(reply: ReplyPart, message: Message | null): string {
  const whose = !message || message.fromAgent ? 'the' : message.role === 'assistant' ? 'your' : 'their own'
  // more of it than what's shown in the chat
  const text = clip(plain(visibleText(pieceOf(message?.parts ?? [], reply.part))), 500) || reply.text
  return `[answers ${whose} message ${called(reply.messageId)}: "${text}"]`
}

/** The brain input for one or more queued messages (each with its header line). */
export function buildBrainInput(items: { message: Message; files: StoredFile[] }[], timezone: string, nowDate = new Date(), find: (id: string) => Message | null = () => null): BrainInput {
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
    const reply = message.parts.find((p) => p.type === 'reply')
    if (reply) lines.push(replyLine(reply, find(reply.messageId)))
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
  if (diskFull(e)) return DISK_FULL
  if (e instanceof TimeoutError) return `${name} didn’t respond in time.`
  // brains already phrase their errors for people ("Claude is signed out — …"): keep those as they are
  if (/^(claude|chatgpt|codex)\b/i.test(msg)) return msg.slice(0, 500)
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
  const runTimeLimitMs = opts.runTimeLimitMs ?? LIMIT_HOURS * 60 * 60_000
  const interruptGraceMs = opts.interruptGraceMs ?? 15_000
  const openTimeoutMs = opts.openTimeoutMs ?? 90_000
  const controlTimeoutMs = opts.controlTimeoutMs ?? 10_000
  const heldRetryMs = opts.heldRetryMs ?? 60_000
  const stuckMs = opts.stuckMs ?? STUCK_MS

  const actors = new Map<string, Actor>()
  const sessions = new Map<string, SessionEntry>() // insertion order = LRU order
  const opening = new Map<string, Promise<SessionEntry>>()
  /** the calls that are on, and the main chat of each */
  const calls = new Map<string, string>()
  /** the turns in which something from a call was done, whoever began them */
  const callRuns = new Set<string>()
  /** … and nobody had asked for it */
  const unaskedRuns = new Set<string>()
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
      a = { threadId, queue: [], run: null, looping: false, unread: [], stuck: null }
      actors.set(threadId, a)
    }
    return a
  }

  function forgetIfIdle(a: Actor) {
    if (!a.run && !a.queue.length && !a.looping && !a.unread.length) actors.delete(a.threadId)
  }

  function changed(threadId: string) {
    const agentId = s.threads.get(threadId)?.agentId
    if (agentId) bus.publish({ type: 'thread.changed', threadId, agentId })
  }

  /** what waits goes in the order it came in, whatever happened to it on the way */
  function enqueue(a: Actor, ...items: QueuedInput[]) {
    a.queue = [...a.queue, ...items].sort((x, y) => x.message.createdAt.localeCompare(y.message.createdAt))
    if (ownerTurn(a)) slots.letThrough((who) => who === a)
  }

  /** sessions stay during a call */
  const isHeld = (threadId: string) => calls.has(threadId) || [...calls.values()].includes(threadId)
  /** somebody may write there again. (A call without a word is gone altogether) */
  const isKept = (threadId: string) => !['call', undefined].includes(s.threads.get(threadId)?.kind)
  /** the call that's on in this main chat */
  const callIn = (mainThreadId: string) => [...calls].find(([, main]) => main === mainThreadId)?.[0] ?? null

  const ownerTurn = (a: Actor) => a.queue.some((q) => USER_SOURCES.has(triggerOf(q)))
  const working = (a: Actor) => !!a.run || (a.queue.length > 0 && !held.has(a.threadId))
  const isBackground = (src: MessageSource) => src === 'schedule' || src === 'watch'

  /** whether an input still waits for a turn that takes it: after a restart those go on */
  function setWaits(items: QueuedInput[], waits: boolean) {
    for (const { message } of items)
      db()
        .prepare('UPDATE message SET waits = ? WHERE id = ?')
        .run(waits ? 1 : 0, message.id)
  }

  /** The next call hears how it went with what was handed over. */
  function noteWork(items: QueuedInput[], how: HowEnded | null) {
    for (const q of items) if (isHandedOver(q)) noteHanded(q.message.id, how)
  }

  /** They don't want these any more: no turn takes them, and "Try again" leaves them out. */
  function forget(items: QueuedInput[]) {
    noteWork(items, 'stopped')
    for (const { message } of items) db().prepare('UPDATE message SET waits = -1 WHERE id = ?').run(message.id)
  }

  /** a stored message, as a turn takes it */
  function inputOf(message: Message): QueuedInput {
    if (!message.parts.length && !message.context) return { message, files: [], kind: 'reaction' }
    const files = getFiles(message.parts.flatMap((p) => (p.type === 'file' ? [p.fileId] : [])))
    const thread = message.source === 'takeover' ? s.threads.get(message.threadId) : null
    const trigger = thread && (thread.kind === 'task' ? takeoverTrigger(thread) : isHelpForCall(thread.id) ? 'call' : null)
    return { message, files, kind: 'message', ...(trigger ? { trigger } : {}) }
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
          settleReactions(threadId, false)
          const of = stale.filter((r) => r.thread_id === threadId)
          for (const r of of) keepCutOff(threadId, r)
          const { id: runId, trigger } = of.at(-1)!
          const isChat = s.threads.get(threadId)!.kind === 'main' && USER_SOURCES.has(trigger)
          // the list of a call is asked for again
          if (!waiting.some((m) => m.threadId === threadId && isSumUp(m)))
            deliver(threadId, { role: 'system', parts: problem('igor restarted, so this didn’t finish.', isChat ? threadId : undefined), source: 'system', runId })
          // of a call it isn't seen. What they said last may still be taken up
          const { kind, parentThreadId } = s.threads.get(threadId)!
          if (kind === 'call' && !waiting.some((m) => m.threadId === threadId))
            deliver(parentThreadId!, { role: 'system', parts: problem('igor restarted during your call, so what you asked for last may not be done.'), source: 'system', runId, push: true })
          // whoever saw it start sees it end
          for (const r of of) custom(threadId, r.id, IgorEvent.run, { runId: r.id, status: 'interrupted', at: ts })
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

  /** What a run had said and done when igor was killed is only in its log: it's a message now, as if it had been stopped. */
  function keepCutOff(threadId: string, run: { id: string; trigger: MessageSource }) {
    const events = db().prepare('SELECT run_id AS runId, data FROM event WHERE thread_id = :t AND seq >= (SELECT MIN(seq) FROM event WHERE thread_id = :t AND run_id = :r) ORDER BY seq')
    // (its cards are messages of their own)
    const fold = new RunFold(s.threads.get(threadId)?.kind === 'main')
    for (const { runId, data } of events.iterate({ t: threadId, r: run.id }) as Iterable<{ runId: string | null; data: string }>) {
      const e = JSON.parse(data) as AguiEvent & { name?: string; value?: { id: string; role?: string; status?: string } }
      if (runId === run.id) {
        // it was stopped in good order, and that's stored
        if (e.name === IgorEvent.run && e.value?.status !== 'running') return
        if (e.name === IgorEvent.sent) fold.interject(e.value!.id)
        else fold.add(e)
      } else if (e.name === IgorEvent.userMessage && e.value?.role === 'user') fold.interject(e.value.id)
    }
    const all = fold.result({ interrupted: true })
    // (a log from before notes were marked in it)
    const parts = s.threads.get(threadId)?.kind === 'main' ? asNotes(all) : all
    if (!parts.length) return
    custom(threadId, run.id, IgorEvent.message, s.threads.addMessage({ threadId, role: 'assistant', parts, source: run.trigger, runId: run.id }))
  }

  /** What no turn had taken when igor stopped, however long ago: its header tells the model. */
  function stillWaiting(): Message[] {
    const rows = db().prepare('SELECT id FROM message WHERE waits = 1 ORDER BY created_at, rowid').all() as { id: string }[]
    return rows.map((r) => s.threads.findMessage(r.id)!)
  }

  const nameOf = (t: Thread) => (t.kind === 'task' && t.title ? `“${t.title}”` : 'Background work')

  /** Tasks a restart cut off: not run again (they may have half-acted), but the owner hears which, once, and of a helper whoever started it. */
  function tellCutOff(stale: { id: string; thread_id: string; trigger: MessageSource }[]) {
    const byAgent = new Map<string, { runId: string; threadId: string; name: string }[]>()
    for (const r of stale) {
      const t = s.threads.get(r.thread_id)
      if (t?.kind === 'task' && t.parentThreadId && !USER_SOURCES.has(r.trigger)) reportToParent(t, 'was stopped', RESTARTED)
      if (!t || t.kind !== 'task' || t.parentThreadId || !isBackground(r.trigger)) continue
      byAgent.set(t.agentId, [...(byAgent.get(t.agentId) ?? []), { runId: r.id, threadId: t.id, name: nameOf(t) }])
    }
    for (const [agentId, cut] of byAgent) {
      const mainThreadId = s.agents.get(agentId)?.mainThreadId
      if (!mainThreadId) continue
      const one = cut.length === 1 ? cut[0] : null
      const text = because(`${new Intl.ListFormat('en-GB').format(cut.map((c) => c.name))} didn’t finish`, RESTARTED)
      deliver(mainThreadId, { role: 'system', parts: problem(text, one?.threadId), source: 'system', runId: one?.runId, push: true })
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
    a.stuck = null
    held.set(a.threadId, agent.brain)
    changed(a.threadId)
    if (heldNoticed.get(agent.id) !== agent.brain && agent.mainThreadId) {
      heldNoticed.set(agent.id, agent.brain)
      const name = brainName(agent.brain)
      const why = st.state === 'signed_out' ? `${name} is signed out` : (st.detail ?? `${name} can’t work right now`)
      deliver(agent.mainThreadId, { role: 'system', parts: problem(because(`${nameOf(thread)} is waiting`, why)), source: 'system', push: true })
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
      const a = actors.get(id)
      // another one that fails for the same says so, too: that isn't a reason to try again at once
      if (a?.stuck && Date.now() - a.stuck.tried < heldRetryMs / 2) continue
      held.delete(id)
      changed(id)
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

  function insertRun(id: string, threadId: string, trigger: MessageSource) {
    db().prepare(`INSERT INTO run (id, thread_id, trigger, status, started_at) VALUES (?, ?, ?, 'running', ?)`).run(id, threadId, trigger, now())
  }

  function keepActed(id: string, threadId: string) {
    db().prepare('UPDATE run SET acted = coalesce((SELECT acted FROM run WHERE thread_id = ? AND id != ? ORDER BY started_at DESC, rowid DESC LIMIT 1), 0) WHERE id = ?').run(threadId, id, id)
  }

  /** The run is over, and its thread free. On a full disk that can't be written: again until it can, or it would go on for ever. */
  function endRun(id: string, threadId: string, status: 'done' | 'error' | 'interrupted', error: string | null) {
    try {
      db().prepare('UPDATE run SET status = ?, error = ?, ended_at = ? WHERE id = ?').run(status, error, now(), id)
      if (!actors.get(threadId)?.run) s.threads.setStatus(threadId, status === 'error' ? 'error' : 'idle')
    } catch (e) {
      log.warn('could not end the run', e)
      if (!stopping) setTimeout(() => endRun(id, threadId, status, error), 10_000).unref()
    }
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
    const answered = msg.replyTo && s.threads.findMessage(msg.replyTo.id)
    const reply = answered?.threadId === threadId && replyPart(answered, msg.replyTo!.part)
    if (reply && (msg.text.trim() || files.length)) parts.push(reply)
    const text = msg.text.trim()
    if (text) parts.push({ type: 'text', text, ...(msg.spoken ? { spoken: true } : {}) })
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
      runId: msg.runId ?? null,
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
      // with it comes a tool to call them
      s.voice?.status().state === 'ready',
    ].join('|')

  function scheduleIdleClose(entry: SessionEntry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    entry.idleTimer = setTimeout(
      () => {
        entry.idleTimer = null
        if (!entry.busy && !isHeld(entry.threadId)) void closeSession(entry, 'idle')
      },
      Math.min(idleCloseMs, isKept(entry.threadId) ? Infinity : CALL_IDLE_MS),
    )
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
      const victim = [...sessions.values()].find((e) => !e.busy && !isHeld(e.threadId))
      if (!victim) return // every session is mid-run; allow going over briefly
      await closeSession(victim, 'least recently used')
    }
  }

  /** the thread's session, opened if it isn't there. One at a time: a call opens it before its first turn does */
  function acquireSession(thread: Thread, agent: Agent): Promise<SessionEntry> {
    const mine = (opening.get(thread.id) ?? Promise.resolve()).catch(() => {}).then(() => openSession(thread, agent))
    opening.set(thread.id, mine)
    const over = () => void (opening.get(thread.id) === mine && opening.delete(thread.id))
    mine.then(over, over)
    return mine
  }

  /** For a call: what a turn would wait for first. When it fails the turn finds out, too, and says so. */
  async function warm(thread: Thread, agent: Agent) {
    try {
      const entry = await acquireSession(thread, agent)
      await entry.session.warm?.()
      if (!entry.busy) scheduleIdleClose(entry)
    } catch (e) {
      log.info(`could not get ${thread.id} ready for a call`, e)
    }
  }

  async function openSession(thread: Thread, agent: Agent): Promise<SessionEntry> {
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
    const isCall = thread.kind === 'call'
    const all = await withTimeout(
      Promise.resolve().then(() => s.tools.forAgent(agent)),
      openTimeoutMs,
      'loading tools',
    )
    const tools = isCall
      ? all.filter(inCalls).map((t) => (t.name === 'send_to_user' ? { ...t, description: FROM_CALL } : t))
      : all.filter((t) => notInCalls(t) && (thread.kind === 'main' || t.name !== 'say_in_call'))
    const prev = s.threads.getSession(thread.id)
    const systemPrompt = s.agents.buildSystemPrompt(agent, { threadKind: thread.kind, ...(isCall && { chat: chatBefore(s, agent.mainThreadId, thread.id) }) })
    if (!isCall)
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
          effort: isCall ? CALL_EFFORT : agent.effort,
          systemPrompt,
          tools,
          onlyLooks: isCall,
          onInit: (info) => !isCall && storeReported(agent, info),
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
        if (slots.busy) changed(a.threadId)
        // the list of a call is short, and the chat may need it any moment
        const slot = ownerTurn(a) || a.queue.some((q) => isSumUp(q.message)) ? FREE : await slots.take(a)
        try {
          if (stopping) break
          if (!ownerTurn(a) && (await waitsForBrain(a)) && !ownerTurn(a)) break
          held.delete(a.threadId)
          let batch = a.queue.splice(0)
          const alone = batch.filter(isUnasked)
          const others = batch.filter((b) => !alone.includes(b))
          if (alone.length && others.length) {
            // background work comes last: then it's by itself in the queue, and can wait there for its brain
            const [first, later] = others.some((b) => USER_SOURCES.has(triggerOf(b))) ? [others, alone] : [alone, others]
            batch = first
            a.queue.unshift(...later)
          }
          if (batch.length) await executeRun(a, batch, slot)
          if (held.has(a.threadId) && !ownerTurn(a)) break
        } catch (e) {
          log.error(`run loop failed for ${a.threadId}`, e)
        } finally {
          a.run = null
          slot.release()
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
    return triggerOf(batch.find((b) => USER_SOURCES.has(triggerOf(b))) ?? batch[0])
  }

  /** the owner had spoken when the call handed this over; not when it was only tidying up after they hung up */
  const isAsked = (q: QueuedInput) => {
    if (q.message.source === 'takeover') return !unaskedRuns.has(helpedRun(q.message.threadId)?.id ?? '')
    const run = db()
      .prepare('SELECT trigger FROM run WHERE id = ?')
      .get(q.message.runId ?? '') as { trigger: MessageSource } | undefined
    return !!run && USER_SOURCES.has(run.trigger)
  }
  /** … that has a turn of its own: it asks before it sends anything, and nothing they did ask for has to */
  const isUnasked = (q: QueuedInput) => isHandedOver(q) && !isAsked(q)
  /** the owner's own words (a reaction isn't) */
  const isWritten = (b: QueuedInput) => b.kind === 'message' && OWNER_WROTE.has(b.message.source)
  const hasOwner = (items: QueuedInput[]) => items.some((b) => USER_SOURCES.has(b.message.source) && !isHandedOver(b))
  const onlyReacted = (items: QueuedInput[]) => hasOwner(items) && !hasOwner(items.filter((b) => b.kind !== 'reaction'))
  /** a main-thread turn nobody started from the owner's side, or whose results they hear in a call: they needn't see that it's at work */
  const isPrivate = (thread: Thread, live: LiveRun) => thread.kind === 'main' && isOwn(thread.id, live)
  const isOwn = (threadId: string, live: LiveRun) => !live.ownerInput && (live.trigger === 'call' ? !!callIn(threadId) : !USER_SOURCES.has(live.trigger))
  const tellRun = (thread: Thread, live: LiveRun) => {
    if (live.forCall) callRuns.add(live.id)
    custom(thread.id, live.id, IgorEvent.run, {
      runId: live.id,
      status: 'running',
      ...(isPrivate(thread, live) ? { private: true } : {}),
      ...(live.quiet ? { quiet: true } : {}),
      ...(live.forCall ? { call: true } : {}),
    })
  }

  /** something from the call is done in this turn from now on */
  function callJoined(thread: Thread, live: LiveRun) {
    if (live.forCall) return
    live.forCall = true
    tellRun(thread, live)
  }

  /** What there is to know of the other conversation since this one's last turn: a call's chat, or a chat's calls. */
  function otherSide(thread: Thread, isForCall: boolean): Told {
    if (thread.kind === 'main') {
      const told = fromCalls(s, thread.id, (id) => !!actors.get(id)?.run || !!actors.get(id)?.queue.length)
      // what was handed over says so itself
      return callIn(thread.id) && !isForCall ? { ...told, text: [told.text, ON_THE_PHONE].filter(Boolean).join('\n\n') } : told
    }
    if (thread.kind !== 'call' || !thread.parentThreadId) return { text: '', undo() {} }
    const told = inChat(s, thread.id, thread.parentThreadId)
    const going = stillGoing(thread.parentThreadId)
    return { ...told, text: [told.text, going].filter(Boolean).join('\n\n') }
  }

  /** What the main chat is at, for the call: they may ask. */
  function stillGoing(mainThreadId: string): string {
    const agentId = s.threads.get(mainThreadId)?.agentId
    const helpers = [...actors.values()].flatMap((h) => {
      const t = working(h) ? s.threads.get(h.threadId) : null
      return t?.kind === 'task' && t.parentThreadId === mainThreadId ? [`“${t.title}”`] : []
    })
    const hands = agentId && openTakeoverRow(agentId)
    return [
      atWork(mainThreadId),
      helpers.length ? `[igor · helpers of yours are still at this: ${helpers.join(', ')}. What they find comes by itself. To stop one, hand over that it should be stopped.]` : '',
      hands ? `[igor · you asked them to do something on the computer, and wait for it: ${hands.reason}]` : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  function atWork(mainThreadId: string): string {
    const a = actors.get(mainThreadId)
    if (!a) return ''
    const { run } = a
    const handed = [...(run?.forCall ? [...run.took, ...run.steered] : []), ...(run?.early ?? []), ...a.queue].filter(isHandedOver).flatMap((q) => titleOf(q.message) || [])
    const doing = [...(run?.fold.result() ?? [])].reverse().find((p) => p.type === 'tool' && p.status === 'running')
    const now = doing?.type === 'tool' ? ` Right now: ${describeTool(doing).label}.` : ''
    if (handed.length) return `[igor · handed over and still being worked on in the chat: ${[...new Set(handed)].map((t) => `“${t}”`).join(', ')}.${now} They hear what comes of it by itself.]`
    if (run?.forCall) return `[igor · they helped on the computer, and what was handed over goes on in the chat.${now} They hear what comes of it by itself.]`
    return run && !isOwn(mainThreadId, run) ? `[igor · you're at work in the chat, on what they wrote there.${now}]` : ''
  }

  /**
   * The trigger for a takeover note posted to a task thread: that of the thread's latest run (the
   * one that asked, or the work it belongs to), so delivery, approvals and the helper guard keep the
   * background rules. On the main thread a takeover note stays 'takeover' (the owner acted for it),
   * unless it goes on with something from a call (isHelpForCall).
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

  /** The turn that asked for what they just helped with on the computer. */
  function helpedRun(mainThreadId: string) {
    return db()
      .prepare(
        `SELECT r.id, r.trigger FROM takeover t JOIN run r ON r.thread_id = t.thread_id AND r.started_at <= t.created_at AND COALESCE(r.ended_at, t.created_at) >= t.created_at
          WHERE t.thread_id = ? ORDER BY COALESCE(t.ended_at, t.created_at) DESC, r.started_at DESC LIMIT 1`,
      )
      .get(mainThreadId) as { id: string; trigger: MessageSource } | undefined
  }

  function isHelpForCall(mainThreadId: string): boolean {
    const run = helpedRun(mainThreadId)
    return !!run && (run.trigger === 'call' || callRuns.has(run.id))
  }

  async function executeRun(a: Actor, batch: QueuedInput[], slot: Slot) {
    const thread = s.threads.get(a.threadId)
    if (!thread) return
    const agent = s.agents.get(thread.agentId)
    if (!agent) return
    const trigger = pickTrigger(batch)
    const userInitiated = USER_SOURCES.has(trigger)
    const runId = nanoid(16)
    const live: LiveRun = {
      id: runId,
      trigger,
      phase: 'preparing',
      early: [],
      session: null,
      sent: false,
      told: false,
      wrote: false,
      noted: false,
      asked: false,
      sumsUp: false,
      hasCard: false,
      inChat: false,
      inCall: false,
      interrupted: false,
      cut: false,
      unread: false,
      overdue: false,
      abort: new AbortController(),
      fold: new RunFold(thread.kind === 'main'),
      steering: Promise.resolve(),
      ownerInput: hasOwner(batch),
      forCall: batch.some(isHandedOver),
      dropped: false,
      stopped: false,
      took: batch,
      quiet: onlyReacted(batch),
      kickoff: batch.every((b) => b.kind === 'kickoff'),
      steered: [],
    }
    if (batch.some(isUnasked)) unaskedRuns.add(runId)
    insertRun(runId, thread.id, trigger)
    const isSummingUp = batch.filter((b) => isSumUp(b.message))
    // what asks for the list of a call waits until that is through: a restart asks for it again
    setWaits(
      batch.filter((b) => !isSummingUp.includes(b)),
      false,
    )
    noteWork(batch, 'begun')
    // it goes on with what the last one did
    if (batch[0].message.source === 'takeover') keepActed(runId, thread.id)
    a.run = live
    s.threads.setStatus(thread.id, 'running')
    tellRun(thread, live)

    const ctx: ToolContext = {
      agentId: agent.id,
      threadId: thread.id,
      mainThreadId: agent.mainThreadId,
      runId,
      trigger,
      // they didn't ask for a hello, nor for what is done in it
      get userInitiated() {
        return userInitiated && (!live.kickoff || live.ownerInput) && !live.took.some(isUnasked)
      },
      signal: live.abort.signal,
      pause: slot.pause,
      markSent: () => {
        live.told = true
        live.wrote = false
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
    // a card is there as soon as its show_action call went through: in the main chat it's a message of its own, like all it sends
    fold.onAction = (toolCallId, part) => {
      if (thread.kind !== 'main') return custom(thread.id, runId, IgorEvent.action, { runId, toolCallId, part })
      deliver(thread.id, { role: 'assistant', parts: [part], source: trigger, runId, push: true })
      live.hasCard = true
    }
    let status: 'done' | 'error' | 'interrupted' = 'done'
    let error: string | null = null
    let entry: SessionEntry | null = null
    let brokenSession = false
    /** the owner's change notes this turn carries: put back if it fails, so the next turn still hears them */
    let notes: Record<string, string> | null = null
    /** what this turn is told of the other conversation: a call's, or the chat's */
    let other: Told | null = null
    /** it was through with its turn, and reminded that nobody has seen what it wrote: with how much that had come into it by then */
    let reminded: number | null = null
    /** the note for a chat from before is in what the brain was given */
    let isTold = false
    /** what came before this turn and no brain saw */
    const before: QueuedInput[] = []
    /** it began before only its tools reached them, and hasn't been told */
    const isUntold = thread.kind === 'main' && kvGet(toolsOnlyKey(thread.id)) === null
    const isOldChat = isUntold && !!s.threads.getSession(thread.id).sessionId
    if (isUntold && !isOldChat) kvSet(toolsOnlyKey(thread.id), true)
    const unlimit = awakeTimeout(() => {
      live.overdue = true
      void interruptRun(live, 'time limit')
    }, runTimeLimitMs)

    try {
      entry = await acquireSession(thread, agent)
      entry.busy = true
      live.session = entry.session
      if (live.interrupted) throw new Error('interrupted')
      const early = live.early.splice(0)
      setWaits(early, false)
      noteWork(early, 'begun')
      if (hasOwner(early)) ownerJoined(thread, live, early)
      if (early.some(isHandedOver)) callJoined(thread, live)
      batch.push(...early)
      if (batch.some(isWritten)) before.push(...a.unread.splice(0))
      batch.unshift(...before)
      live.sumsUp = batch.some((b) => isSumUp(b.message))
      const input = buildBrainInput(
        batch.filter((b) => b.kind !== 'reaction'),
        tz(),
        new Date(),
        s.threads.findMessage,
      )
      input.text = withReacted(takeReactions(thread.id), live.ownerInput, input.text)
      // without any: the reaction that started it was taken back by now
      if (input.text) {
        // what the owner changed about the agent by hand since its last turn here
        notes = thread.kind === 'main' ? (s.agents.takeNotes?.(agent.id) ?? null) : null
        const noteLines = notes ? Object.values(notes) : []
        if (batch.some(isHandedOver)) input.text = `${forCalls(batch.filter(isHandedOver).every(isAsked), s.voice?.spokenIn(thread.id))}\n\n${input.text}`
        other = otherSide(thread, batch.some(isHandedOver))
        if (other.text) input.text = `${other.text}\n\n${input.text}`
        if (thread.kind === 'call' && !calls.has(thread.id) && !live.sumsUp) input.text += `\n\n${HUNG_UP}`
        if (isOldChat) input.text = `${toolsOnly()}\n\n${input.text}`
        isTold = isOldChat
        if (noteLines.length) input.text = `[igor · changes the owner made]\n${noteLines.join('\n')}\n\n${input.text}`
        live.phase = 'streaming'
        const { session } = entry
        let finished: AguiEvent | null = null
        const take = (ev: AguiEvent) => {
          if (ev.type === 'TOOL_CALL_START') {
            // kept with the call, so it reads the same everywhere, also when the plugin is gone
            const words = s.connectors.words(cleanToolName(String(ev.toolCallName ?? '')))
            if (words) ev = { ...ev, words }
          }
          if (ev.unread) live.unread = reminded === null
          // it may be reminded, and go on
          if (ev.type === 'RUN_FINISHED') return void (finished = ev)
          // in the main chat only its tools reach them: what it writes is a note
          if ((thread.kind === 'main' || live.sumsUp) && ev.type.startsWith('TEXT_MESSAGE_') && (!ev.role || ev.role === 'assistant')) ev = { ...ev, role: NOTE }
          s.threads.appendEvent(thread.id, runId, ev)
          fold.add(ev)
          if (!ev.subagentRunId) noteTold(live, ev)
          if (live.quiet && fold.result().some((p) => p.type !== 'thinking' && p.type !== 'interjection' && !(p.type === 'text' && p.private))) {
            live.quiet = false
            tellRun(thread, live)
            changed(thread.id)
          }
        }
        let outcome = await consume(session.send(input, { runId, ctx }), live, take)
        // Only its tools reach the owner, and what it wrote last may be for them: it's asked once, and once more when they wrote meanwhile.
        // That is never stored or shown, and whatever it says to it stays a note: sending its text for it once posted "I'm not sending this one" to the owner.
        const forgot = () => !live.interrupted && forgotToTell(thread, live, a.queue)
        for (let n = 1; outcome === 'ended' && !fold.error && forgot(); n++) {
          await live.steering
          if (reminded === live.steered.length || !forgot()) break
          reminded = live.steered.length
          settleReactions(thread.id, true)
          /** Its turn is over, and went well. That it can't be asked is only worth telling when they still wait for something. */
          const isOver = () => !live.asked && (live.sent || live.hasCard || !isTheirs(live))
          const wasAsked = live.asked
          live.wrote = live.noted = live.asked = false
          let problem = ''
          // Codex counts its messages from the start again
          const again = (id: unknown) => `${String(id)}-${n}`
          try {
            outcome = await consume(session.send({ text: nudgeText(live.forCall && !!callIn(thread.id)) }, { runId, ctx }), live, (ev) => {
              if (ev.type === 'RUN_STARTED') return
              if (ev.type === 'RUN_ERROR' && !wasAsked && isOver()) return void (problem = String(ev.message ?? 'it failed'))
              take({ ...ev, ...(ev.messageId !== undefined && { messageId: again(ev.messageId) }), ...(ev.toolCallId !== undefined && { toolCallId: again(ev.toolCallId) }) })
            })
          } catch (e) {
            if (live.interrupted || wasAsked || !isOver()) throw e
            problem = String(e)
          }
          if (!problem) continue
          log.warn(`run ${runId}: could not be reminded: ${problem}`)
          brokenSession = true
          break
        }
        if (finished && !fold.error) s.threads.appendEvent(thread.id, runId, finished)
        if (outcome === 'abandoned') brokenSession = true
        if (fold.error && !live.interrupted) {
          status = 'error'
          error = fold.error
        }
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
      unlimit()
      live.phase = 'finishing'
    }
    if (live.interrupted) status = live.cut ? 'done' : 'interrupted'
    // nothing joins anymore; what was on its way in is part of this turn, or waits for the next
    await live.steering
    /** it failed, and has to be given all of it again. Not when only the reminder did: by then it was through with all but what came since */
    const isLost = status === 'error' && reminded === null
    // talked over, not stopped: they go on from it
    if (live.unread && live.cut) a.unread.push(...[...batch, ...live.steered].filter(isWritten))
    else if (isLost) a.unread.unshift(...before)

    // Inputs that never got an answer go back on the queue, ahead of anything newer: on an error,
    // what was still waiting to join and what was steered in (the failed turn or the closed session
    // dropped it); on a stop, only what never reached the brain (steered input was part of the
    // stopped turn, like the rest of it). When only the call's work was to stop, the rest of it goes on.
    const all = [...batch, ...live.steered]
    if (live.dropped) forget(all.filter(isHandedOver))
    const isOnlyDropped = live.dropped && !live.stopped && status === 'interrupted'
    const goesOn = isOnlyDropped ? all.filter((q) => (q.kind === 'message' || q.kind === 'reaction') && !isHandedOver(q)) : []
    if (isOnlyDropped) error = DROPPED
    const left =
      status === 'error'
        ? [...live.early.splice(0), ...live.steered.slice(reminded ?? 0).filter((q) => !live.dropped || !isHandedOver(q))]
        : status === 'interrupted'
          ? [...goesOn, ...live.early.splice(0)]
          : []
    setWaits(left, true)
    enqueue(a, ...left)
    if (goesOn.length) enqueue(a, { message: unstored(thread.id, STOPPED_IN_CALL), files: [], kind: 'message' })
    if (isTold && status === 'done' && !live.unread) kvSet(toolsOnlyKey(thread.id), true)
    // when igor is stopping, its next start tells them again
    if (!(stopping && status === 'interrupted')) settleReactions(thread.id, status !== 'error' && !goesOn.length)
    if (isLost || (live.unread && live.interrupted)) other?.undo()
    if (isLost && notes && Object.keys(notes).length) {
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

    // the owner hears nothing of it yet: it goes again when that's over, unless it has done something already
    const passes = isLost && !userInitiated && !live.ownerInput && PASSES.has(fold.errorCode ?? '') && !fold.result().some((p) => p.type === 'tool')
    a.stuck = passes ? { since: a.stuck?.since ?? Date.now(), tried: Date.now() } : null
    if (a.stuck && a.stuck.tried - a.stuck.since < stuckMs && !stopping) {
      setWaits(batch, true)
      noteWork(batch, null)
      enqueue(a, ...batch)
      a.run = null
      custom(thread.id, runId, IgorEvent.run, { runId, status: 'error', at: now(), error })
      db().prepare('DELETE FROM run WHERE id = ?').run(runId)
      s.threads.setStatus(thread.id, 'idle')
      if (!(await waitsForBrain(a))) {
        held.set(a.threadId, agent.brain)
        changed(a.threadId)
        syncHeldTimer()
      }
      return
    }

    // the folded assistant message
    const parts = fold.result({ interrupted: live.interrupted })
    const finalText = fold.finalText()
    let message: Message | null = null
    if (parts.length) {
      try {
        message = s.threads.addMessage({ threadId: thread.id, role: 'assistant', parts, source: trigger, runId })
        custom(thread.id, runId, IgorEvent.message, message)
      } catch (e) {
        log.error('could not store the assistant message', e)
        if (diskFull(e)) {
          status = 'error'
          error = describeError(e, agent.brain)
        }
      }
    }
    if (live.sumsUp && status === 'done') {
      // it may have written the list first, and handed something over after it
      const early = parts.flatMap((p) => (p.type === 'text' ? p.text.split('\n').filter((l) => /^\s*- /.test(l)) : [])).join('\n')
      // without any after it did something: the end of what was said tells more than the titles
      noteCall(s, thread.id, finalText || early || (parts.some((p) => p.type === 'tool') ? undefined : ''))
    }
    if (live.overdue && status === 'interrupted') {
      status = 'error'
      error = `It took more than ${LIMIT_HOURS} hours, so igor stopped it.`
    }
    const unanswered = status === 'done' && !userInitiated && !live.ownerInput ? unansweredOk(runId) : null
    if (unanswered) {
      status = 'error'
      error = unanswered
    }
    // the owner's turn in the main chat: that it failed goes everywhere they talk to it (web and Matrix). Of a call that's over, too
    const everywhere = thread.kind === 'main' && (!isPrivate(thread, live) || (live.forCall && !callIn(thread.id)))
    if (status === 'error' && error && !live.sumsUp) {
      try {
        // of a call it isn't seen
        if (thread.kind === 'call') deliver(agent.mainThreadId, { role: 'system', parts: problem(error), source: 'system', runId, push: !calls.has(thread.id) })
        const notice = deliver(thread.id, { role: 'system', parts: problem(error, (everywhere || live.forCall) && !live.kickoff ? thread.id : undefined), source: 'system', runId })
        if (everywhere && !live.kickoff) emitOutbound({ agentId: agent.id, threadId: thread.id, message: notice, kind: 'reply' })
        else if (!userInitiated) reportBackgroundError(agent, thread, runId, error)
      } catch (e) {
        log.error('could not say what went wrong', e)
      }
    }
    // igor is stopping: the next start ends it and tells whoever should hear (recoverCutOff)
    const cutOff = stopping && status === 'interrupted'
    noteWork(all, status === 'done' && !live.dropped ? null : status === 'error' || cutOff ? 'failed' : 'stopped')
    noteWork(left, null)
    try {
      if (parts.some((p) => p.type === 'tool' && p.status === 'done' && entry?.acts.has(p.name))) db().prepare('UPDATE run SET acted = 1 WHERE id = ?').run(runId)
    } catch (e) {
      log.warn('could not store that the run did something', e)
    }
    custom(thread.id, runId, IgorEvent.run, { runId, status, at: now(), ...(error ? { error } : {}), ...(live.forCall ? { call: true } : {}) })
    a.run = null
    // who waits for its end (voice.ts) has something to put down for the next start
    if (cutOff) return changed(thread.id)
    setWaits(isSummingUp, false)
    endRun(runId, thread.id, status, error)

    try {
      afterRun({ a, thread, userInitiated, live, status, error, finalText })
    } catch (e) {
      log.error('delivery after run failed', e)
    }
  }

  /** What a turn is given, after what the owner's reactions say. `theirs`: it's a turn of theirs */
  function withReacted(told: Reacted[], theirs: boolean, text: string): string {
    const last = told.at(-1)
    if (!last) return text
    const header = theirs ? inputHeader({ source: last.source, createdAt: last.at }, new Date(), tz()) : `[igor · ${ownerName()}'s reactions since your last turn]`
    const lines = [header, ...told.map((r) => reactionLine(r, s.threads.findMessage(r.messageId)!))].join('\n')
    return [lines, text].filter(Boolean).join('\n\n')
  }

  /** The ones that wait start no turn any more: whichever comes next hears of them. */
  function holdReactions(a: Actor) {
    const isOne = (q: QueuedInput) => q.kind === 'reaction'
    setWaits([...a.queue, ...(a.run?.early ?? [])].filter(isOne), false)
    a.queue = a.queue.filter((q) => !isOne(q))
    if (a.run) a.run.early = a.run.early.filter((q) => !isOne(q))
  }

  /** A background run failed: tell the owner in the main thread. The same problem pushes at most every few hours; each task is still named, once until they've seen it. */
  const lastErrorPush = new Map<string, { text: string; at: number }>()
  function reportBackgroundError(agent: Agent, thread: Thread, runId: string, error: string) {
    const main = agent.mainThreadId
    if (thread.kind !== 'task' || thread.parentThreadId || !main) return // helpers report to their parent
    const text = because(`${nameOf(thread)} didn’t finish`, error)
    const unseen = db()
      .prepare("SELECT 1 FROM message WHERE thread_id = ? AND role = 'system' AND created_at > ? AND json_extract(parts, '$[0].text') = ?")
      .get(main, s.threads.readAt(main) ?? '', text)
    if (unseen) return
    const prev = lastErrorPush.get(agent.id)
    const repeat = !!prev && prev.text === error && Date.now() - prev.at < 6 * 60 * 60_000
    if (!repeat) lastErrorPush.set(agent.id, { text: error, at: Date.now() })
    deliver(main, { role: 'system', parts: problem(text, thread.id), source: 'system', runId, push: !repeat })
  }

  /** An OK it asked for in the background that nobody gave or refused: what it was for isn't done. */
  function unansweredOk(runId: string): string | null {
    const asked = db().prepare("SELECT title FROM approval WHERE run_id = ? AND status = 'expired' ORDER BY created_at LIMIT 1").get(runId) as { title: string } | undefined
    return asked ? `It needed your OK for “${asked.title}”.` : null
  }

  /** Delivery rules: what of this run reaches the owner, and follow-ups. */
  function afterRun(r: { a: Actor; thread: Thread; userInitiated: boolean; live: LiveRun; status: 'done' | 'error' | 'interrupted'; error: string | null; finalText: string }) {
    const { a, thread, live, finalText } = r

    // what they need of it is in the main chat
    if (thread.kind === 'call') return
    if (r.userInitiated && thread.kind !== 'main') return // the owner is talking to it directly (web): they see the reply

    if (thread.parentThreadId) {
      // a helper: its result goes back to whoever started it, once its queue is done. A turn of the owner's doesn't tell them
      if (a.queue.length && !a.queue.some((q) => USER_SOURCES.has(triggerOf(q)))) return
      if (r.status === 'done') reportToParent(thread, 'finished', finalText ? '' : live.sent ? `it already sent its result to ${ownerName()}.` : 'no result.', finalText)
      else if (r.status === 'error') reportToParent(thread, 'failed', r.error ?? 'unknown error', finalText)
      else reportToParent(thread, 'was stopped')
    }
  }

  /** What it told them, and whether anything came after that. */
  function noteTold(live: LiveRun, ev: AguiEvent) {
    if (ev.type === 'TEXT_MESSAGE_CONTENT' && !BLANK.test(String(ev.delta ?? ''))) live.wrote = live.noted = true
    if (ev.type !== 'TOOL_CALL_RESULT') return
    const call = live.fold.call(String(ev.toolCallId))
    if (call?.status !== 'done' || !TELLS.has(call.name) || (call.name === 'call_user' && !isPickedUp(call))) live.told = false
    else if (call.name !== 'say_in_call') live.inChat = true
    else live[isInChat(call) ? 'inChat' : 'inCall'] = true
  }

  const isTheirs = (live: LiveRun) => live.ownerInput || USER_SOURCES.has(live.trigger)

  /** It ends with words that reach nobody. */
  function forgotToTell(thread: Thread, live: LiveRun, next: QueuedInput[]): boolean {
    if (thread.kind === 'call' || thread.parentThreadId) return false
    if (thread.kind === 'main' && isTheirs(live)) {
      // they typed something and handed something over: an answer in one place isn't one in the other
      if (live.ownerInput && live.forCall && callIn(thread.id) && !(live.inChat && live.inCall)) return live.noted
      // they wait for the answer, so it has to come after all the work
      return live.wrote && (!live.told || live.asked)
    }
    // of what it does by itself they needn't hear the end, nor of any of it before the answer they wait for; and in a task's own chat they read what it writes
    return !isTheirs(live) && !live.sent && !!live.fold.finalText() && !hasOwner(next)
  }

  /** what came of a helper, for the one who started it */
  function reportToParent(helper: Thread, what: 'finished' | 'failed' | 'was stopped', why?: string, report?: string) {
    if (!helper.parentThreadId || !s.threads.get(helper.parentThreadId)) return
    const title = helper.title ? ` (“${helper.title}”)` : ''
    const context = `Helper ${what}${title}${why ? `: ${why}` : '.'}${report ? ` Its report ${quoted(report)}` : ''}`
    void post(helper.parentThreadId, { text: '', context, source: 'system' }).catch((e) => log.warn('could not report helper result', e))
  }

  /** input only the brain reads: never stored or shown */
  function unstored(threadId: string, text: string): Message {
    return { id: `note-${nanoid(10)}`, threadId, role: 'system', parts: [{ type: 'text', text }], source: 'system', runId: null, taskId: null, fromAgent: null, context: null, createdAt: now() }
  }

  /** the owner wrote into a turn that started without them (or reacted): it's theirs now, and they see that it's at work */
  function ownerJoined(thread: Thread, live: LiveRun, items: QueuedInput[]) {
    const wasPrivate = isPrivate(thread, live)
    const wasQuiet = live.quiet
    live.ownerInput = true
    live.quiet = (wasPrivate || wasQuiet) && onlyReacted(items)
    if (!wasPrivate && wasQuiet === live.quiet) return
    tellRun(thread, live)
    changed(thread.id)
  }

  // ── public API ───────────────────────────────────────────────────────────

  const isWords = (p?: MessagePart) => p?.type === 'text' && !p.private

  function react(messageId: string, emoji: string, on: boolean, source: 'web' | 'matrix', at = -1): Message {
    const before = s.threads.findMessage(messageId)
    const one = asEmoji(emoji)
    if (before?.role !== 'assistant') throw new ReactionError('Only what an assistant said can get a reaction.')
    if (!isKept(before.threadId)) throw new ReactionError('That was said in a call.')
    if (!one) throw new ReactionError('That isn’t one emoji.')
    // the last of its texts when none is named (a channel has them as one); a file alone has none
    const said = isWords(before.parts[at]) ? at : before.parts.findLastIndex(isWords)
    const part = said < 0 ? undefined : said
    const message = s.threads.react(before, one, on, part)
    if (message === before) return message
    const { threadId } = message
    // they have read it
    s.threads.markRead(threadId, message.createdAt)
    const isNews = noteReaction(threadId, { messageId, part, emoji: one, on, source, at: now() })
    if (isNews && on && isAnswer(one) && isLatest(message)) {
      const item = inputOf(s.threads.addMessage({ threadId, role: 'system', parts: [], source, runId: null, waits: true }))
      const a = actorFor(threadId)
      if (a.run?.phase === 'preparing' && !a.run.interrupted) a.run.early.push(item)
      else {
        enqueue(a, item)
        pump(a)
      }
    }
    return message
  }

  /** the owner wrote nothing after it */
  const isLatest = (m: Message) => (s.threads.latestOfOwner(m.threadId)?.createdAt ?? '') < m.createdAt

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
    const joins = !!live && !live.interrupted && !(isUnasked(item) || (isHandedOver(item) && live.took.some(isUnasked)))
    if (joins && live.phase === 'preparing') live.early.push(item)
    else if (joins && live.phase === 'streaming' && live.session) steer(a, thread, live, live.session, item)
    else {
      enqueue(a, item)
      pump(a)
    }
    return message
  }

  /** Into the turn that's going, where it is now; when it's refused, into the next one. */
  function steer(a: Actor, thread: Thread, live: LiveRun, session: BrainSession, item: QueuedInput) {
    const { source } = item.message
    const isTheirs = USER_SOURCES.has(source) && !isHandedOver(item)
    const rules = isHandedOver(item) ? `${forCalls(isAsked(item), s.voice?.spokenIn(thread.id))}\n\n` : ''
    const input: BrainInput = { ...buildBrainInput([item], tz(), new Date(), s.threads.findMessage), fromUser: OWNER_WROTE.has(source) }
    let told: Reacted[] = []
    let other: Told | null = null
    live.steering = live.steering
      .then(() => {
        // one from before waits for the next turn: this one must not get ahead of it. A stopped one would take it and say nothing
        if (a.queue.some((q) => q.kind !== 'reaction' && !isUnasked(q)) || live.interrupted || isSumUp(item.message)) throw new Error(live.interrupted ? 'the turn was stopped' : 'others are waiting')
        // they reacted before they wrote this
        if (isTheirs) told = takeReactions(thread.id)
        input.text = rules + withReacted(told, true, input.text)
        other = otherSide(thread, isHandedOver(item))
        if (other.text) input.text = `${other.text}\n\n${input.text}`
        if (thread.kind === 'call' && !calls.has(thread.id)) input.text += `\n\n${HUNG_UP}`
        return withTimeout(session.steer(input), controlTimeoutMs, 'steering')
      })
      .then(
        () => {
          live.steered.push(item)
          live.asked = true
          setWaits([item], false)
          noteWork([item], 'begun')
          if (isHandedOver(item)) callJoined(thread, live)
          if (!isTheirs) return
          holdReactions(a)
          ownerJoined(thread, live, [item])
        },
        (e) => {
          untakeReactions(thread.id, told)
          other?.undo()
          if (live.dropped && isHandedOver(item)) return forget([item])
          log.info(`steer failed, queueing for the next run: ${e instanceof Error ? e.message : e}`)
          enqueue(a, item)
          pump(a)
        },
      )
  }

  function deliver(threadId: string, m: { role: 'assistant' | 'system'; parts: MessagePart[]; source: MessageSource; runId?: string | null; push?: boolean }): Message {
    const message = s.threads.addMessage({ threadId, role: m.role, parts: m.parts, source: m.source, runId: m.runId ?? null })
    // it stands where it came in the turn that goes on here, whoever sent it (a call, a schedule): next to a long one it would be above
    // all of it, where nobody looks
    const run = actors.get(threadId)?.run
    const isInside = m.role === 'assistant' && !!run
    if (isInside) run.fold.interject(message.id)
    custom(threadId, isInside ? run.id : (m.runId ?? null), isInside ? IgorEvent.sent : IgorEvent.message, message)
    const thread = s.threads.get(threadId)
    if (thread) {
      s.threads.setStatus(threadId, thread.status) // bumps updated_at + publishes thread.changed
      const isAnswer = !!run && run.id === m.runId && (run.ownerInput || USER_SOURCES.has(run.trigger))
      if (m.push) emitOutbound({ agentId: thread.agentId, threadId, message, kind: isAnswer ? 'reply' : 'push' })
    }
    return message
  }

  function kickoff(threadId: string, text: string) {
    if (!s.threads.get(threadId)) throw new Error('Thread not found.')
    if (stopping) return
    const a = actorFor(threadId)
    enqueue(a, { message: unstored(threadId, `${text}\n[Say it with send_to_user.]`), files: [], kind: 'kickoff', trigger: 'web' })
    pump(a)
  }

  return {
    post,
    react,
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
      const thread = s.threads.get(threadId)
      const going = actors.get(threadId)
      if (going?.run || going?.queue.length) throw new Error('It’s still going.')
      const last = db().prepare('SELECT status FROM run WHERE thread_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(threadId) as { status: string } | undefined
      const first = 'SELECT id FROM message WHERE thread_id = :id ORDER BY created_at, rowid LIMIT 1'
      // what the owner last wrote or did (a reaction, the computer handed back), and what no turn answered before it; one they stopped isn't wanted any more
      const unanswered = `WITH said AS (SELECT id, created_at, rowid AS n, waits FROM message WHERE thread_id = :id AND source IN ('web', 'matrix', 'takeover', 'call') AND role <> 'assistant')
        SELECT id FROM said WHERE waits >= 0 AND (n = (SELECT n FROM said ORDER BY created_at DESC, n DESC LIMIT 1) OR created_at > (
          SELECT COALESCE(MAX(ended_at), '') FROM run WHERE thread_id = :id AND (status = 'done' OR (status = 'interrupted' AND error IS NULL))))
        ORDER BY created_at, n`
      const rows =
        last?.status === 'done'
          ? []
          : (db()
              .prepare(thread?.kind === 'task' ? first : unanswered)
              .all({ id: threadId }) as { id: string }[])
      const again = rows.map((r) => inputOf(s.threads.findMessage(r.id)!))
      if (!again.length) throw new Error('There’s nothing to try again.')
      const a = actorFor(threadId)
      setWaits(again, true)
      enqueue(a, ...again)
      pump(a)
    },

    isQuiet(threadId) {
      const live = actors.get(threadId)?.run
      return !!live && (live.quiet || isOwn(threadId, live))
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
      a.unread = []
      if (a.run) a.run.cut = false
      if (a.run) a.run.stopped = true
      holdReactions(a)
      if (a.run) await interruptRun(a.run, 'stopped by the owner')
      else {
        const dropped = a.queue
        a.queue = []
        setWaits(dropped, false)
        noteWork(dropped, 'stopped')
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

    cutIn(threadId) {
      const live = actors.get(threadId)?.run
      if (live?.phase !== 'streaming' || live.interrupted || live.trigger !== 'web') return false
      if (live.fold.result().some((p) => p.type === 'tool')) return false
      live.cut = true
      void interruptRun(live, 'the owner talks over it')
      return true
    },

    hold(callThreadId) {
      const thread = s.threads.get(callThreadId)
      const agent = thread && s.agents.get(thread.agentId)
      const main = agent && s.threads.get(agent.mainThreadId)
      if (!main) return () => {}
      calls.set(callThreadId, main.id)
      // the call's first: that one they wait for
      const both = [thread, main]
      void (async () => {
        // a turn that goes opens it, too; two at once would leave one without an owner
        for (const t of both) if (calls.has(callThreadId) && !actors.get(t.id)?.run) await warm(t, agent)
      })()
      return () => {
        if (!calls.delete(callThreadId)) return
        for (const { id } of both) {
          const entry = sessions.get(id)
          if (entry && !entry.busy) scheduleIdleClose(entry)
        }
        // they see that it's being worked on now
        const run = actors.get(main.id)?.run
        if (run?.forCall && !isPrivate(main, run)) tellRun(main, run)
      }
    },

    async handOver(callThreadId, runId, { title, brief }) {
      const main = s.threads.get(callThreadId)?.parentThreadId
      if (!main) throw new Error('This call has no chat.')
      await post(main, { text: '', context: handedOver(title, brief), source: 'call', runId })
      return this.hasSaid(callThreadId, runId)
    },

    hasSaid(callThreadId, runId) {
      const run = actors.get(callThreadId)?.run
      // "Let me look." before another tool isn't it: what that found is still to be said
      const last = run?.id === runId ? run.fold.result().findLast((p) => p.type === 'text' || (p.type === 'tool' && p.name !== 'hand_over' && p.name !== 'hang_up')) : null
      return last?.type === 'text'
    },

    async dropHandedOver(callThreadId) {
      const a = actors.get(s.threads.get(callThreadId)?.parentThreadId ?? '')
      if (!a) return false
      // something is just on its way in: into this turn, or the next
      if (a.run && !a.run.forCall) await a.run.steering
      const waiting = [...a.queue, ...(a.run?.early ?? [])].filter(isHandedOver)
      forget(waiting)
      a.queue = a.queue.filter((q) => !isHandedOver(q))
      const { run } = a
      if (run) run.early = run.early.filter((q) => !isHandedOver(q))
      const isOn = !!run?.forCall && !run.interrupted
      if (isOn) {
        run.dropped = true
        await interruptRun(run, 'stopped in the call')
      }
      return isOn || waiting.length > 0
    },

    sumsUp: (callThreadId) => !!actors.get(callThreadId)?.run?.sumsUp,

    sumUp(callThreadId, heard) {
      const said = s.threads.messages(callThreadId, { limit: 200 }).messages.some(isSpoken)
      // what came in it by itself the chat has already
      if (!said) return noteCall(s, callThreadId, reasonOf(callThreadId)?.topic ?? '')
      noteCall(s, callThreadId)
      post(callThreadId, { text: '', context: sumUp(heard), source: 'system' }).catch((e) => log.warn(`call ${callThreadId}: could not ask for what happened in it`, e))
    },

    workFor(callThreadId) {
      const run = actors.get(s.threads.get(callThreadId)?.parentThreadId ?? '')?.run
      return run?.forCall ? run.id : null
    },

    sayInCall(mainThreadId, text) {
      const call = callIn(mainThreadId)
      if (call) deliver(call, { role: 'assistant', parts: [{ type: 'text', text }], source: 'call' })
      return !!call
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
      slots.letThrough(() => true)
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
