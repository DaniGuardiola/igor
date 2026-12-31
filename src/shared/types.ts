// Types shared by the server and the web app. Keep this file dependency-free.

export type BrainId = 'claude' | 'chatgpt'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh'
export type ApprovalMode = 'smart' | 'always' | 'never'

export interface Agent {
  id: string
  slug: string
  name: string
  /** URL path of the avatar image, or null for a generated monogram */
  avatar: string | null
  /** One line: what this agent is for */
  description: string
  brain: BrainId
  model: string
  effort: Effort
  approvals: ApprovalMode
  /** ids of enabled connectors */
  connectors: string[]
  /** id of this agent's main thread */
  mainThreadId: string
  createdAt: string
  /** its folder under agents/ and in the computer's workspace: fixed when it's made, so not always like its name */
  folder?: string
  /** what it sounds like when they call (ring.ts); null: like everybody's (VoiceStatus.ringtone) */
  ringtone: string | null
  /** slugs this assistant had before renames (the slug follows the name); /a/<old> redirects to /a/<slug> */
  previousSlugs: string[]
}

/** call: what was said in a voice call with the assistant; its parent is the main chat, which does the work */
export type ThreadKind = 'main' | 'task' | 'call'
export type ThreadStatus = 'idle' | 'running' | 'error'

export interface Thread {
  id: string
  agentId: string
  kind: ThreadKind
  title: string
  parentThreadId: string | null
  status: ThreadStatus
  /** main: messages the owner hasn't seen (100: or more) */
  unread: number
  /** main: how many of its background tasks are going */
  working: number
  /** main: the turn that goes is none of the owner's, or they only reacted: it may come to nothing they see */
  quiet: boolean
  /** main: the last thing said, one line */
  last: { text: string; at: string; role: 'user' | 'assistant' } | null
  /** task: what started it; `id`: the schedule's or watch's */
  from: { kind: TaskOrigin; id: string | null } | null
  /** task: what its last run came to */
  lastRun: TaskRun | null
  createdAt: string
  updatedAt: string
}

export type TaskOrigin = 'schedule' | 'watch' | 'helper'

export interface TaskRun {
  status: 'waiting' | 'running' | 'done' | 'stopped' | 'error'
  /** waiting: for whom ("Claude"); null: its turn */
  waitingFor: string | null
  error: string | null
  sentToUser: boolean
  /** a plugin changed something, or sent it */
  acted: boolean
  startedAt: string | null
  endedAt: string | null
}

export type MessageRole = 'user' | 'assistant' | 'system'
/** call: handed over from a voice call */
export type MessageSource = 'web' | 'matrix' | 'schedule' | 'watch' | 'agent' | 'system' | 'takeover' | 'call'

export type MessagePart =
  /**
   * private: a note of the assistant's: what it wrote in its main chat, where only its tools reach them.
   * problem: something went wrong, said by igor. retry: the thread (this one, or a task's) that can be tried again (POST …/retry)
   * spoken: the owner said it in a call
   * heard: read aloud in one, and they talked over it or hung up: up to this character they heard it
   */
  | { type: 'text'; text: string; private?: true; problem?: true; retry?: string; spoken?: true; heard?: number }
  | { type: 'thinking'; text: string }
  | { type: 'file'; fileId: string; name: string; mime: string; size: number }
  | ReplyPart
  | ReactionPart
  | {
      type: 'tool'
      toolCallId: string
      name: string
      /** what a connector's tool does, from when it was called (without: tool-labels.ts finds some for the name) */
      words?: ToolWords
      /** JSON-encoded arguments */
      args: string
      /** short human summary of the result, or the error */
      result?: string
      status: 'running' | 'done' | 'error' | 'denied'
    }
  /** a card in a reply: one button that navigates inside the app */
  | ActionPart
  /** a voice call that is over, after a text that says so for apps that don't know this part */
  | CallPart
  /** this message came here, mid-turn: from the owner or another assistant (maybe only the next turn took it), or sent by this one */
  | { type: 'interjection'; messageId: string }

/** What a call leaves in the chat. */
export interface CallPart {
  type: 'call'
  /** what was said in it */
  threadId: string
  ms: number
  /** what happened in it, a line each: for the owner, and all that the main chat and later calls are told of it */
  did: string[]
  /** the assistant has written that list. Until then: the titles of what was handed over */
  noted?: true
}

/** On a message of the owner's: the assistant's; on an assistant's: the owner's. */
export interface ReactionPart {
  type: 'reaction'
  emoji: string
  /** on which of its texts, by their place in `parts`: a turn can say several things */
  part?: number
}

/** The message this one answers; always the first part. */
export interface ReplyPart {
  type: 'reply'
  messageId: string
  /** which of its texts, as with a reaction; without: all of it */
  part?: number
  /** the owner wrote the one it answers */
  mine: boolean
  /** how that one begins, on one line */
  text: string
}

/** How a call of a connector's tool reads in the chat. */
export interface ToolWords {
  /** "Searching mail" */
  doing: string
  /** "Searched mail" */
  done: string
  /** connector id: its logo */
  from: string
}

/** What an action card's button opens. Cards only navigate (or open a dialog); they never change anything. */
export const ACTION_KINDS = ['open_connector', 'add_connector', 'connect_matrix', 'sign_in_brain', 'open_settings', 'open_assistant_settings', 'open_computer', 'take_over'] as const
export type ActionKind = (typeof ACTION_KINDS)[number]
/** the ones an assistant can post (show_action); a takeover has its own tool */
export const TOOL_ACTION_KINDS = ACTION_KINDS.filter((k) => k !== 'take_over')

export interface ActionPart {
  type: 'action'
  action: ActionKind
  /** open_connector: a connector id; sign_in_brain: a BrainId; open_settings: one of its pages (igor's own cards); take_over: the takeover's token; otherwise absent. Validated by the server. */
  target?: string
  /** the card's title, ≤ 60 chars ("Connect your calendar") */
  title: string
  /** one short line under the title, ≤ 160 chars */
  note?: string
}

/**
 * In-app path an action card opens (relative; Matrix prefixes settings.publicUrl). `agentSlug` is the
 * agent that posted the card.
 */
export function actionPath(part: Pick<ActionPart, 'action' | 'target'>, agentSlug: string): string {
  switch (part.action) {
    case 'open_connector':
      return part.target ? `/plugins/${encodeURIComponent(part.target)}` : '/plugins'
    case 'add_connector':
      return part.target ? `/plugins?q=${encodeURIComponent(part.target)}` : '/plugins'
    case 'connect_matrix':
      return '/settings/matrix'
    case 'sign_in_brain':
      return '/settings/brains'
    case 'open_settings':
      return part.target ? `/settings/${part.target}` : '/settings'
    case 'open_assistant_settings':
      return `/a/${encodeURIComponent(agentSlug)}/settings`
    case 'open_computer':
      return '/computer'
    case 'take_over':
      return `/takeover/${encodeURIComponent(part.target ?? '')}`
  }
}

export interface Message {
  id: string
  threadId: string
  role: MessageRole
  parts: MessagePart[]
  source: MessageSource
  runId: string | null
  /** the background task that sent it */
  taskId: string | null
  /** ask_agent: the assistant that wrote it */
  fromAgent: string | null
  /** what only the model reads: where it came from */
  context: string | null
  createdAt: string
}

export type ToolEffect = 'read' | 'write' | 'external' | 'money' | 'destructive'

export interface Approval {
  id: string
  agentId: string
  threadId: string
  runId: string | null
  toolName: string
  /** one line, human: "Send an email to Ana about Friday" */
  title: string
  /** details shown when expanded (the full args, rendered readably) */
  detail: string
  effect: ToolEffect
  /** "never ask again" can be the answer */
  canAlways: boolean
  /** how a plugin's tool is said ("Sending an email"); null: one of igor's own */
  words: ToolWords | null
  status: 'pending' | 'approved' | 'denied' | 'expired'
  /** the answer was "never ask again" */
  always: boolean
  createdAt: string
  resolvedAt: string | null
  resolvedVia: 'web' | 'matrix' | 'timeout' | null
}

export interface Takeover {
  id: string
  agentId: string
  threadId: string
  reason: string
  status: 'requested' | 'active' | 'done' | 'cancelled'
  /** relative URL to open the full-screen takeover view */
  url: string
  createdAt: string
}

export type ConnectorState = 'ready' | 'needs_setup' | 'error' | 'disabled' | 'starting'

export interface ConnectorInfo {
  id: string
  name: string
  description: string
  /** address of its logo (an SVG): "/api/connectors/<id>/icon?<first 8 of its hash>"; null: it has none */
  icon: string | null
  state: ConnectorState
  /** human explanation when not ready, e.g. "Proton Mail Bridge isn't running" */
  stateDetail: string | null
  toolCount: number
  /** added by the owner (an MCP server they pointed igor at); can be edited and removed */
  custom: boolean
  /** who made it (a GitHub name), when it isn't official */
  by: string | null
  /** its code on GitHub */
  source: string | null
  version: string | null
  /** it uses the service in a way its maker doesn't offer */
  unofficial: boolean
  /** a first thing to ask */
  try: string | null
  /** what a new version can do more, a line each, waiting for a yes (POST …/update) */
  update: string[] | null
  /** how it's connected, or gets connected. Absent on the owner's own that don't sign in. */
  link?: ConnectorLink
}

/** A plugin that can be had and isn't connected. Connected it's a ConnectorInfo, with the same id. */
export interface PluginInfo {
  id: string
  name: string
  description: string
  /** address of its logo, like ConnectorInfo.icon */
  icon: string
  /** one of CATEGORIES (plugin.ts) */
  category: string
  by: string | null
  unofficial: boolean
}

/** A connector and the owner's account: through what, as whom, and what connecting it waits for. */
export interface ConnectorLink {
  /** through what igor reaches it, as it goes in a sentence after "through": "Proton Mail Bridge", "the Beeper app", "Proton’s Drive CLI" */
  via: string
  /** as whom (an email or a username); null when it isn't connected, or the app doesn't say */
  account: string | null
  /** one more thing about the account worth a line: "WhatsApp, Signal and Telegram", "3 calendars" */
  extra: string | null
  /** connected, but not working: what puts it right (its button; disconnect: igor stopped it for good). null: nothing to do but try again */
  fix: { kind: 'connect' | 'open' | 'disconnect'; label: string } | null
  /** what connecting it once more is for, as a button; null: for nothing */
  again: string | null
  /** where connecting it stands right now, or why the last try failed */
  step: FlowStep | null
}

/**
 * One screen of connecting something (an app, Matrix). All of them are shown the same way; the server goes from one to the next by itself.
 * working: igor is busy. you: the owner does something elsewhere and igor notices. ask: it needs an answer. failed: try again.
 */
export interface FlowStep {
  /** a new number is a new step (an answer has to name the one it's for) */
  n: number
  kind: 'working' | 'you' | 'ask' | 'failed'
  title: string
  detail: string | null
  /** 0 to 1, when it's known how far along (working) */
  progress: number | null
  /** the thing to press; `url` opens here, null: igor does it on its machine (POST …/connect/act) */
  action: { label: string; url: string | null } | null
  /** what to type on the page that `action` opens (you) */
  code: string | null
  fields: FlowField[]
  /** other ways to answer, a button each, or what to pick from (a country has many banks) (ask): its `id` goes back as the value `choice`, and the fields don't matter then */
  choices: { id: string; label: string }[]
  /** what was wrong with the last answer (ask) */
  error: string | null
}

export interface FlowField {
  key: string
  label: string
  /**
   * secret: hidden while typing, used once or kept private, never sent back; code: short, from an app or a message;
   * file: a text file, answered with its text under `key` and its name under `<key>Name`
   */
  kind: 'text' | 'secret' | 'code' | 'file'
  /** what's there to begin with; none, and asked again: what was typed */
  value?: string
  placeholder?: string
  help?: string
}

/**
 * Per-tool override, set on the connector page:
 * default: ask or not based on what the tool does and the assistant's approval mode;
 * ask: always ask first; allow: never ask; off: assistants don't get this tool.
 */
export type ToolPolicy = 'default' | 'ask' | 'allow' | 'off'

export interface ConnectorTool {
  /** the tool's own name on the connector (without the connector prefix) */
  name: string
  /** human label, e.g. "Send email" */
  label: string
  description: string
  effect: ToolEffect
  policy: ToolPolicy
}

/**
 * How a custom connector runs. On the way out (GET), env/header VALUES are null (secret) — only the
 * keys are shown. On the way in (create/update), a null value means "keep the saved one".
 */
export type CustomTransport =
  | { kind: 'command'; command: string; args: string[]; env: Record<string, string | null> }
  /** a package on npm, run with npx on the Mac: "@scope/name" or "@scope/name@1.2.3" */
  | { kind: 'npm'; package: string; args: string[]; env: Record<string, string | null> }
  | { kind: 'url'; url: string; headers: Record<string, string | null> }

export interface ConnectorDetail extends ConnectorInfo {
  tools: ConnectorTool[]
  /** false until igor has seen the tool list once (MCP connectors learn it on first start) */
  toolsKnown: boolean
  /** all that its code can talk to, when it has any */
  hosts: string[]
  /** custom connectors only */
  transport: CustomTransport | null
}

export interface NewConnector {
  name: string
  description?: string
  transport: CustomTransport
}

export interface ConnectorTestResult {
  ok: boolean
  tools: { name: string; description: string }[]
  /** human message when it couldn't connect */
  error: string | null
  /** it's there, and wants the owner to sign in on its page (POST …/connect, once it's added) */
  signIn: boolean
}

export interface BrainStatus {
  id: BrainId
  name: string
  /** waiting: igor's computer isn't up (being set up, starting, stopped). With an `account` it's signed in all the same; without, that isn't known yet. */
  state: 'ready' | 'signed_out' | 'waiting' | 'unavailable' | 'rate_limited'
  detail: string | null
  /** whose account it uses; null when it's signed out or that isn't known */
  account: BrainAccount | null
  models: { id: string; name: string }[]
  defaultModel: string
  /** the program it runs in the computer and its updates (not there for a provider without one) */
  software?: AgentSoftware
}

/** Claude Code or Codex in the computer: the version that runs, and a newer one that can be had */
export interface AgentSoftware {
  name: 'Claude Code' | 'Codex'
  /** what new sessions run; null until the computer said */
  version: string | null
  /** a newer version that works with igor, to update to; null: none */
  update: string | null
  /** checking: looking for updates because somebody asked. failed: the last update didn't work (`error` says why) */
  phase: 'idle' | 'checking' | 'installing' | 'failed'
  /** the step of an update in progress */
  progress: string | null
  error: string | null
  /** the version before, to go back to; null: none */
  previous: string | null
  /** ISO time of the last look for updates */
  checkedAt: string | null
}

/** when igor updates Claude Code and Codex by itself (in a quiet moment); manual: only when asked */
export type AgentUpdates = 'daily' | 'weekly' | 'manual'

export interface BrainAccount {
  /** subscription: their own plan, signed in on the provider's page. key: an API key, paid by use */
  kind: 'subscription' | 'key'
  /** the email, or "API key ···1234" */
  label: string
  /** "Max", "Pro"; null when the provider doesn't say */
  plan: string | null
  /** ISO time the sign-in ends by itself, when that's known */
  endsAt: string | null
}

export interface Schedule {
  id: string
  agentId: string
  /** a few words: "Morning briefing" */
  title: string
  /** what the agent should do when it fires, self-contained */
  task: string
  /** ISO time for one-off, or cron expression for recurring */
  when: string
  recurring: boolean
  /** recurring, in words: "Weekdays at 8:00"; '' for one-off */
  rhythm: string
  paused: boolean
  nextRunAt: string | null
  lastRunAt: string | null
  enabled: boolean
  createdAt: string
}

export interface Watch {
  id: string
  agentId: string
  /** e.g. "mail" | "beeper" */
  source: string
  /** human description of what to wait for */
  description: string
  /** matcher, source-specific JSON */
  match: Record<string, unknown>
  /** what to do when it matches */
  task: string
  /** what to do if nothing matches by expiresAt */
  onTimeout: string | null
  expiresAt: string | null
  /** it goes on after it fired */
  repeat: boolean
  lastFiredAt: string | null
  status: 'active' | 'fired' | 'expired' | 'cancelled'
  createdAt: string
}

export interface Todo {
  id: string
  agentId: string
  text: string
  /** "2026-12-13", or with a time: "2026-12-13T18:00", in the owner's zone (due.ts reads it) */
  due: string | null
  done: boolean
  createdAt: string
  doneAt: string | null
}

export interface ComputerStatus {
  state: 'running' | 'starting' | 'stopped' | 'unavailable'
  detail: string | null
  /** the last start or setup failed, and `detail` says why */
  failed: boolean
  /**
   * URL of the live view (iframe src), for where this request came from: igor's own local address on
   * this Mac, settings computer.viewOrigin through the tunnel. null: it can't be shown there.
   */
  viewUrl: string | null
  /** why there's no viewUrl: no address for it out there, or its port is taken here */
  noView: 'address' | 'port' | null
  takeover: Takeover | null
  /** what a start or update in progress is doing (the first one takes minutes) */
  setup?: ComputerSetup | null
  /** the computer's image: in use, wanted, being fetched/tested, rollback */
  image?: ComputerImageStatus
  /** the Linux VM: settings that differ from what igor wants (applying them restarts the VM) */
  vm?: { restartNeeded: boolean; changes: string[] }
}

export type ComputerSetupStep = 'vm' | 'download' | 'build' | 'test' | 'start'

export interface ComputerSetup {
  /** the Linux VM, the image (downloaded, or built on this Mac), its test, the computer itself */
  step: ComputerSetupStep
  /** how much of the step is done, 0–1, when that's known (the download) */
  fraction: number | null
  /** "1.1 of 2.4 GB", "step 5/14" */
  progress: string | null
  secondsLeft: number | null
}

export interface ComputerImageStatus {
  /** tag in use (igor-computer:<sha12>); null before the first tested image */
  current: string | null
  /** tag the code asks for; null until known */
  desired: string | null
  /** a previous image exists (POST /api/computer/rollback) */
  previous: boolean
  /** a tested image or new container settings wait to be applied (when idle) */
  updateReady: boolean
  /** what the update waits for ("an assistant is working"), when updateReady */
  waitingFor: string | null
  phase: 'idle' | 'checking' | 'pulling' | 'building' | 'testing'
  progress: string | null
  /** why the last pull/build/test failed (the current image stays) */
  error: string | null
  /** not a failure, but worth knowing: waiting for the prebuilt image, or it can't be downloaded */
  notice: string | null
  /** the image rolled back from; not used again until the code changes */
  heldBack: string | null
}

export interface MemoryFile {
  /** path relative to the memory root, e.g. "agents/helper/memory/travel.md" or "shared/USER.md" */
  path: string
  scope: 'shared' | 'agent'
  title: string
  /** its first one under the title; of a search, the one with what was looked for */
  line: string
  size: number
  updatedAt: string
}

/** What was looked for (GET /api/search) */
export interface SearchResult {
  things: FoundThing[]
  messages: SearchHit[]
}

/** Something an assistant keeps track of, by its name; `href`: where it is in igor */
export interface FoundThing {
  kind: 'todo' | 'schedule' | 'watch' | 'task' | 'note'
  id: string
  agentId: string
  name: string
  href: string
}

/** A message with what was looked for in it, or in the name of a file */
export interface SearchHit {
  threadId: string
  agentId: string
  messageId: string
  role: 'user' | 'assistant'
  at: string
  /** around the first place it was found, in pieces */
  excerpt: { text: string; hit: boolean }[]
}

/** Who igor works for. Unknown (null) until a name is saved (by the owner or set_owner_profile). */
export interface OwnerProfile {
  name: string
  /** IANA zone, e.g. "America/New_York" */
  timezone: string
  /** free-form notes about the owner (shared/USER.md; agents read it and may extend it) */
  about: string
  /** the owner's own Matrix ID (e.g. "@you:beeper.com"): whom the assistants' Matrix accounts DM; null until set */
  matrixUserId: string | null
  /** the chats show what igor does for an answer, not only what's said */
  showsWork: boolean
}

/**
 * GET /api/service: what igor says about itself and the machine it runs on. Its apps (the Mac app, the
 * `igor` command, the web app) may be somewhere else, so they ask instead of assuming.
 */
export interface ServiceStatus {
  version: string
  /** raised only when an older app would break (API in shared/api.ts) */
  api: number
  /** goes up with every build of the app; null from source */
  build: number | null
  /** the app anybody can install, or a checkout of the code */
  install: 'app' | 'source'
  pid: number
  /** the system keeps it running; false: somebody started it in a terminal */
  background: boolean
  /** it starts when its person logs in; null when nothing does that (started in a terminal) */
  startsAtLogin: boolean | null
  machine: {
    /** "Ana's MacBook Air" */
    name: string
    os: 'mac' | 'other'
    /** this request comes from that machine */
    here: boolean
  }
  /** igor's address on its own machine */
  address: string
  /** its address from anywhere else, or null when that isn't set up */
  publicUrl: string | null
  /** where the computer's live screen is, for this client; null: it can't be shown there */
  viewUrl: string | null
  /** an assistant is working right now */
  working: boolean
  /** why igor shouldn't be restarted right now (an update waits for this), or null */
  busy: string | null
  /** the first assistant is set up */
  setUp: boolean
  /** what a phone signs up for igor's notifications with (VAPID) */
  pushKey: string
}

/** A phone with igor's app on it */
export interface Phone {
  id: string
  /** "Pixel 8" */
  name: string
  seenAt: string
  /** it is the one that asks */
  here: boolean
}

/** Something for an app to tell its person while they aren't looking at igor (GET /api/news) */
export interface News {
  id: string
  /** an approval is gone once it is answered, a message once it is read (a todo whose time has come, once it's done) */
  kind: 'approval' | 'message'
  /** the assistant's name */
  from: string
  /** what it wants to do, or what it wrote */
  text: string
  /** the page in igor where it is */
  path: string
  at: string
}

/** igor's own backups (GET /api/backups) */
export interface BackupStatus {
  /** where they go; null: none are made */
  folder: BackupPlace | null
  running: boolean
  /** the last one that worked */
  last: { at: string; sizeBytes: number } | null
  /** why the last try didn't work */
  error: string | null
}

/** A folder for them, on igor's machine */
export interface BackupPlace {
  path: string
  /** "iCloud Drive", a disk's name, or the path */
  name: string
  icon: 'cloud' | 'hard-drive' | 'folder'
  /** whose it is, when that is known */
  detail: string | null
}

/** One to go back to */
export interface FoundBackup {
  /** the whole path, on igor's machine */
  file: string
  place: string
  at: string
  sizeBytes: number
  /** this igor doesn't have the key for it */
  needsKey: boolean
}

/** Whether voice notes can become text (GET and PUT /api/voice-notes) */
export interface VoiceNotes {
  isSetUp: boolean
}

/** The `igor` command in a terminal (GET and POST /api/service/command; the app only) */
export interface CommandStatus {
  /** where `igor` is, or null when it isn't anywhere terminals look (or would be told to look) */
  path: string | null
  /** where it would go */
  target: string
  /** a line to paste once, because terminals don't look in that folder yet; null when they do */
  pathHint: string | null
}

/** The values behind igor's address on the web (Settings → Web access). Empty strings: not set up. */
export interface RemoteAccess {
  /** https://igor.example.com */
  publicUrl: string
  /** Cloudflare Access: https://<team>.cloudflareaccess.com */
  teamDomain: string
  /** the Access application's audience (AUD) tag */
  aud: string
  /** the same of the screen's address, when that has an Access application of its own; '' = one covers both */
  viewAud: string
  /** the address of the computer's screen, always another one than igor's; '' = not shown from outside */
  viewUrl: string
}

export interface WebAccess {
  remote: RemoteAccess
  /** when igor was last opened through that address (ISO), since these values were saved; null = never */
  lastVisitAt: string | null
}

/** One line of "does it work?" (POST /api/web-access/check) */
export interface WebAccessCheck {
  ok: boolean
  text: string
}

/** A Matrix account the owner added for their assistants (one assistant per account). */
export interface MatrixAccount {
  /** channel id (what UpdateAgentInput.matrixBotId takes) */
  id: string
  /** e.g. "@my-helper:matrix.org" */
  userId: string
  /** e.g. "https://matrix-client.matrix.org" */
  homeserver: string
  /** the assistant using it, or null */
  agentId: string | null
  /** that assistant's name, or null */
  inUseBy: string | null
  /**
   * ready: no assistant has it yet. waiting: the owner hasn't accepted its invite. left: they left the chat, or said no
   * (POST …/invite asks again). signed_out: it needs a new sign-in (POST /api/matrix/setup with `again`). off: not yet, or not on.
   */
  state: 'ready' | 'connected' | 'waiting' | 'left' | 'signed_out' | 'error' | 'off'
  /** one line in plain words, when there's more to say ("Accept the invite in Beeper.") */
  detail: string | null
}

/** Names of igor CUSTOM AG-UI events */
export const IgorEvent = {
  userMessage: 'igor.user_message',
  /** a Message: what a turn came to (it takes the place of what was streamed), or one from outside of any */
  message: 'igor.message',
  /** a Message the turn that goes on sent meanwhile (send_to_user): it stands where it was sent */
  sent: 'igor.sent',
  approval: 'igor.approval',
  run: 'igor.run',
  activity: 'igor.activity',
  takeover: 'igor.takeover',
  /** { messageId, reactions }: all there are on a message now */
  reaction: 'igor.reaction',
  /**
   * ActionEventValue: the agent posted an action card (show_action) while the run streams. The final
   * assistant message (igor.message) carries the same part in its `parts`, in order.
   */
  action: 'igor.action',
} as const

/** value of the igor.action CUSTOM event */
export interface ActionEventValue {
  runId: string
  /** the show_action tool call that made it (the web hides that tool step and shows the card instead) */
  toolCallId: string
  part: ActionPart
}

/** A row of the per-thread event log, as streamed over SSE (`id:` = seq) */
export interface ThreadEvent {
  seq: number
  runId: string | null
  /** AG-UI event type, e.g. TEXT_MESSAGE_CONTENT, CUSTOM */
  type: string
  /** the AG-UI event object */
  data: Record<string, unknown>
}

// ── Computer panels: Screen · Terminal · Files · Health (the advanced layer of /computer) ────────

/** Tabs of the Computer page (the web remembers the last one) */
export type ComputerTab = 'screen' | 'terminal' | 'files' | 'health'

/**
 * Terminal WebSocket (GET /api/computer/terminal, upgrade; same-origin, the owner's auth like any
 * /api route). One shared tmux session ("owner") in the computer as the desktop user: reconnecting,
 * reloading or opening it on another device re-attaches to the same session.
 *   client → server: text frames, JSON TerminalClientMessage
 *   server → client: binary frames = raw terminal output (write them to xterm as Uint8Array);
 *                    text frames = JSON TerminalServerMessage
 * Send a `resize` right after `open` and whenever the size changes. Closing the socket detaches
 * (the tmux session and what runs in it keep going). ?once=1: leaving the shell ends the connection, too.
 */
export type TerminalClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  /** keepalive; answered with { type: 'pong' } */
  | { type: 'ping' }

export type TerminalServerMessage =
  /** attached to the tmux session */
  | { type: 'ready'; session: string }
  /** the attach process ended (the computer stopped, tmux exited); reconnect to start again */
  | { type: 'exit'; code: number | null; reason: string | null }
  | { type: 'error'; message: string }
  | { type: 'pong' }

/** Roots of the Files tree. Tree paths are "<root>/<rel>": "agents/helper/memory/travel.md", "workspace/helper/app.py". */
export type FileRoot = 'agents' | 'shared' | 'files' | 'workspace' | 'home'

export interface FileRootInfo {
  id: FileRoot
  /** "Assistants" | "Shared" | "Files" | "Workspaces" | "Computer home" */
  label: string
  /** tree path of the root (= id) */
  path: string
  /** the real folder (same absolute path for the owner, igor and the assistants; workspace and home: in the computer) */
  absPath: string
  /** workspace and home: false while the computer isn't running */
  available: boolean
  detail: string | null
  /** tree path of this root's trash folder (deleted things go there; listable like any folder) */
  trashPath: string
  /** per-file history (git) is kept for this root: agents and shared, when git is installed */
  history: boolean
}

/** What the viewer can show for a file */
export type FilePreview = 'markdown' | 'text' | 'image' | 'pdf' | 'none'

export interface FileEntry {
  /** tree path ("shared/USER.md") */
  path: string
  /** a file of a chat has the name it was sent by, not the one it's stored by */
  name: string
  /** a file of a chat: whose, and the message it's in */
  chat?: { agentId: string | null; messageId: string | null }
  kind: 'file' | 'dir'
  /** bytes (0 for folders) */
  size: number
  modifiedAt: string | null
  preview: FilePreview
  /** a text file that can be edited and saved here */
  editable: boolean
}

export interface FileListing {
  /** the folder's tree path; "" = the list of roots as folders */
  path: string
  /** folders first, then files, by name; dotfiles hidden (the trash is reached by FileRootInfo.trashPath) */
  entries: FileEntry[]
  /** more than 2000 entries: only the first 2000 */
  truncated: boolean
  /** uploads, new files/folders, rename and delete are allowed here */
  writable: boolean
}

/** GET /api/computer/files/content: a text file (≤ 2 MB) */
export interface FileContent {
  entry: FileEntry
  content: string
}

/** One version of a file in the agents/shared history */
export interface FileVersion {
  /** commit id */
  commit: string
  /** who changed it: 'you' (the web app), an assistant's name, or 'auto' (anything else: an editor, the shell) */
  who: string
  /** the commit message ("you: shared/USER.md") */
  message: string
  at: string
  /** this version deleted the file */
  deleted: boolean
}

export interface FileHistory {
  /** false when history isn't kept for this path (workspace, files) or git isn't installed: hide the History UI */
  available: boolean
  /** newest first, ≤ 100 */
  versions: FileVersion[]
}

// ── Health ───────────────────────────────────────────────────────────────────

export interface HealthDisk {
  /** '/config' (home: logins, workspaces, Chrome profile) | '/cache' (safe to wipe) | 'vm' (the Linux VM's disk) */
  id: 'config' | 'cache' | 'vm'
  label: string
  sizeBytes: number
  usedBytes: number
  freeBytes: number
  /** below 15 GB free on the VM, or above 80% used */
  warn: boolean
}

/** A live assistant process in the computer (igor-run session) */
export interface HealthSession {
  /** igor-run session name (POST /api/computer/sessions/:session/stop) */
  session: string
  kind: 'claude' | 'codex' | 'sign-in' | 'other'
  agentId: string | null
  agentName: string | null
  threadId: string | null
  /** "Main chat" or the task's title */
  threadTitle: string | null
  pid: number
  ageSeconds: number
  rssBytes: number
}

/** A long-running process (older than 24 h and over 200 MB). Reported, never stopped automatically. */
export interface HealthProcess {
  pid: number
  user: string
  name: string
  /** command line, ≤ 200 chars */
  command: string
  ageSeconds: number
  rssBytes: number
}

/** Something installed on top of the image (from /config/.igor/inventory.json) */
export interface InstalledExtra {
  kind: 'apt' | 'uv' | 'npm' | 'pipx' | 'bin'
  name: string
  version: string | null
  /** install date (apt) or last change (bin), YYYY-MM-DD */
  date: string | null
  /** a baked tool of the same name this one hides (bin), e.g. "/usr/local/bin/claude" */
  shadows: string | null
}

export interface ComputerHealth {
  /** one calm line: "Healthy · 6.2 of 14 GB memory · 41 GB free · up to date" */
  summary: string
  /** 'ok' | 'warn' (worth a look: low disk, an update failed…) | 'down' (not running) */
  level: 'ok' | 'warn' | 'down'
  /** the computer's state (ComputerStatus.state) */
  state: ComputerStatus['state']
  /** when the computer wrote the snapshot (status.json, every 60 s); null when there is none */
  generatedAt: string | null
  memory: { currentBytes: number; peakBytes: number | null; maxBytes: number | null } | null
  /** Chrome's own share of it (proportional, so it never adds up to more) */
  chromeRssBytes: number | null
  uptimeSeconds: number | null
  disks: HealthDisk[]
  sessions: HealthSession[]
  longLived: HealthProcess[]
  image: ComputerImageStatus | null
  /** POST /api/computer/update would apply the update right now (updateReady and nothing busy) */
  canUpdateNow: boolean
  extras: {
    generatedAt: string | null
    items: InstalledExtra[]
  }
  chores: {
    lastTidyAt: string | null
    /** the last chore that failed, in plain words */
    lastError: string | null
  }
}

// ── What it sees (per assistant, read-only) ─────────────────────────────────

export interface AgentSeenTool {
  /** the name the model sees, e.g. "Bash", "mcp__igor__send_to_user" or "send_to_user" */
  name: string
  /** human label ("Send to you") */
  label: string
  /** 'native' = the brain's own (Bash, Read…); otherwise "igor" | "computer" | a connector id */
  origin: string
  effect: ToolEffect | null
}

export interface AgentSees {
  /** the system prompt sent when its last session opened (no secrets in it); null = no session yet */
  systemPrompt: string | null
  /** when that session opened */
  openedAt: string | null
  brain: BrainId | null
  model: string | null
  /** tools reported by the brain at session start (Claude's init message), else the tools igor gave it */
  tools: AgentSeenTool[]
  /** the memory index as it appears in the prompt */
  memoryIndex: string
}
