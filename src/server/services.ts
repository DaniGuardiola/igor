// Service interfaces: the contract between server modules. main.ts wires the implementations.
// Each module exports a factory `createX(deps)` returning its interface (see main.ts).
import type { Hono } from 'hono'
import type {
  Agent,
  Approval,
  BackupPlace,
  BackupStatus,
  BrainId,
  BrainStatus,
  ComputerStatus,
  ConnectorDetail,
  ConnectorInfo,
  ConnectorTestResult,
  CustomTransport,
  FoundBackup,
  Message,
  MessagePart,
  MessageSource,
  NewConnector,
  PluginInfo,
  SearchHit,
  Takeover,
  Thread,
  ThreadEvent,
  ThreadKind,
  ToolEffect,
  ToolPolicy,
  ToolWords,
} from '@shared/types'
import type { Manifest } from '@shared/plugin'
import type { AgentAvatarOption, CreateAgentInput, MatrixSetup, MessagesPage, ReplyTo, UpdateAgentInput } from '@shared/api'
import type { MatrixAccount } from '@shared/types'
import type { Ring, Ringtone, RingWord } from '@shared/ring'
import type { VoiceStatus } from '@shared/voice'
import type { Reason, RingEnd } from './voice/ring'
import type { Brain } from './brains/types'
import type { ToolContext, ToolDef, ToolResult } from './tools/types'
import type { AguiEvent } from './brains/types'

// ── agents ──────────────────────────────────────────────────────────────────
export interface UpdateOptions {
  /**
   * who made the change: 'owner' (the web app: the agent is told at its next turn), 'agent' (its own
   * self-edit tools), 'system' (default: igor itself, e.g. a removed connector)
   */
  by?: 'owner' | 'agent' | 'system'
}

export interface AgentsService {
  list(): Agent[]
  get(id: string): Agent | null
  /** by current slug, or by a slug it had before a rename */
  getBySlug(slug: string): Agent | null
  /** creates db row, main thread, agents/<folder>/AGENTS.md + memory/ */
  create(input: CreateAgentInput): Promise<Agent>
  update(id: string, patch: UpdateAgentInput, opts?: UpdateOptions): Promise<Agent>
  /** the order they're listed in */
  order(ids: string[]): Agent[]
  remove(id: string): Promise<void>
  readInstructions(id: string): string
  /** the agent's pictures, newest first (≤ 12) */
  avatars(id: string): AgentAvatarOption[]
  /** the hellos still to come (the brain wasn't ready, or it failed): when one turns ready (main.ts listens for brains.changed) */
  sayHellos(): Promise<void>
  /** a new Matrix chat with the owner opened: it says hello there (once it has said something in igor) */
  helloOnMatrix(id: string): Promise<void>
  /** notes about the owner's changes since the agent's last main-thread turn, by kind (taken = cleared) */
  takeNotes(id: string): Record<string, string>
  /** a turn that took notes failed: put them back (a newer note of the same kind wins) */
  restoreNotes(id: string, notes: Record<string, string>): void
  /** goes up when the owner edits what the system prompt shows (name, description, instructions) */
  revision(id: string): number
  /** the memory index as the system prompt shows it */
  memoryIndex?(agent: Agent): string
  /** the owner edited what the prompt shows outside the settings (AGENTS.md or USER.md in Files): null = every agent */
  promptEdited?(id: string | null): void
  /** full system prompt for a run (base prompt + agent + USER.md + memory index + team + now) */
  buildSystemPrompt(agent: Agent, opts: { threadKind: ThreadKind; /** call: the end of the main chat */ chat?: string }): string
  /** absolute dir of the agent's files (agents/<folder>) */
  dir(agent: Agent): string
}

// ── threads (storage) ───────────────────────────────────────────────────────
export interface ThreadsService {
  get(id: string): Thread | null
  /** internal fields too */
  getSession(id: string): { brain: BrainId | null; sessionId: string | null }
  setSession(id: string, brain: BrainId, sessionId: string | null): void
  createTask(agentId: string, title: string, parentThreadId: string | null, from?: Thread['from']): Thread
  /** where what is said in a voice call goes; its parent is the main chat */
  createCall(agentId: string, mainThreadId: string): Thread
  /** nothing was said in it */
  dropCall(id: string): void
  /** the ones their chat doesn't tell of: igor was killed in the middle of them */
  callsWithoutEntry(): Thread[]
  /** what a message says now, also for who has the chat open */
  setParts(messageId: string, parts: MessagePart[]): Message
  /** helpers, and the newest run of each schedule and watch; `of`: the last runs of that one */
  listTasks(agentId: string, of?: string): Thread[]
  setStatus(id: string, status: Thread['status']): void
  /** the newest ones, those before or after a time, or a message (its id) with some from before and after it; oldest first */
  messages(threadId: string, opts?: { before?: string; after?: string; around?: string; limit?: number }): Pick<MessagesPage, 'messages' | 'hasMore' | 'hasNewer'>
  /** the turns that failed or were stopped, by run */
  outcomes(threadId: string, span: Span): MessagesPage['outcomes']
  addMessage(m: NewMessage): Message
  findMessage(id: string): Message | null
  findByExternalId(externalId: string): Message | null
  /** the one an assistant means with "#Qm2v8c" (or without the #, or the whole id): the owner's or its own, the newest */
  findByRef(threadId: string, ref: string): Message | null
  latestOfOwner(threadId: string): Message | null
  /** put a reaction on a message, or take it off (ReactionError: it has too many). The same message back: it was so already */
  react(message: Message, emoji: string, on: boolean, part?: number): Message
  /** what a task sent into other chats, oldest first */
  sent(threadId: string): Message[]
  /** append to the thread's event log + publish on the bus */
  appendEvent(threadId: string, runId: string | null, ev: AguiEvent): ThreadEvent
  eventsAfter(threadId: string, seq: number): ThreadEvent[]
  /** the oldest one that is still there (they go after two days); null: none */
  firstSeq(threadId: string): number | null
  lastSeq(threadId: string): number
  /** until when the owner has seen a main thread */
  readAt(id: string): string | null
  /** the owner has seen a main thread up to then (never goes back) */
  markRead(id: string, at: string): void
  /** what an agent's own past messages say about something, what only it read included */
  recall(agentId: string, query: string, limit?: number): { threadId: string; messageId: string; snippet: string; createdAt: string; /** only the assistant has read it */ isNote: boolean }[]
  /** what the owner can see of every agent's main thread, newest first, a page at a time. `after`: the last message of the page before */
  search(query: string, after?: string): SearchHit[]
}

export interface NewMessage extends Pick<Message, 'threadId' | 'role' | 'parts' | 'source' | 'runId'>, Partial<Pick<Message, 'id' | 'context' | 'fromAgent'>> {
  externalId?: string | null
  /** it's for a turn that is still to come */
  waits?: boolean
}

/** A part of a chat: from one time to another, and what belongs to these runs */
export interface Span {
  from: string
  to: string
  runIds: string[]
}

// ── conversation (the actor that runs brains) ───────────────────────────────
export interface IncomingMessage {
  /** its id, when the app that sends it made one (dedupe) */
  id?: string
  text: string
  /** what only the model reads, before the text: where it came from */
  context?: string
  /** the assistant that wrote it */
  fromAgent?: string
  /** ids of uploaded files (file table) */
  fileIds?: string[]
  /** a message of the same thread; one that isn't is left out */
  replyTo?: ReplyTo
  source: MessageSource
  /** e.g. matrix event id (dedupe) */
  externalId?: string
  /** the owner said it in a call: the answer is read aloud */
  spoken?: boolean
  /** the run it was handed over in (source `call`) */
  runId?: string
}

/** Something that should reach the owner outside the web app (Matrix; the Mac app's notices take the pushes). */
export interface Outbound {
  agentId: string
  threadId: string
  message: Message
  /** reply = in a turn of the owner's (web or Matrix); push = from background work */
  kind: 'reply' | 'push'
}

/** said to the owner as it is */
export class ReactionError extends Error {}

export interface ConversationService {
  /** Deliver a message from the owner (or a system source) into a thread: starts a run or steers the live one. */
  post(threadId: string, msg: IncomingMessage): Promise<Message>
  /**
   * The owner's reaction to something an assistant said, or it's taken back. The assistant hears of it with its next turn;
   * an answer (👍, ❌ …) to what was said last starts that turn. ReactionError: it can't be. `part`: see ReactionPart.
   */
  react(messageId: string, emoji: string, on: boolean, source: 'web' | 'matrix', part?: number): Message
  /** Start a background task thread for an agent and run `task` in it. Returns the thread id. */
  startTask(agentId: string, opts: { title: string; task: string; context?: string; from: NonNullable<Thread['from']>; parentThreadId?: string | null }): Promise<string>
  /** What failed, once more: a task from its first message, a chat from what the owner wrote last. Throws when it runs, or there's nothing to do again. */
  retry(threadId: string): void
  /** It has work that hasn't started: `for` the provider ("Claude"), or null: only its turn. */
  waiting(threadId: string): { for: string | null } | null
  /** The turn that goes in a main chat may come to nothing the owner sees (Thread.quiet). */
  isQuiet(threadId: string): boolean
  /**
   * Start a run from a note only the assistant sees (not stored as a message, not shown): how a new
   * assistant gets to speak first. The run counts as the owner's (web): nothing is pushed elsewhere.
   */
  kickoff(threadId: string, text: string): void
  /** Store a finished assistant/system message without a run (send_to_user, notices) and push it out. */
  deliver(threadId: string, m: { role: 'assistant' | 'system'; parts: MessagePart[]; source: MessageSource; runId?: string | null; push?: boolean }): Message
  interrupt(threadId: string): Promise<void>
  /**
   * The owner talks over the reply, and what they say comes next (post): one that only talks ends here, so theirs is answered at
   * once. One that has begun to work goes on, and hears it on the way: talking over it never undoes anything. Whether it ended one.
   */
  cutIn(threadId: string): boolean
  /**
   * A call is on: its brain and the one of its main chat are started now and stay, so nothing waits for that. As long as it is, what
   * the main chat's work for it says is said there. Returns what ends it.
   */
  hold(callThreadId: string): () => void
  /** Something asked for in a call, for its main chat to do. `runId`: the call's turn. Whether that has said what it had to say */
  handOver(callThreadId: string, runId: string, what: { title: string; brief: string }): Promise<boolean>
  /** in a call: it has told them something in this turn, since it last looked something up */
  hasSaid(callThreadId: string, runId: string): boolean
  /** No more work on what was handed over. Whether there was any */
  dropHandedOver(callThreadId: string): Promise<boolean>
  /** A call is over: its assistant writes the list of what happened in it (threads/call-record.ts). `heard`: how much they heard of its last answer, in a line */
  sumUp(callThreadId: string, heard: string | null): void
  /** … and is at it */
  sumsUp(callThreadId: string): boolean
  /** the turn of its main chat that is at something from a call, this one or the one before */
  workFor(callThreadId: string): string | null
  /** Said in the call that this main chat is on, as soon as nobody speaks. False: there is none any more */
  sayInCall(mainThreadId: string, text: string): boolean
  isRunning(threadId: string): boolean
  /** is any assistant working, in any thread? */
  anyRunning(): boolean
  onOutbound(fn: (o: Outbound) => void): () => void
  /** close all brain sessions (shutdown) */
  shutdown(): Promise<void>
}

// ── brains ──────────────────────────────────────────────────────────────────
export interface BrainsService {
  get(id: BrainId): Brain
  status(): Promise<BrainStatus[]>
  /** updates of Claude Code and Codex in the computer (not there in builds without a computer) */
  harness?: import('./brains/harness').Harness
  /** stop the brains' background work (sign-ins, checks); shutdown */
  stop(): Promise<void>
}

// ── tools ───────────────────────────────────────────────────────────────────
export interface ToolsService {
  /** register a provider of tools; called per agent when a session opens */
  addProvider(origin: string, provider: (agent: Agent) => ToolDef[] | Promise<ToolDef[]>): void
  /** all tools for an agent (igor + computer + its enabled connectors) */
  forAgent(agent: Agent): Promise<ToolDef[]>
  /** run a tool with approval gating + activity + error handling */
  execute(tool: ToolDef, args: unknown, ctx: ToolContext): Promise<ToolResult>
}

/** expired: nobody answered in time, or the run was stopped */
export type ApprovalAnswer = 'approved' | 'denied' | 'expired'

export interface ApprovalsService {
  /** blocks until answered. Emits igor.approval events + outbound to Matrix. */
  request(ctx: ToolContext, a: { toolName: string; title: string; detail: string; effect: ToolEffect }): Promise<ApprovalAnswer>
  get(id: string): Approval | null
  /** `always`: the yes is for good (who asks sees to that) */
  resolve(id: string, approved: boolean, via: 'web' | 'matrix', always?: boolean): Approval | null
  pending(agentId?: string): Approval[]
  /** the ones that don't wait any more, as a chat shows them: a main chat has all of its assistant's */
  over(thread: Thread, span: Span): Approval[]
  /** latest pending approval for an agent (Matrix yes/no answers) */
  latestPending(agentId: string): Approval | null
  onRequested(fn: (a: Approval) => void): () => void
}

// ── connectors ──────────────────────────────────────────────────────────────
export interface ConnectorEvent {
  /** connector id: 'mail' | 'beeper' | … */
  source: string
  /** e.g. 'email-received', 'message-received' */
  kind: string
  /** short human summary ("Email from Ana: Friday dinner") */
  summary: string
  data: Record<string, unknown>
}

/**
 * Connectors. Everything that creates or changes a connector is for the owner's API only (a custom
 * command connector runs code on the Mac): never expose these through agent tools.
 * Input problems the owner can fix throw ConnectorInputError (connectors/common.ts).
 */
export interface ConnectorsService {
  /** what the owner has: connected, being connected, or their own (by creation time, last) */
  list(): Promise<ConnectorInfo[]>
  /** what there is besides: built-ins in their order, official ones by name, other people's by name */
  plugins(): Promise<PluginInfo[]>
  /** its logo, SVG text */
  icon(id: string): string | null
  get(id: string): Promise<ConnectorInfo | null>
  /** tools with their policies, the transport of a custom one (values masked) */
  detail(id: string): Promise<ConnectorDetail | null>
  setEnabled(id: string, enabled: boolean): Promise<ConnectorInfo>
  check(id: string): Promise<ConnectorInfo>
  /**
   * Start connecting (or go on with it); answers at once, each step comes as connectors.changed (`link.step`).
   * `home`: the address the owner has igor open at (ConnectFlow.home).
   */
  connect(id: string, home: string): Promise<ConnectorDetail>
  /** the owner's answer to an `ask` step; `n` is the step it's for */
  answerConnect(id: string, n: number, values: Record<string, string>): Promise<ConnectorDetail>
  /** do the step's action on this machine (open an app, ask again) */
  actConnect(id: string, n: number): Promise<ConnectorDetail>
  /** stop connecting, or put away why it failed */
  cancelConnect(id: string): Promise<ConnectorDetail>
  /** open its app on this machine */
  openApp(id: string): Promise<void>
  /** sign igor out of it and forget the account; not for the owner's own */
  disconnect(id: string): Promise<ConnectorDetail>
  /** take the version that waits for the owner's yes (ConnectorInfo.update) */
  takeUpdate(id: string, lines: string[]): Promise<ConnectorDetail>
  /** custom connectors only. Transport env/header values: null = keep the saved one; keys left out are removed. */
  update(id: string, patch: { name?: string; description?: string; transport?: CustomTransport }): Promise<ConnectorDetail>
  setToolPolicy(id: string, tools: string[], policy: ToolPolicy): Promise<ConnectorDetail>
  /** add an MCP server; saved even when it can't connect yet (then its state says why) */
  create(input: NewConnector): Promise<ConnectorDetail>
  /** start a throwaway connection, list its tools, stop it (≤ 30 s). `id`: test edits of a saved one. */
  test(input: { name?: string; transport: CustomTransport } | { id: string; transport: CustomTransport }): Promise<ConnectorTestResult>
  /** custom connectors only; also removes it from every agent */
  remove(id: string): Promise<void>
  /**
   * Goes up whenever the owner changes a connector (on/off, settings, tool rules, how it runs, removal).
   * Part of a chat session's key, so open chats pick up the change at their next turn.
   */
  revision(id: string): number
  /** tool defs for the given connector ids (starts MCP servers lazily) */
  tools(ids: string[]): Promise<ToolDef[]>
  /** how a call reads in the chat, by the tool's full name ("mail_search"); null: not a connector's tool */
  words(toolName: string): ToolWords | null
  /** what can be watched for, of these connectors */
  watchable(ids: string[]): { id: string; watch: NonNullable<Manifest['watch']> }[]
  /** the first watch on it was set: from now on it looks for news, and what was there before isn't news */
  watching(id: string): void
  /** a deleted watch is back: its connector goes on from where it was */
  watchingAgain(): void
  /** What came there until then was seen. false: not yet (the Mac slept, igor was off, one look failed). Or why it can't be, and since when (null: it isn't connected). */
  lookedUntil(id: string, at: string): boolean | { since: string | null; why: string }
  /** ids of connectors that are ready (default set for a new agent) */
  readyIds(): Promise<string[]>
  /** subscribe to connector event sources (new mail, new chat message) */
  onEvent(fn: (e: ConnectorEvent) => void): () => void
  start(): Promise<void>
  stop(): Promise<void>
}

// ── computer ────────────────────────────────────────────────────────────────
export interface ComputerService {
  status(): Promise<ComputerStatus>
  /** `retryImage`: the owner asked, so a failed image is retried now instead of on its back-off */
  ensureRunning(opts?: { retryImage?: boolean }): Promise<void>
  /**
   * Before a brain starts anything in the computer through igor-run: the container runs (started if
   * needed, after `onStarting`; Chrome isn't waited for), and igor's startup sweep of leftover
   * sessions is done. Fast when it was just seen running. Rejects with a message fit for the owner
   * when the computer can't run.
   */
  ensureUp(opts?: { signal?: AbortSignal; onStarting?: () => void }): Promise<void>
  /** a start is in progress and nothing can run in the computer yet (a first setup takes minutes) */
  settingUp?(): boolean
  /** why igor shouldn't be restarted right now (an assistant or the owner is using the computer, it's being set up), or null */
  busy(): string | null
  /** a harness found the computer gone: the next ensureUp checks it again (and starts it if needed) */
  markSuspect(): void
  tools(agent: Agent): ToolDef[]
  takeover(token: string): Takeover | null
  finishTakeover(token: string, outcome: 'done' | 'cant', note?: string): Promise<Takeover | null>
  /**
   * Something that keeps the container from being recreated for an update right now (e.g. a live
   * harness session in it): return why, or null. A running turn and an open takeover always count.
   * With `restart` it is about restarting igor (see `busy`): a session between two turns doesn't count, it resumes.
   */
  addBusyCheck(check: (restart: boolean) => string | null): () => void
  /** switch to the previous computer image (applied when idle) */
  rollback(): Promise<ComputerStatus>
  /** restart the Linux VM with the size and shared folders igor wants (refused while busy) */
  applyVmConfig(): Promise<ComputerStatus>
  /** the Computer page's Terminal, Files and Health (the advanced layer) */
  panels: ComputerPanels
  /** Hono handler for /computer/* (HTTP); WebSocket upgrades are handled by `handleUpgrade` */
  proxyRoutes(): Hono
  handleUpgrade(req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): boolean
  start(): Promise<void>
  /** stop watching the computer; `vm`: shut it down too (igor is stopped, not restarted), which takes up to a minute */
  stop(opts?: { vm?: boolean }): Promise<void>
}

export interface ComputerPanels {
  health(): Promise<import('@shared/types').ComputerHealth>
  /** apply the ready update now (throws a readable error when busy or there is none) */
  updateNow(): Promise<ComputerStatus>
  stopSession(session: string): Promise<void>
  stopProcess(pid: number): Promise<void>
  clearCaches(): Promise<{ freedBytes: number }>
  files: import('./computer/files').FilesService
  history: import('./computer/history').History
  /** a terminal WebSocket (the HTTP server already checked the owner's auth and the origin) */
  terminalUpgrade(req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void
}

// ── scheduler (schedules, watches, todos) ───────────────────────────────────
export interface SchedulerService {
  tools(agent: Agent): ToolDef[]
  start(): void
  stop(): void
}

// ── channels ────────────────────────────────────────────────────────────────
export interface MatrixService {
  start(): Promise<void>
  stop(): Promise<void>
  status(agentId: string): { botUserId: string; roomId: string | null; state: MatrixAccount['state']; detail: string | null } | null
  /** a message that isn't an outbound one by itself, through the agent's account (nothing, when it has none) */
  send(o: Outbound): void
  /** the Matrix accounts the owner added (one assistant per account) */
  accounts(): MatrixAccount[]
  /** adding one, step by step; throws MatrixAccountError */
  setup: {
    current(): MatrixSetup
    /** `origin`: where igor is open, for its way back. `again`: sign in again to the account with this id. `name`: the assistant's */
    start(origin: string, o?: { again?: string; name?: string }): MatrixSetup
    answer(n: number, values: Record<string, string>): MatrixSetup
    act(n: number): Promise<MatrixSetup>
    cancel(): MatrixSetup
    /** a browser came back from the server's sign-in page; false: nobody waits for it */
    back(key: string, loginToken: string): boolean
  }
  /** invite the owner again to a chat they left */
  invite(id: string): Promise<MatrixAccount>
  /** detach, sign out and delete the account's data */
  removeAccount(id: string): Promise<void>
  attach(channelId: string, agentId: string): Promise<void>
  /** detach whatever Matrix account the agent uses */
  detach(agentId: string): Promise<void>
}

export interface TranscriptionService {
  available(): boolean
  /** try the key and keep it; empty: voice notes are off. Throws in plain words, and then nothing changed. */
  setKey(key: string): Promise<void>
  transcribe(file: string, mime: string): Promise<string>
}

/** Calls: talking with an assistant (voice/voice.ts) */
export interface VoiceService {
  status(): VoiceStatus
  /** get what it needs, or go on getting it; how that goes is in the status */
  turnOn(): VoiceStatus
  /** … and away with all of it, also what is still coming */
  turnOff(): Promise<VoiceStatus>
  setMultilingual(enabled: boolean): VoiceStatus
  setVoice(id: string): VoiceStatus
  /** what it sounds like when an assistant calls that has no ringtone of its own */
  setRingtone(id: Ringtone): VoiceStatus
  /** what a voice sounds like (WAV); null: there is none, or calls are off */
  sample(id: string): Promise<Buffer | null>
  /** a WebSocket of a call (the HTTP server already checked who it is); `phone`: which one, when it's a phone's */
  upgrade(req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, phone: string | null): void
  /** An assistant calls its owner, from its main chat. Throws in words for the assistant when that can't be now. */
  ring(threadId: string, reason: Reason, signal?: AbortSignal): Promise<RingEnd>
  /** who calls right now, until somebody picks up */
  ringing(): Ring | null
  /** a device says this of it; how long it still rings (ms), or null: it's over */
  ringSaid(id: string, word: RingWord): number | null
  /** a call is on, or it rings: igor shouldn't be restarted */
  busy(): boolean
  /** The language of the call this main chat is on, in multilingual calls, once it's known */
  spokenIn(threadId: string): 'English' | 'Spanish' | null
  /** This would be said in that call, and isn't in its language. `message`: it's sent to the chat, and only some of those are read out; how it begins counts */
  isForeign(threadId: string, text: string, message?: Pick<Message, 'source' | 'taskId' | 'runId'>): boolean
  /** the main chat of the call that is on, and since when (ISO) */
  on(): { threadId: string; since: string } | null
  start(): void
  stop(): Promise<void>
}

export interface BackupsService {
  status(): BackupStatus
  /** folders that outlive this machine: synced ones, other disks */
  places(): Promise<BackupPlace[]>
  /** make them there from now on, and one at once; `key`: the recovery key, when there wasn't one yet. Throws a BackupError. */
  setUp(folder: string): Promise<{ status: BackupStatus; key: string | null }>
  turnOff(): BackupStatus
  /** the recovery key, while igor has it */
  key(): string | null
  /** make one now; how it goes is in the status */
  run(): void
  /** the backups there are, in the usual places or in this folder (or just this file) */
  found(where?: string): Promise<FoundBackup[]>
  /** go back to one: it's opened first (a BackupError, and nothing has changed), then igor starts again with it */
  restore(file: string, key?: string): Promise<{ restarts: boolean }>
  /** make today's if it isn't there yet, and speak up when none has worked for days */
  check(): Promise<void>
  /** `check` now and then */
  start(): void
}

export interface Services {
  agents: AgentsService
  threads: ThreadsService
  conversation: ConversationService
  brains: BrainsService
  tools: ToolsService
  approvals: ApprovalsService
  connectors: ConnectorsService
  computer: ComputerService
  scheduler: SchedulerService
  matrix: MatrixService
  transcription: TranscriptionService
  voice: VoiceService
  backups: BackupsService
  /**
   * stop igor: everything is put down properly, then the process ends. `computer`: turn its VM off, too. `restart`: the
   * system starts it again (in a terminal, nobody does)
   */
  stop(o: { computer: boolean; restart?: boolean }): void
}
