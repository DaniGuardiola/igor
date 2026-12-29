// One Matrix bot ↔ one agent. Owns its connection (with reconnect/backoff), its direct room with the
// owner (a fresh one per agent), the bot's profile (name + avatar follow the agent), inbound catch-up,
// the outbox, typing/👀 signs of life, approval messages. Everything it starts
// (timers, listeners, bus subscriptions, the SDK client, the crypto lock) is released in stop().
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  ClientEvent,
  Direction,
  EventStatus,
  EventType,
  HttpApiEvent,
  MatrixError,
  MatrixEvent,
  MsgType,
  Preset,
  RelationType,
  RoomEvent,
  RoomStateEvent,
  SyncState,
  Visibility,
  type ICreateRoomStateEvent,
  type IEvent,
  type Room,
} from 'matrix-js-sdk'
import { asEmoji } from '@shared/emoji'
import type { Approval, MatrixAccount, Message, ReactionPart, ReplyPart, ThreadEvent } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { ReactionError, type Outbound, type Services } from '../../services'
import type { DB } from '../../db'
import { kvGet, kvSet } from '../../db'
import { bus, type AppEvent } from '../../bus'
import { logger } from '../../log'
import { avatarFile } from '../../agents/agents'
import { replyPart } from '../../threads/visible'
import { eventIdOf, forgetEvent, messageIdOf, noteEvent, partOf, reactionOf } from '../events'
import { ChannelError, deviceVerified, openMatrixSession, type MatrixSession } from './client'
import { actionLines, approvalText, formattedMessage, mapInbound, oneLine, outboundFiles, outboundTexts, parseApprovalAnswer, stripReplyFallback, type Answers, type Inbound } from './content'
import { sharedPath } from '../../shared-folders'
import { withTimeout } from '../../timeout'
import { downloadAttachment, encryptAttachment, MAX_INBOUND_BYTES, MAX_OUTBOUND_BYTES, TooLargeError } from './media'
import { createOutbox, sleep } from './outbox'
import { fileCheckpoint, messageRecovery } from './recovery'
import { seenKey, seenStore, type SeenStore } from './seen'
import { configProblem, getChannel, roomFor, updateChannelConfig, type ChannelRow } from './store'
import { typingSender } from './typing'

const log = logger('matrix')

export type SaveFile = (f: { threadId: string; name: string; mime: string; data: Buffer }) => { id: string; path: string } | Promise<{ id: string; path: string }>

export interface ChannelDeps {
  s: Services
  db: DB
  saveFile: SaveFile
  publicUrl(): string
}

export type ChannelState = 'connecting' | 'connected' | 'signed_out' | 'error' | 'off'

/** An error retrying won't fix (drop the outgoing item). */
class PermanentError extends Error {}

/** The server won't say anything else when it's asked again. */
const isRefused = (err: unknown) => err instanceof MatrixError && !!err.httpStatus && err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 429

const EYES_AFTER_MS = 20_000
const RECOVERY_POLL_MS = 30_000
const TYPING_REFRESH_MS = 10_000
const TYPING_MAX_MS = 30 * 60_000
const POISON_AFTER_MS = 10 * 60_000
const DAILY_REFRESH_MS = 24 * 3600_000
const POST_TIMEOUT_MS = 60_000
const TRANSCRIBE_TIMEOUT_MS = 120_000
const MAX_TAPS = 50
const ROOM_SYNC_TIMEOUT_MS = 30_000
const PROFILE_TIMEOUT_MS = 60_000

/** an owner-facing message not fully on Matrix yet (kept across restarts) */
interface PendingMessage {
  messageId: string
  roomId: string
  /** all it says, as one: how it went out before its texts went one by one */
  text: string
  /** its texts, each an event of its own; `part`: its place in the message, none for the links of its cards */
  texts?: { text: string; part?: number }[]
  fileIds: string[]
  reply?: ReplyPart
}

interface ApprovalLink {
  approvalId: string
  eventId: string
  /** the bot's own ✅/❌ reaction events (redacted once the approval is closed) */
  reactions: string[]
}

/** Apps show the message it answers themselves: its words in front went with Matrix 1.13 */
const inReplyTo = (eventId?: string) => (eventId ? { 'm.relates_to': { 'm.in_reply_to': { event_id: eventId } } } : {})

export class MatrixChannel {
  state: ChannelState = 'off'
  detail: string | null = null
  readonly id: string
  readonly agentId: string
  readonly mainThreadId: string
  /** this channel's row config; updated in place when the bot opens a new room */
  config: ChannelRow['config']

  /** the direct room with the owner for this agent ('' until it is opened on the first connect) */
  private room: string
  private readonly owner: string
  private readonly bot: string
  private readonly server: string
  private readonly seen: SeenStore
  private session: MatrixSession | null = null
  private token = ''
  private stopped = false
  private readonly stopCtl = new AbortController()
  private loop: Promise<void> | null = null
  private disconnect: ((reason: string) => void) | null = null
  private connectedAt = 0
  /** the owner's, in the room: 'invite' until they accept, 'leave' when they left or said no */
  private membership = 'join'
  private recovery: ReturnType<typeof messageRecovery<IEvent>> | null = null
  private connTimers: ReturnType<typeof setInterval>[] = []
  private connOff: (() => void)[] = []
  private readonly outbox
  private readonly setTyping
  private typing: { interval: ReturnType<typeof setInterval>; since: number } | null = null
  private eyes: ReturnType<typeof setTimeout> | null = null
  private readonly taps = new Map<string, { off: () => void; lastAt: number }>()
  private readonly sweep: ReturnType<typeof setInterval>
  private readonly poison = new Map<string, number>() // event id → first failure time
  private readonly mediaCache = new Map<string, { id: string; path: string }>() // event id → saved file
  private approvals: ApprovalLink[]
  /** approval messages already closed, so a late answer to one gets "already closed" instead of answering another */
  private closedApprovals: { approvalId: string; eventId: string }[]
  /** name + avatar last pushed to the bot's Matrix profile */
  private synced: { name: string; avatar: string | null } | null = null
  /** mxc:// URI of the bot's current avatar ('' = none), set by syncProfile */
  private avatarUri = ''

  constructor(
    row: ChannelRow,
    agent: { id: string; mainThreadId: string },
    private readonly deps: ChannelDeps,
  ) {
    this.id = row.id
    this.agentId = agent.id
    this.mainThreadId = agent.mainThreadId
    this.room = roomFor(row.config, agent.id) ?? '' // a room of another agent is never used
    this.owner = row.config.ownerUserId
    this.bot = row.config.botUserId
    this.server = (row.config.homeserver || '').replace(/\/+$/, '')
    this.config = row.config
    this.seen = seenStore(deps.db, row.id)
    this.approvals = kvGet<ApprovalLink[]>(this.approvalsKey) ?? []
    this.closedApprovals = kvGet<{ approvalId: string; eventId: string }[]>(this.closedApprovalsKey) ?? []
    this.outbox = createOutbox({
      ready: () => this.state === 'connected' && !!this.session,
      isPermanent: (err) => err instanceof PermanentError || isRefused(err),
      onDrop: (item, why) => log.warn(`${this.id}: dropped outgoing ${item.label}: ${why}`),
    })
    this.setTyping = typingSender((t) => (this.session && this.room ? this.session.client.sendTyping(this.room, t, 30_000) : Promise.resolve()))
    this.tap(this.mainThreadId)
    this.sweep = setInterval(() => this.sweepTaps(), 10 * 60_000)
    this.sweep.unref()
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  start() {
    if (this.loop) return
    this.resendPending()
    this.loop = this.run().catch((e) => log.error(`${this.id}: channel loop crashed`, e))
  }

  async stop() {
    if (this.stopped) return this.loop ?? undefined
    this.stopped = true
    this.stopCtl.abort()
    this.disconnect?.('stopping')
    clearInterval(this.sweep)
    this.clearEyes()
    for (const t of this.taps.values()) t.off()
    this.taps.clear()
    // let a reply that is on its way go out, briefly
    await this.outbox.drain(2_000)
    await this.outbox.stop()
    await this.loop
  }

  private setState(state: ChannelState, detail: string | null = null) {
    if (this.state === state && this.detail === detail) return
    this.state = state
    this.detail = detail
    bus.publish({ type: 'agents.changed' })
  }

  private async run() {
    let failures = 0
    while (!this.stopped) {
      this.setState('connecting')
      let reason: string
      try {
        await this.connect()
        if (this.stopped) break
        failures = 0
        this.connectedAt = Date.now()
        this.setState('connected')
        log.info(`${this.id}: connected as ${this.bot}`)
        reason = await new Promise<string>((resolve) => {
          this.disconnect = resolve
          if (this.stopped) resolve('stopping')
        })
        this.disconnect = null
      } catch (e) {
        failures++
        const err = e instanceof ChannelError ? e : new ChannelError('Matrix isn’t working right now. igor keeps trying.', 'transient', (e as Error)?.message ?? String(e))
        await this.teardown()
        if (this.stopped) break
        this.setState(err.kind === 'signed_out' ? 'signed_out' : 'error', err.message)
        const delay = err.kind !== 'transient' ? 10 * 60_000 : Math.min(5 * 60_000, 5_000 * 2 ** Math.min(failures - 1, 6))
        log.warn(`${this.id}: ${err.message}${err.why ? ` ${err.why}` : ''} (retrying in ${Math.round(delay / 1000)} s)`)
        await sleep(delay, this.stopCtl.signal)
        continue
      }
      await this.teardown()
      if (this.stopped) break
      log.info(`${this.id}: reconnecting (${reason})`)
      await sleep(3_000, this.stopCtl.signal)
    }
    await this.teardown()
    this.setState('off')
  }

  private async connect() {
    const problem = configProblem(this.config)
    if (problem) throw new ChannelError(problem, 'config')
    this.token = (await readFile(path.join(this.config.dataDir, 'token'), 'utf8').catch(() => '')).trim()
    if (!this.token) throw new ChannelError('igor isn’t signed in to it.', 'signed_out')
    const session = await openMatrixSession({ dataDir: this.config.dataDir, server: this.server, token: this.token })
    this.session = session
    if (this.stopped) return
    if (session.userId !== this.bot) throw new ChannelError(`igor is signed in as ${session.userId} instead.`, 'signed_out')
    if (!(await deviceVerified(session))) throw new ChannelError('Its encryption keys changed.', 'signed_out', "the device isn't cross-signed by its account")
    // profile first, so the owner's invite to a new room already shows the agent's name and avatar
    await withTimeout(this.syncProfile(true), PROFILE_TIMEOUT_MS, 'profile sync').catch((e) => log.warn(`${this.id}: profile sync failed`, e))
    if (this.stopped) return
    await this.ensureRoom()
    if (this.stopped) return
    await this.checkDM()
    const client = session.client

    const onTimeline = (_e: MatrixEvent, room?: Room) => {
      if (room?.roomId === this.room) this.pollInbound()
    }
    const onSync = (state: SyncState) => {
      if (this.state === 'connecting') return
      if (state === SyncState.Error) this.setState('error', 'Lost the connection to Matrix. igor keeps trying.')
      else if (state === SyncState.Syncing || state === SyncState.Prepared) {
        if (this.state === 'error') this.pollInbound() // catch up what came in while offline
        this.setState('connected')
      }
    }
    const onState = (ev: MatrixEvent) => {
      if (ev.getRoomId() === this.room && ev.getType() === EventType.RoomMember && ev.getStateKey() === this.owner) this.setMembership(ev.getContent().membership)
    }
    const onReceipt = (ev: MatrixEvent, room: Room) => {
      if (room.roomId === this.room) this.onReceipt(ev.getContent(), room)
    }
    const onLoggedOut = () => {
      log.error(`${this.id}: Matrix signed the bot out`)
      this.disconnect?.('signed out')
    }
    client.on(RoomEvent.Timeline, onTimeline)
    client.on(RoomEvent.Receipt, onReceipt)
    client.on(ClientEvent.Sync, onSync)
    client.on(HttpApiEvent.SessionLoggedOut, onLoggedOut)
    client.on(RoomStateEvent.Events, onState)
    this.connOff.push(
      () => client.off(RoomEvent.Timeline, onTimeline),
      () => client.off(RoomEvent.Receipt, onReceipt),
      () => client.off(ClientEvent.Sync, onSync),
      () => client.off(HttpApiEvent.SessionLoggedOut, onLoggedOut),
      () => client.off(RoomStateEvent.Events, onState),
    )
    // asked, not looked up: the client loads members only as it needs them
    this.setMembership(
      await client.getStateEvent(this.room, EventType.RoomMember, this.owner).then(
        (c) => c.membership,
        (e) => {
          if (e instanceof MatrixError && e.httpStatus === 404) return 'leave'
          throw e
        },
      ),
    )

    const checkpoint = fileCheckpoint(path.join(this.config.dataDir, 'messages-checkpoint.json'), this.room)
    this.recovery = messageRecovery<IEvent>({
      checkpoint,
      hasSeenAny: async () => (await checkpoint.sameRoom()) && this.seen.any(),
      page: (from, dir) => client.createMessagesRequest(this.room, from, 100, dir === 'b' ? Direction.Backward : Direction.Forward) as any,
      seen: (ev) => !!ev.event_id && this.seen.has(ev.event_id),
      receive: (ev) => this.handle(ev),
    })
    this.seen.prune()
    this.connTimers.push(
      setInterval(() => this.pollInbound(), RECOVERY_POLL_MS),
      setInterval(() => this.maybeDailyRefresh(), 3600_000),
    )
    for (const t of this.connTimers) t.unref()
    this.pollInbound()
    if (this.deps.s.conversation.isRunning(this.mainThreadId) && !this.deps.s.conversation.isQuiet(this.mainThreadId)) this.typingOn()
    // Close approval messages left open (e.g. expired by a restart) so they stop inviting an answer.
    this.deps.s.approvals.pending(this.agentId) // expires approvals left over from a previous process
    this.onApprovalsChanged()
  }

  private async teardown() {
    for (const t of this.connTimers) clearInterval(t)
    this.connTimers = []
    for (const off of this.connOff) off()
    this.connOff = []
    const recovery = this.recovery
    this.recovery = null
    // a message mid-admission (transcription, posting) may take a while; don't hold shutdown for it
    if (recovery) await withTimeout(recovery.stop(), 5_000, 'catch-up').catch(() => {})
    this.typingOff()
    const session = this.session
    if (!session) return
    await withTimeout(this.setTyping(false), 3_000, 'typing').catch(() => {})
    this.session = null
    await session.close().catch((e) => log.error(`${this.id}: closing the Matrix session failed`, e))
  }

  private maybeDailyRefresh() {
    // matrix-js-sdk keeps every timeline event of the process in memory; a fresh client once a day
    // (at a quiet moment) keeps a months-long process flat.
    if (Date.now() - this.connectedAt < DAILY_REFRESH_MS) return
    if (this.deps.s.conversation.isRunning(this.mainThreadId) || this.outbox.size()) return
    this.disconnect?.('daily refresh')
  }

  // ── the room ──────────────────────────────────────────────────────────────

  /**
   * The bot's direct room with the owner for this agent. The first start for an agent opens a new
   * encrypted DM named after it (the owner is invited) and leaves the room the bot was in before, so
   * no earlier conversation stays attached and nothing old is read. Later starts reuse the room.
   */
  private async ensureRoom() {
    const client = this.requireSession().client
    const mine = roomFor(this.config, this.agentId)
    if (mine) {
      this.room = mine
      await this.waitForRoom(mine)
      return
    }
    const name = this.deps.s.agents.get(this.agentId)?.name?.trim() || undefined
    const initial_state: ICreateRoomStateEvent[] = [
      { type: EventType.RoomEncryption, state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } },
      // not 'joined': messages sent before the owner accepts the invite are encrypted for them too
      { type: EventType.RoomHistoryVisibility, state_key: '', content: { history_visibility: 'shared' } },
    ]
    if (this.avatarUri) initial_state.push({ type: EventType.RoomAvatar, state_key: '', content: { url: this.avatarUri } })
    let roomId: string
    try {
      roomId = (await client.createRoom({ preset: Preset.TrustedPrivateChat, visibility: Visibility.Private, is_direct: true, invite: [this.owner], name, initial_state })).room_id
    } catch (e) {
      throw new ChannelError(`Couldn’t open a chat with ${this.owner}. igor keeps trying.`, 'transient', (e as Error).message)
    }
    // their Matrix ID changed while it was made: this room is for the old one (the next start leaves it and opens another)
    if ((getChannel(this.deps.db, this.id)?.config.ownerUserId ?? this.owner) !== this.owner) throw new Error("the owner's Matrix ID changed")
    // Remember it at once: a restart from here on reuses this room instead of opening another.
    const old = new Set([
      this.config.roomId,
      ...client
        .getRooms()
        .filter((r) => r.getMyMembership() === 'join')
        .map((r) => r.roomId),
    ])
    old.delete(roomId)
    old.delete('')
    this.config = updateChannelConfig(this.deps.db, this.id, { roomId, roomAgentId: this.agentId }) ?? { ...this.config, roomId, roomAgentId: this.agentId }
    this.room = roomId
    // approval messages of the old room can't be answered or edited here
    this.approvals = []
    this.closedApprovals = []
    this.saveApprovals()
    kvSet(this.closedApprovalsKey, this.closedApprovals)
    log.info(`${this.id}: opened a new direct room ${roomId} with ${this.owner}${name ? ` for ${name}` : ''}`)
    await this.markDirect(roomId, old)
    for (const r of old) await client.leave(r).catch((e) => log.warn(`${this.id}: couldn't leave old room ${r}: ${(e as Error).message}`))
    await this.waitForRoom(roomId)
    void this.deps.s.agents.helloOnMatrix(this.agentId).catch((e) => log.warn(`${this.id}: couldn't say hello in the new chat`, e))
  }

  /** Record the room as the bot's DM with the owner (m.direct), dropping rooms it is leaving. Best effort. */
  private async markDirect(roomId: string, leaving: Set<string>) {
    const client = this.requireSession().client
    try {
      const current = (client.getAccountData(EventType.Direct)?.getContent() ?? {}) as Record<string, string[]>
      const next: Record<string, string[]> = {}
      for (const [user, rooms] of Object.entries(current)) {
        const kept = (Array.isArray(rooms) ? rooms : []).filter((r) => r !== roomId && !leaving.has(r))
        if (kept.length) next[user] = kept
      }
      next[this.owner] = [roomId, ...(next[this.owner] ?? [])]
      await client.setAccountData(EventType.Direct, next)
    } catch (e) {
      log.warn(`${this.id}: couldn't mark the room as a direct chat: ${(e as Error).message}`)
    }
  }

  /** Wait until the room is in the client with encryption on (never send to a room we can't encrypt for). */
  private async waitForRoom(roomId: string) {
    const client = this.requireSession().client
    const deadline = Date.now() + ROOM_SYNC_TIMEOUT_MS
    while (!this.stopped) {
      if (client.getRoom(roomId) && (await client.getCrypto()?.isEncryptionEnabledInRoom(roomId))) return
      if (Date.now() > deadline) throw new ChannelError('Its chat isn’t there yet. igor keeps trying.', 'transient', "the room hasn't synced")
      await sleep(250, this.stopCtl.signal)
    }
  }

  /** Only the bot and the owner may be in the room (the owner may still be invited, not joined yet). */
  private async checkDM() {
    const client = this.session?.client
    if (!client || !this.room) throw new ChannelError('Not connected to Matrix.', 'transient')
    const joined = Object.keys((await client.getJoinedRoomMembers(this.room)).joined)
    const invited =
      client
        .getRoom(this.room)
        ?.getMembersWithMembership('invite')
        .map((m) => m.userId) ?? []
    if (!joined.includes(this.bot) || [...joined, ...invited].some((u) => u !== this.bot && u !== this.owner))
      throw new ChannelError('Somebody else is in its chat, so it doesn’t write there.', 'config')
  }

  private setMembership(m: unknown) {
    const next = m === 'join' || m === 'invite' ? m : 'leave'
    if (next === this.membership) return
    this.membership = next
    bus.publish({ type: 'agents.changed' })
  }

  /** They left, or said no to the first one. */
  async inviteOwner() {
    await this.requireSession().client.invite(this.room, this.owner)
    this.setMembership('invite')
  }

  // ── inbound ───────────────────────────────────────────────────────────────

  private pollInbound() {
    void this.recovery?.poll().catch((e) => {
      const line = `${this.id}: message catch-up failed: ${(e as Error).message}`
      if (this.state === 'connected') log.warn(line)
      else log.debug(line) // offline: the sync loop reports that already
    })
  }

  /** The owner read up to one of the room's events: in igor, up to the last message of ours before it. */
  private onReceipt(content: Record<string, Record<string, Record<string, unknown>>>, room: Room) {
    const read = new Set(Object.keys(content).filter((id) => content[id]['m.read']?.[this.owner]))
    const events = room.getLiveTimeline().getEvents()
    for (let i = events.findLastIndex((e) => read.has(e.getId()!)); i >= 0; i--) {
      const message = this.sentAs(events[i].getUnsigned().transaction_id ?? events[i].getTxnId())
      if (message) return this.deps.s.threads.markRead(message.threadId, message.createdAt)
    }
  }

  /** A message's parts go out as igor-<its id>, igor-<its id>-f0… */
  private sentAs(txnId?: string): Message | null {
    const id = /^igor-(.+)/.exec(txnId ?? '')?.[1]
    const { threads } = this.deps.s
    return id ? (threads.findMessage(id) ?? threads.findMessage(id.replace(/-[ft]\d+$/, ''))) : null
  }

  /** What an event of the room is in igor: one of its messages, or the owner's */
  private async messageOf(eventId: string): Promise<Message | null> {
    const { threads } = this.deps.s
    const known = messageIdOf(this.deps.db, eventId)
    const message = known ? threads.findMessage(known) : threads.findByExternalId(eventId)
    if (message) return message
    // sent before igor noted its events: the server still knows what it was sent as
    const sent = this.sentAs((await this.fetchEvent(eventId))?.getUnsigned().transaction_id)
    if (sent) noteEvent(this.deps.db, eventId, sent.id)
    return sent
  }

  /** null: it isn't in the room */
  private async fetchEvent(eventId: string): Promise<MatrixEvent | null> {
    const { client } = this.requireSession()
    try {
      const event = new MatrixEvent({ ...(await client.fetchRoomEvent(this.room, eventId)), room_id: this.room })
      await client.decryptEventIfNeeded(event)
      return event
    } catch (e) {
      if (isRefused(e)) return null
      throw e
    }
  }

  private async wordsOf(eventId: string): Promise<string> {
    const event = await this.fetchEvent(eventId)
    const body = event && !event.isDecryptionFailure() ? event.getContent().body : ''
    return typeof body === 'string' ? stripReplyFallback(body).text : ''
  }

  /** Admit one history event. Throws to retry later (cursor stays before it). */
  private async handle(raw: IEvent) {
    const eventId = raw.event_id
    if (!eventId || raw.sender !== this.owner || this.seen.has(eventId)) return
    const session = this.session
    if (!session) throw new Error('not connected')
    const event = new MatrixEvent({ ...raw, room_id: this.room })
    try {
      await session.client.decryptEventIfNeeded(event)
      if (event.isDecryptionFailure()) throw new Error("the message couldn't be decrypted (missing keys)")
      const inbound = mapInbound({ event_id: eventId, type: event.getType(), sender: event.getSender(), redacts: raw.redacts, content: event.getContent() }, this.owner)
      await this.admit(inbound, eventId, event)
    } catch (e) {
      const first = this.poison.get(eventId) ?? Date.now()
      if (Date.now() - first < POISON_AFTER_MS) {
        if (!this.poison.has(eventId)) {
          this.poison.set(eventId, first)
          if (this.poison.size > 100) this.poison.delete(this.poison.keys().next().value!)
        }
        throw e
      }
      // A message that keeps failing must not block everything after it.
      log.error(`${this.id}: giving up on ${eventId}`, e)
      const when = raw.origin_server_ts ? new Date(raw.origin_server_ts).toTimeString().slice(0, 5) : 'earlier'
      this.sendNotice(`I couldn’t take one of your messages (sent ${when}): ${oneLine((e as Error).message, 160)}. Could you send it again?`, `poison-${seenKey(eventId).slice(0, 32)}`)
    }
    this.poison.delete(eventId)
    this.mediaCache.delete(eventId)
    this.seen.add(eventId)
  }

  private async admit(inbound: Inbound, eventId: string, event: MatrixEvent) {
    const { s } = this.deps
    switch (inbound.kind) {
      case 'ignore':
        return
      case 'reaction': {
        const link = this.approvals.find((a) => a.eventId === inbound.target)
        if (!link && !this.closedApprovals.some((c) => c.eventId === inbound.target)) return this.reacted(eventId, inbound.target, inbound.key)
        const answer = parseApprovalAnswer(inbound.key)
        if (answer === null) return
        if (link && this.approvalOpen(link.approvalId)) s.approvals.resolve(link.approvalId, answer, 'matrix')
        else this.alreadyClosed(inbound.target, eventId)
        return
      }
      case 'redaction': {
        const reaction = reactionOf(this.deps.db, inbound.target)
        if (!reaction) return
        if (reaction.isLast) s.conversation.react(reaction.messageId, reaction.emoji, false, 'matrix')
        forgetEvent(this.deps.db, inbound.target)
        return
      }
      case 'video':
        this.sendNotice('I can’t watch videos yet. Send an image, a voice note or text instead.', `video-${seenKey(eventId).slice(0, 32)}`)
        return
      case 'text': {
        const answer = parseApprovalAnswer(inbound.text)
        if (answer !== null && this.answerApproval(inbound.replyTo, answer, eventId)) {
          this.readReceipt(event)
          return
        }
        await this.post(eventId, event, inbound, inbound.text, [])
        return
      }
      case 'media': {
        if (inbound.size && inbound.size > MAX_INBOUND_BYTES) return this.tooLarge(eventId)
        let saved = this.mediaCache.get(eventId)
        if (!saved) {
          let data: Buffer
          try {
            data = await downloadAttachment(this.server, this.token, { url: inbound.url, file: inbound.file })
          } catch (e) {
            if (e instanceof TooLargeError) return this.tooLarge(eventId)
            throw e
          }
          saved = await this.deps.saveFile({ threadId: this.mainThreadId, name: inbound.name, mime: inbound.mime, data })
          this.mediaCache.set(eventId, saved)
          if (this.mediaCache.size > 20) this.mediaCache.delete(this.mediaCache.keys().next().value!)
        }
        let text = inbound.caption
        if (inbound.media === 'audio') {
          if (!s.transcription.available()) {
            this.sendNotice('I can’t listen to voice notes right now (transcription isn’t set up). Could you type it?', `voice-${seenKey(eventId).slice(0, 32)}`)
            return
          }
          const transcript = (await withTimeout(s.transcription.transcribe(saved.path, inbound.mime), TRANSCRIBE_TIMEOUT_MS, 'transcription')).trim()
          text = `🎙️ ${transcript || '(silence)'}`
        }
        await this.post(eventId, event, inbound, text, [saved.id])
        return
      }
    }
  }

  /**
   * A yes/no from the owner. A reply answers the approval it replies to (or says it is already closed);
   * only a plain message answers the latest pending one. Returns false when it isn't an approval
   * answer after all (a reply to some other message), so it goes to the assistant as text.
   */
  private answerApproval(replyTo: string | undefined, answer: boolean, eventId: string): boolean {
    const { s } = this.deps
    if (replyTo) {
      const link = this.approvals.find((a) => a.eventId === replyTo)
      if (link && this.approvalOpen(link.approvalId)) {
        s.approvals.resolve(link.approvalId, answer, 'matrix')
        return true
      }
      if (link || this.closedApprovals.some((c) => c.eventId === replyTo)) {
        this.alreadyClosed(replyTo, eventId)
        return true
      }
      return false
    }
    const target = s.approvals.latestPending(this.agentId)
    if (!target) return false
    s.approvals.resolve(target.id, answer, 'matrix')
    return true
  }

  /** Pending and still answerable (pending() first expires approvals left over from a previous process). */
  private approvalOpen(approvalId: string) {
    return this.deps.s.approvals.pending(this.agentId).some((a) => a.id === approvalId)
  }

  /** The owner answered an approval message that is already closed: say so and close the message. */
  private alreadyClosed(approvalEventId: string, answerEventId: string) {
    const approvalId = (this.approvals.find((a) => a.eventId === approvalEventId) ?? this.closedApprovals.find((c) => c.eventId === approvalEventId))?.approvalId
    const status = approvalId ? this.approvalStatus(approvalId) : null
    const text =
      status === 'approved'
        ? 'You said yes to that already.'
        : status === 'denied'
          ? 'You said no to that already.'
          : 'There was no answer in time, so it didn’t happen. Ask me again if you still want it.'
    this.sendNotice(text, `closed-${seenKey(answerEventId).slice(0, 32)}`)
    this.onApprovalsChanged()
  }

  private tooLarge(eventId: string) {
    this.sendNotice('That file is too big for me (10 MB max). Could you send a smaller one?', `large-${seenKey(eventId).slice(0, 32)}`)
  }

  /** The owner's reaction to a message. Nothing, unless it's an emoji on one of the assistant's. */
  private async reacted(eventId: string, target: string, key: string) {
    const emoji = asEmoji(key)
    const message = emoji && (await this.messageOf(target))
    if (!message) return
    try {
      this.deps.s.conversation.react(message.id, emoji, true, 'matrix', partOf(this.deps.db, target))
    } catch (e) {
      if (e instanceof ReactionError) return
      throw e
    }
    noteEvent(this.deps.db, eventId, message.id, emoji)
  }

  private async post(eventId: string, event: MatrixEvent, { replyTo, quoted }: Answers, text: string, fileIds: string[]) {
    const { s } = this.deps
    if (!s.threads.findByExternalId(eventId)) {
      const answered = replyTo ? await this.messageOf(replyTo) : null
      const isShown = answered && replyPart(answered)
      if (replyTo && !isShown) {
        // an approval, a notice of igor's …: what it says has to do
        const words = quoted ?? (await this.wordsOf(replyTo))
        if (words) text = `(replying to: "${oneLine(words, 200)}")\n${text}`
      }
      await withTimeout(
        s.conversation.post(this.mainThreadId, { text, fileIds, ...(isShown ? { replyTo: { id: answered.id, part: partOf(this.deps.db, replyTo!) } } : {}), source: 'matrix', externalId: eventId }),
        POST_TIMEOUT_MS,
        'posting the message',
      )
    }
    this.readReceipt(event)
    this.scheduleEyes(eventId)
  }

  private readReceipt(event: MatrixEvent) {
    void this.session?.client.sendReadReceipt(event).catch((e) => log.debug(`${this.id}: read receipt failed`, e))
  }

  // ── signs of life ─────────────────────────────────────────────────────────

  private scheduleEyes(eventId: string) {
    this.clearEyes()
    this.eyes = setTimeout(() => {
      this.eyes = null
      if (this.stopped || !this.deps.s.conversation.isRunning(this.mainThreadId)) return
      this.outbox.push({ label: '👀', send: () => this.react(eventId, '👀', `eyes-${seenKey(eventId).slice(0, 32)}`).then(() => {}) })
    }, EYES_AFTER_MS)
    this.eyes.unref()
  }

  private clearEyes() {
    if (this.eyes) clearTimeout(this.eyes)
    this.eyes = null
  }

  private typingOn() {
    if (this.typing || this.stopped) return
    const refresh = () => {
      const t = this.typing
      if (!t) return
      if (Date.now() - t.since > TYPING_MAX_MS || !this.deps.s.conversation.isRunning(this.mainThreadId)) return this.typingOff()
      this.setTyping(true).catch((e) => log.debug(`${this.id}: typing failed`, e))
    }
    this.typing = { interval: setInterval(refresh, TYPING_REFRESH_MS), since: Date.now() }
    this.typing.interval.unref()
    this.setTyping(true).catch((e) => log.debug(`${this.id}: typing failed`, e))
  }

  private typingOff() {
    if (!this.typing) return
    clearInterval(this.typing.interval)
    this.typing = null
    this.setTyping(false).catch(() => {})
  }

  // ── thread taps (run lifecycle, takeovers) ────────────────────────────────

  private tap(threadId: string) {
    const existing = this.taps.get(threadId)
    if (existing) {
      existing.lastAt = Date.now()
      return
    }
    const off = bus.onThread(threadId, (ev) => this.onThreadEvent(threadId, ev))
    this.taps.set(threadId, { off, lastAt: Date.now() })
    if (this.taps.size > MAX_TAPS) {
      for (const [id, t] of this.taps)
        if (id !== this.mainThreadId) {
          t.off()
          this.taps.delete(id)
          break
        }
    }
  }

  private sweepTaps() {
    const cutoff = Date.now() - 3600_000
    for (const [id, t] of this.taps) {
      if (id === this.mainThreadId || t.lastAt > cutoff || this.deps.s.conversation.isRunning(id)) continue
      t.off()
      this.taps.delete(id)
    }
  }

  private onThreadEvent(threadId: string, ev: ThreadEvent) {
    const t = this.taps.get(threadId)
    if (t) t.lastAt = Date.now()
    const data = ev.data as { type?: string; name?: string; value?: any }
    if (data?.type !== 'CUSTOM') return
    if (data.name === IgorEvent.reaction && threadId === this.mainThreadId) this.reactToOwner(data.value)
    if (data.name === IgorEvent.run && threadId === this.mainThreadId) {
      const status = data.value?.status
      if (status === 'running') {
        // a turn the owner didn't start, or only reacted to, may end with nothing for them
        if (data.value.private || data.value.quiet) this.typingOff()
        else this.typingOn()
      } else if (status === 'done' || status === 'error' || status === 'interrupted') {
        this.typingOff()
        this.clearEyes()
      }
    }
    // takeover links reach Matrix as the computer's push message (onOutbound), not from here
  }

  /**
   * The assistant reacted (react tool) to a message of the owner's: mirror it on Matrix when that
   * message came from there. What the app sent shows it there only, and so do the owner's own.
   */
  private reactToOwner({ messageId, reactions }: { messageId: string; reactions: ReactionPart[] }) {
    const row = this.deps.db.prepare('SELECT source, external_id FROM message WHERE id = ?').get(messageId) as { source: string; external_id: string | null } | undefined
    const target = row?.source === 'matrix' ? row.external_id : null
    if (!target) return
    this.clearEyes() // the reaction is the sign of life
    // the others went out when they came
    const emoji = reactions.at(-1)?.emoji
    if (emoji) this.outbox.push({ label: `reaction ${emoji}`, send: () => this.react(target, emoji, `react-${seenKey(`${target} ${emoji}`).slice(0, 32)}`).then(() => {}) })
  }

  // ── outbound ──────────────────────────────────────────────────────────────

  /** A message for the owner (reply or push). */
  sendMessage(o: Outbound) {
    if (o.kind === 'reply' && !this.room) return // no chat with the owner here yet: nothing to reply in
    if (o.kind === 'reply') this.clearEyes() // the answer is the sign of life
    const slug = this.deps.s.agents.get(this.agentId)?.slug ?? ''
    const links = actionLines(o.message.parts, this.deps.publicUrl(), slug)
    // which of its texts an event is only counts when there are several
    const said = outboundTexts(o.message.parts)
    const texts = [...(said.length > 1 ? said : said.map(({ text }) => ({ text }))), ...(links ? [{ text: links }] : [])]
    const text = texts.map((t) => t.text).join('\n\n')
    const fileIds = outboundFiles(o.message.parts).map((f) => f.fileId)
    if (!text && !fileIds.length) return
    const reply = o.message.parts.find((p) => p.type === 'reply')
    const p: PendingMessage = { messageId: o.message.id, roomId: this.room, text, texts, fileIds, reply }
    kvSet(this.pendingKey, [...this.pending().filter((x) => x.messageId !== p.messageId), p].slice(-200))
    this.deliver(p)
  }

  /** Queue a message's parts; it is forgotten once the last one is sent or dropped. Same txn ids on a resend, so Matrix posts each once. */
  private deliver(p: PendingMessage) {
    const parts: { label: string; send(): Promise<void> }[] = []
    const txnId = `igor-${p.messageId}`
    const note = (eventId: string, part?: number) => noteEvent(this.deps.db, eventId, p.messageId, null, part)
    // each text is a message of its own, as in the app (one waiting from before goes as it was)
    const texts = p.texts ?? (p.text ? [{ text: p.text }] : [])
    texts.forEach(({ text, part }, i) =>
      parts.push({
        label: `message ${p.messageId}${i ? ` ${i}` : ''}`,
        send: async () => {
          const { to, quote } = await this.answered(i ? undefined : p.reply)
          note(await this.sendText([quote, text].filter(Boolean).join('\n\n'), i ? `${txnId}-t${i}` : txnId, to), part)
        },
      }),
    )
    p.fileIds.forEach((fileId, i) =>
      parts.push({
        label: `file ${fileId}`,
        send: async () => {
          const { to, quote } = await this.answered(i || texts.length ? undefined : p.reply)
          if (quote) note(await this.sendText(quote, txnId))
          note(await this.sendFile(fileId, `${txnId}-f${i}`, to))
        },
      }),
    )
    parts.forEach((part, i) => this.outbox.push({ ...part, keep: true, done: i === parts.length - 1 ? () => this.forgetPending(p.messageId) : undefined }))
  }

  /** The event of the message that `reply` answers, or its words when it isn't in the room (they wrote it in the app). */
  private async answered(reply?: ReplyPart): Promise<{ to?: string; quote?: string }> {
    if (!reply) return {}
    const to = eventIdOf(this.deps.db, reply.messageId)
    return to && (await this.fetchEvent(to)) ? { to } : { quote: `> ${reply.text}` }
  }

  /** Messages a previous run didn't get out; never into another room than the one they were for. */
  private resendPending() {
    const all = this.pending()
    // one queued before any room existed has no room to check: it may be for another assistant or Matrix ID
    const here = all.filter((p) => p.roomId && p.roomId === this.room)
    if (here.length < all.length) {
      log.warn(`${this.id}: not resending ${all.length - here.length} message(s) meant for an earlier room`)
      kvSet(this.pendingKey, here)
    }
    for (const p of here) this.deliver(p)
  }

  private pending() {
    return kvGet<PendingMessage[]>(this.pendingKey) ?? []
  }

  private forgetPending(messageId: string) {
    kvSet(
      this.pendingKey,
      this.pending().filter((p) => p.messageId !== messageId),
    )
  }

  private get pendingKey() {
    return `matrix.outbox.${this.id}`
  }

  sendApproval(a: Approval) {
    if (this.approvals.some((l) => l.approvalId === a.id)) return
    this.outbox.push({
      label: `approval ${a.id}`,
      keep: true,
      send: async () => {
        const fresh = this.approvalStatus(a.id)
        if (fresh && fresh !== 'pending') return // answered on the web before we got to it
        const eventId = await this.sendText(approvalText({ ...a, status: 'pending' }), `approval-${a.id}`)
        const link: ApprovalLink = { approvalId: a.id, eventId, reactions: [] }
        this.approvals = [...this.approvals.filter((l) => l.approvalId !== a.id), link].slice(-50)
        this.saveApprovals()
        // Pre-react so the owner can answer with one tap in Beeper.
        for (const key of ['✅', '❌']) {
          try {
            link.reactions.push(await this.react(eventId, key, `approval-${a.id}-${key === '✅' ? 'yes' : 'no'}`))
          } catch (e) {
            log.debug(`${this.id}: approval reaction failed`, e)
          }
        }
        this.saveApprovals()
        this.onApprovalsChanged() // in case it was answered meanwhile
      },
    })
  }

  /** Bus app events relevant to this channel. */
  onAppEvent(ev: AppEvent) {
    if (ev.type === 'approvals.changed' && ev.agentId === this.agentId) this.onApprovalsChanged()
    else if (ev.type === 'thread.changed' && ev.agentId === this.agentId) this.tap(ev.threadId)
  }

  /** Edit closed approval messages to show the outcome and remove the bot's reaction hints. */
  private onApprovalsChanged() {
    for (const link of this.approvals) {
      const status = this.approvalStatus(link.approvalId)
      if (!status || status === 'pending') continue
      this.approvals = this.approvals.filter((l) => l !== link)
      this.saveApprovals()
      this.closedApprovals = [...this.closedApprovals.filter((c) => c.eventId !== link.eventId), { approvalId: link.approvalId, eventId: link.eventId }].slice(-100)
      kvSet(this.closedApprovalsKey, this.closedApprovals)
      const row = this.deps.db.prepare('SELECT title, detail FROM approval WHERE id = ?').get(link.approvalId) as { title: string; detail: string } | undefined
      if (!row) continue
      const text = approvalText({ title: row.title, detail: row.detail, status: status as Approval['status'] })
      this.outbox.push({
        label: `approval ${link.approvalId} closed`,
        keep: true,
        send: async () => {
          await this.editText(link.eventId, text, `approval-${link.approvalId}-${status}`)
          for (const r of link.reactions) await this.session?.client.redactEvent(this.room, r, `redact-${seenKey(r).slice(0, 32)}`).catch(() => {})
        },
      })
    }
  }

  private approvalStatus(id: string): string | null {
    const row = this.deps.db.prepare('SELECT status FROM approval WHERE id = ?').get(id) as { status: string } | undefined
    return row?.status ?? null
  }

  private get approvalsKey() {
    return `matrix.approvals.${this.id}`
  }
  private get closedApprovalsKey() {
    return `matrix.approvals-closed.${this.id}`
  }
  private saveApprovals() {
    kvSet(this.approvalsKey, this.approvals)
  }

  private sendNotice(text: string, txnId: string) {
    this.outbox.push({ label: 'notice', send: () => this.sendText(text, txnId).then(() => {}) })
  }

  private requireSession() {
    if (!this.session) throw new Error('not connected')
    return this.session
  }

  /** Send once per transaction id (a retry after an unclear failure never duplicates). */
  private async sendOnce(content: any, txnId: string, type: string = EventType.RoomMessage): Promise<string> {
    const session = this.requireSession()
    const client = session.client
    const room = this.room ? client.getRoom(this.room) : null
    // the SDK sends in the clear to a room it doesn't know yet: wait for it instead
    if (!room) throw new Error("the Matrix room hasn't synced yet")
    if (!(await client.getCrypto()?.isEncryptionEnabledInRoom(this.room))) throw new PermanentError('the Matrix room is not encrypted; not sending')
    const existing = room.getEventForTxnId(txnId)
    let eventId: string | undefined
    if (existing) {
      if (existing.status === EventStatus.NOT_SENT) eventId = (await client.resendEvent(existing, room)).event_id
      else if (!existing.status || existing.status === EventStatus.SENT) eventId = existing.getId()
      else throw new Error('message is still sending')
    } else {
      eventId = (await client.sendEvent(this.room, type as any, content, txnId)).event_id
    }
    await session.flush()
    if (!eventId) throw new Error('Matrix returned no event id')
    return eventId
  }

  private async sendText(text: string, txnId: string, replyTo?: string) {
    await this.checkDM()
    return this.sendOnce({ msgtype: MsgType.Text, ...formattedMessage(text), ...inReplyTo(replyTo) }, txnId)
  }

  private async editText(eventId: string, text: string, txnId: string) {
    await this.checkDM()
    const content = { msgtype: MsgType.Text, ...formattedMessage(text) }
    return this.sendOnce({ ...content, body: `* ${content.body}`, 'm.new_content': content, 'm.relates_to': { rel_type: RelationType.Replace, event_id: eventId } }, txnId)
  }

  private async react(eventId: string, key: string, txnId: string) {
    await this.checkDM()
    return this.sendOnce({ 'm.relates_to': { rel_type: RelationType.Annotation, event_id: eventId, key } }, txnId, EventType.Reaction)
  }

  private async sendFile(fileId: string, txnId: string, replyTo?: string) {
    const row = this.deps.db.prepare('SELECT name, mime, size, path FROM file WHERE id = ?').get(fileId) as { name: string; mime: string; size: number; path: string } | undefined
    if (!row) throw new PermanentError(`file ${fileId} not found`)
    const file = sharedPath(row.path) ?? ''
    const size = await stat(file).then(
      (st) => st.size,
      () => -1,
    )
    if (size < 0) throw new PermanentError(`file ${row.name} is missing on disk`)
    if (size > MAX_OUTBOUND_BYTES) {
      return this.sendText(`(I couldn’t attach ${row.name}: it’s larger than 50 MB.)`, `${txnId}-too-large`, replyTo)
    }
    await this.checkDM()
    const session = this.requireSession()
    const encrypted = encryptAttachment(await readFile(file))
    const upload = await session.client.uploadContent(encrypted.ciphertext, { type: 'application/octet-stream', includeFilename: false })
    const msgtype = row.mime.startsWith('image/') ? MsgType.Image : row.mime.startsWith('audio/') ? MsgType.Audio : row.mime.startsWith('video/') ? MsgType.Video : MsgType.File
    return this.sendOnce({ msgtype, body: row.name, filename: row.name, info: { mimetype: row.mime, size }, file: { ...encrypted.file, url: upload.content_uri }, ...inReplyTo(replyTo) }, txnId)
  }

  /**
   * The bot's Matrix profile follows the agent: display name, avatar (none when the agent has none,
   * so an earlier picture never lingers) and the room name. Best effort; a failure is retried on the
   * next change or reconnect.
   */
  async syncProfile(force = false) {
    const client = this.session?.client
    const agent = this.deps.s.agents.get(this.agentId)
    const name = agent?.name?.trim()
    if (!client || !agent || !name) return
    const avatar = agent.avatar ?? null
    if (!force && this.synced?.name === name && this.synced.avatar === avatar) return
    this.synced = { name, avatar }
    let profile: { displayname?: string; avatar_url?: string } = {}
    try {
      profile = await client.getProfileInfo(this.bot)
    } catch (e) {
      log.debug(`${this.id}: profile read failed`, e)
    }
    try {
      if (profile.displayname !== name) await client.setDisplayName(name)
    } catch (e) {
      log.warn(`${this.id}: display name sync failed: ${(e as Error).message}`)
    }
    try {
      const uri = await this.uploadAvatar(avatar)
      this.avatarUri = uri
      if ((profile.avatar_url ?? '') !== uri) await client.setAvatarUrl(uri)
    } catch (e) {
      log.warn(`${this.id}: avatar sync failed: ${(e as Error).message}`)
    }
    const room = this.room ? client.getRoom(this.room) : null
    if (room && room.currentState.getStateEvents(EventType.RoomName, '')?.getContent()?.name !== name)
      await client.setRoomName(this.room, name).catch((e) => log.debug(`${this.id}: room name sync failed`, e))
  }

  /** mxc:// URI of the agent's avatar, uploaded once per picture ('' = no avatar). */
  private async uploadAvatar(avatar: string | null): Promise<string> {
    if (!avatar) return ''
    const saved = kvGet<{ source: string; uri: string }>(this.avatarKey)
    if (saved?.source === avatar && saved.uri) return saved.uri
    const file = avatarFile(avatar.replace(/^\/avatars\//, '').replace(/[?#].*$/, ''))
    if (!file) {
      log.warn(`${this.id}: the agent's avatar file is missing (${avatar})`)
      return ''
    }
    // one it drew, from when they could be SVGs: Matrix apps don't show those
    if (file.mime === 'image/svg+xml') return ''
    const upload = await this.requireSession().client.uploadContent((await readFile(file.path)) as Buffer<ArrayBuffer>, { type: file.mime, name: path.basename(file.path) })
    kvSet(this.avatarKey, { source: avatar, uri: upload.content_uri })
    return upload.content_uri
  }

  private get avatarKey() {
    return `matrix.avatar.${this.id}`
  }

  status(): { state: MatrixAccount['state']; detail: string | null } {
    if (this.state === 'connecting') return { state: 'off', detail: 'Connecting…' }
    if (this.state === 'connected' && this.membership === 'invite') return { state: 'waiting', detail: `Accept the invite in ${/:beeper\.com$/i.test(this.owner) ? 'Beeper' : 'your Matrix app'}.` }
    if (this.state === 'connected' && this.membership === 'leave') return { state: 'left', detail: 'You left the chat.' }
    return { state: this.state, detail: this.detail }
  }
}
