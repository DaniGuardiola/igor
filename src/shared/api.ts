// HTTP API contract between igor's apps and the server. All JSON unless noted.
// Server: src/server/http/*. Client: src/client/api.ts.
import type {
  ActionEventValue,
  ActionKind,
  ActionPart,
  Agent,
  Approval,
  ApprovalMode,
  BrainId,
  BrainStatus,
  ComputerStatus,
  ConnectorInfo,
  Effort,
  FlowStep,
  MatrixAccount,
  MemoryFile,
  Message,
  OwnerProfile,
  Schedule,
  Takeover,
  Thread,
  Todo,
  Watch,
} from './types'
import type { Ring, Ringtone } from './ring'

/** messages found at a time */
export const SEARCH_PAGE = 30

/** What this API is: an app made for another one says who has to be updated */
export const API = 1

/** Says which phone asks (its id from POST /api/phones); it opens nothing */
export const PHONE_HEADER = 'x-igor-phone'

/** Where a phone's notifications go: a subscription of Web Push */
export interface PhonePush {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** What a push says, under 4 KB: something new, an assistant that calls, or what's gone because it was read or answered (also a Ring's id) */
export type PhoneNews =
  | {
      id: string
      kind: 'message' | 'approval' | 'takeover'
      /** the main chat it's in: where a reply goes */
      chat: string
      /** the assistant's name and picture (a path at igor's), and what their colour comes from without one */
      from: string
      avatar: string | null
      folder: string
      text: string
      /** of an approval */
      detail?: string
      /** in igor, where it's read or answered */
      path: string
      at: string
      /** an approval can't be answered after that */
      until?: string
    }
  | { ring: Omit<Ring, 'isLoud'> }
  | { gone: string[] }

export interface CreateAgentInput {
  name: string
  description: string
  /** role + personality markdown; if empty, a good default is written */
  instructions: string
  brain: BrainId
  model?: string
  effort?: Effort
  approvals?: ApprovalMode
  /** connector ids to enable; default: all ready connectors */
  connectors?: string[]
  /** attach a Matrix account (MatrixAccount.id) */
  matrixBotId?: string
  /**
   * data: URL (png/jpeg/webp/gif), a URL path from
   * GET /api/agents/:id/avatars (reuse an earlier picture, e.g. one the assistant drew), or null (monogram)
   */
  avatar?: string | null
  /** it writes first, as soon as it's made */
  hello?: boolean
}

export interface UpdateAgentInput extends Partial<Omit<CreateAgentInput, 'matrixBotId' | 'hello'>> {
  /** attach a Matrix account (MatrixAccount.id); null detaches the current one */
  matrixBotId?: string | null
  /** null: like everybody's */
  ringtone?: Ringtone | null
}

/** A picture this assistant has had */
export interface AgentAvatarOption {
  /** URL path under /avatars/ (pass it back as UpdateAgentInput.avatar to use it again) */
  url: string
  current: boolean
  createdAt: string
}

export interface OwnerProfileInput {
  /** required, trimmed, 1-60 characters */
  name: string
  /** IANA zone; onboarding sends the browser's. Defaults to the server's zone when never set. */
  timezone?: string
  /** free-form notes about the owner (up to ~8k characters) */
  about?: string
  /** the owner's Matrix ID ("@you:beeper.com"); absent = keep, null or "" = clear; 400 when malformed */
  matrixUserId?: string | null
  showsWork?: boolean
  /** `about` as it was when it was opened: 409 when it has changed since */
  aboutWas?: string
}

export interface NewTodo {
  /** made by the app that sends it, so that sent twice it's there once */
  id?: string
  text: string
  /** "2026-12-13" or "2026-12-13T18:00" */
  due?: string | null
}

export interface TodoPatch extends Partial<Omit<NewTodo, 'id'>> {
  done?: boolean
}

/** A new note: igor finds it a file name from its title */
export interface NewMemoryFile {
  title: string
  /** what's under it */
  text?: string
  scope: MemoryFile['scope']
  /** agent scope: whose */
  agentId?: string
}

/** 409 of PUT /api/memory/file and /api/profile with `was`: somebody wrote meanwhile, and this is what's there */
export interface ChangedMeanwhile {
  error: string
  content: string
}

/** A turn that didn't end well */
export interface TurnOutcome {
  status: 'error' | 'interrupted'
  error: string | null
  /** when it ended */
  at: string
}

export interface MessagesPage {
  messages: Message[]
  /** OKs from that time that were answered, or not in time. In an assistant's main chat also its background tasks'. */
  approvals: Approval[]
  /** by run: the turns from that time that failed or were stopped */
  outcomes: Record<string, TurnOutcome>
  /** there are older ones */
  hasMore: boolean
  /** there are newer ones: the page was asked for with `around` or `after` */
  hasNewer: boolean
  running: boolean
  /** seq of the last event in the thread log; stream with ?after=lastSeq */
  lastSeq: number
  /** until when the owner has seen it; null: never, or it isn't a main chat */
  readAt: string | null
}

export interface PostMessageInput {
  /** the message's id, when the app makes it (8 to 64 of a-z, 0-9 and -): sent again with the same one, it's still one message */
  id?: string
  text: string
  fileIds?: string[]
  replyTo?: ReplyTo
}

/** The message of the same chat that's answered, or one of its texts (see ReplyPart) */
export interface ReplyTo {
  id: string
  part?: number
}

/** PUT /api/threads/:id/messages/:messageId/reaction: an emoji of the owner's on a message of the assistant's, or off it again */
export interface ReactionInput {
  emoji: string
  on: boolean
  /** on which of its texts; without: the last one */
  part?: number
}

export interface UploadedFile {
  id: string
  name: string
  mime: string
  size: number
}

/**
 * Route table (method path → request → response):
 *
 * Who isn't let in gets a 401 with a `code`, which is how an app knows that it is igor who says no: `sign-in`, or `removed`
 * for a phone that was taken off the list. No answer ever leads somewhere else: apps send along what lets them in.
 *
 * GET    /api/service                       → ServiceStatus    (version, machine, addresses, working, busy)
 * GET    /api/news                          → News[]           (what waits for the person's OK, what assistants wrote to them by themselves, and the todos whose time has come; oldest first)
 * PATCH  /api/service          { startsAtLogin: boolean } → ServiceStatus
 * POST   /api/service/stop     { computer: boolean } → { ok: true }  (igor answers, then stops; `computer`: its VM too)
 * POST   /api/service/sign-in-link          → { url }          (opens igor signed in, in a browser on its own machine;
 *                                                               works once, within a minute; 403 from elsewhere)
 * POST   /api/service/open-browser          → { ok: true }     (igor's machine opens its browser; 403 from elsewhere)
 * GET    /api/service/command               → CommandStatus | null  (the `igor` command; null from source)
 * POST   /api/service/command               → CommandStatus    (puts it where terminals look; 409 when something else is there)
 * GET    /api/web-access                    → WebAccess
 * PUT    /api/web-access       RemoteAccess → WebAccess        (all empty = off; 400 { error } in plain words)
 * POST   /api/web-access/look  Omit<RemoteAccess, 'teamDomain' | 'viewAud'> → RemoteAccess (asks that address who stands in front of it and saves nothing;
 *                                            `aud` is '' when it has to be asked for; 400 { error } says what to fix)
 * POST   /api/web-access/check              → WebAccessCheck[] (asks the saved addresses, from here)
 * GET    /api/phones                        → Phone[]
 * POST   /api/phones           { name }     → { id } (201)     (the phone sends it along from then on, as `x-igor-phone`)
 * PUT    /api/phones/:id/push  PhonePush | null → { ok: true }  (where its PhoneNews go, made with ServiceStatus.pushKey)
 * DELETE /api/phones/:id                    → { ok: true }     (it and POST publish `phones.changed`)
 * GET    /api/backups                       → BackupStatus
 * GET    /api/backups/places                → BackupPlace[]    (synced folders and disks of igor's machine)
 * PUT    /api/backups          { folder }   → { status: BackupStatus; key: string | null }  (an "igor backups" folder is made in it;
 *                                              `key`: the recovery key, when it's a new one)
 * DELETE /api/backups                       → BackupStatus     (off, and the key is forgotten; the backups stay)
 * POST   /api/backups/run                   → BackupStatus     (starts one; how it goes comes as `backups.changed`)
 * POST   /api/backups/key                   → { key }          (only on igor's machine: 403 through the tunnel, 404 once it's gone)
 * GET    /api/backups/found?where=          → FoundBackup[]    (newest first; `where`: a folder or a backup, else the usual places)
 * POST   /api/backups/restore  { file, key? } → { restarts: boolean }  (400 when it doesn't open; else igor stops, and has it once it
 *                                              starts again: by itself, or by whoever started it in a terminal)
 * GET    /api/profile                       → OwnerProfile | null
 * PUT    /api/profile            OwnerProfileInput → OwnerProfile   (409 ChangedMeanwhile with `aboutWas`)
 * GET    /api/agents                        → Agent[]
 * POST   /api/agents             CreateAgentInput → Agent (201)
 * PATCH  /api/agents             { order: string[] } → Agent[]   (their ids, as they're to be listed)
 * GET    /api/agents/:id                    → AgentDetail
 * PATCH  /api/agents/:id         UpdateAgentInput → AgentDetail
 *                                   (each manual change of name/description/avatar/instructions/brain/model/
 *                                    connectors/Matrix is told to the assistant at its next turn;
 *                                    `matrixBotId: null` detaches; an empty name is a 400)
 * DELETE /api/agents/:id                    → { ok: true }
 * GET    /api/agents/:id/avatars            → AgentAvatarOption[] (newest first, ≤ 12)
 * GET    /api/agents/:id/tasks?of=<id>      → Thread[]            (background tasks, newest first; `of`: the last runs of that schedule or watch)
 * GET    /api/agents/:id/schedules          → Schedule[]          (enabled ones, as list_schedules sees them, and paused ones)
 * GET    /api/agents/:id/watches            → Watch[]             (active ones)
 * GET    /api/agents/:id/todos              → Todo[]              (open, then the 50 most recently done)
 * DELETE /api/schedules/:id                 → { ok: true }        (cancels it as cancel_schedule does; ok if already off)
 * DELETE /api/watches/:id                   → { ok: true }        (the same for watches; these and PATCH publish `thread.changed`)
 * PATCH  /api/schedules/:id      { on: boolean } → Schedule       (off: paused, still listed; on: goes on, after a pause or a DELETE; 409 when
 *                                                                a one-off's time has passed)
 * POST   /api/schedules/:id/run             → { threadId }        (now, and the next time stays; 409 while its last run goes)
 * PATCH  /api/watches/:id        { on: true } → Watch             (undoes a DELETE)
 * POST   /api/agents/:id/todos   NewTodo    → Todo (201)          (400 for a due that isn't one)
 * PATCH  /api/todos/:id          TodoPatch  → Todo
 * DELETE /api/todos/:id                     → { ok: true }
 *
 * GET    /api/threads/:id                   → Thread
 * GET    /api/threads/:id/messages?before=<iso>&limit=<n> → MessagesPage (oldest→newest; `after=<iso>` instead: the next ones;
 *                                   `around=<message id>`: that one, with some from before and after it)
 * GET    /api/threads/:id/sent              → Message[]           (what a task wrote to the owner in other chats)
 * POST   /api/threads/:id/read   { at: <iso> } → { ok: true }     (the owner has seen everything up to then; never goes back)
 * POST   /api/threads/:id/retry             → { ok: true }        (a task that failed or was stopped, again from its start; a chat: what got no answer; 409 while it runs)
 * GET    /api/threads/:id/stream?after=<seq>  → text/event-stream of ThreadEvent (id: seq, event: message), what's left
 *                                   of the log first. Other events: `ready` { lastSeq } (that was all until now), `ping`,
 *                                   and `reset` (what came after <seq> isn't all there: read the messages again)
 * POST   /api/threads/:id/messages  PostMessageInput → Message
 * PUT    /api/threads/:id/messages/:messageId/reaction  ReactionInput → Message  (400 unless it's one emoji, and on a message of the assistant's)
 * POST   /api/threads/:id/interrupt         → { ok: true }
 *
 * POST   /api/files                 multipart (file) → UploadedFile
 * GET    /api/files/:id                     → bytes (Content-Type from file)
 * GET    /api/voice-notes                   → VoiceNotes
 * PUT    /api/voice-notes      { key }      → VoiceNotes       (a Groq key, tried first; empty = off; it is never sent back)
 * POST   /api/transcribe            multipart (file: audio) → { text: string }
 *
 * GET    /api/voice                         → VoiceStatus      (calls, src/shared/voice.ts; voice.changed says when it's another one)
 * POST   /api/voice                         → VoiceStatus      (turn calls on: the voice pack is downloaded)
 * DELETE /api/voice                         → VoiceStatus      (off, or never mind: the pack is deleted)
 * PUT    /api/voice                { voice?: string; ringtone?: string } → VoiceStatus
 * GET    /api/voice/sample/:id              → audio/wav        (what a voice sounds like; 404 while calls are off)
 * GET    /api/voice/ring?seen=              → Ring | null      (an assistant that calls; `seen`: ringKey of the one that is known already, then it
 *                                             answers once there's something else, or after 25 s; ring.changed says so, too)
 * POST   /api/voice/ring/:id       { did: RingWord } → { ok: true; ms: number }  (how long it still rings; 404 when it's over)
 * /api/voice/call                           → WebSocket: a call (CallToServer, CallToClient)
 *
 * GET    /api/approvals?agentId=<id>        → Approval[] (pending)
 * POST   /api/approvals/:id         { approved: boolean, always?: boolean } → Approval  (always: that tool never asks again; 400 unless
 *                                   it's a yes and `canAlways`)
 *
 * GET    /api/search?q=&after=              → SearchResult     (2 to 100 characters; messages: in every assistant's main chat, newest first, SEARCH_PAGE at a time; after: the
 *                                   last one's messageId; things: todos, what's planned, errands and notes, ≤ 20, only without after)
 *
 * GET    /api/connectors                    → ConnectorInfo[] (what the owner has: connected, being connected, or their own)
 * GET    /api/plugins                       → PluginInfo[]    (the rest of what there is: built-ins, official ones by name, other people's by name)
 * GET    /api/connectors/:id                → ConnectorDetail (any of them; before it's connected its tools are what it says it has)
 * GET    /api/connectors/:id/icon           → image/svg+xml   (headers like /avatars; 404 when it has none)
 * PATCH  /api/connectors/:id        { enabled?, name?, description?, transport?: CustomTransport } → ConnectorDetail
 *                                   (name/description/transport: custom only; env/header value null = keep)
 * PUT    /api/connectors/:id/tools     { tools: string[]; policy: ToolPolicy } → ConnectorDetail (one, or several at once)
 * POST   /api/connectors            NewConnector → ConnectorDetail (201; saved even if it can't connect yet)
 * POST   /api/connectors/test       NewConnector | { id, transport } → ConnectorTestResult
 * DELETE /api/connectors/:id                → { ok: true } (custom only; also leaves every agent)
 * POST   /api/connectors/:id/check          → ConnectorInfo
 * POST   /api/connectors/:id/update { update: string[] } → ConnectorDetail (take the new version that waits for a yes; `update` as it was shown,
 *                                   400 when that isn't what waits any more)
 * POST   /api/connectors/:id/connect        → ConnectorDetail (start connecting, or the one in progress; `link.step` says
 *                                   what it waits for. One that's connected stays as it is until the new sign-in worked.)
 * POST   /api/connectors/:id/connect/answer { n, values: Record<string, string> } → ConnectorDetail (an `ask` step; 400 when it's over)
 * POST   /api/connectors/:id/connect/act  { n } → ConnectorDetail (the step's action, on igor's machine: open an app, ask again)
 * DELETE /api/connectors/:id/connect        → ConnectorDetail (stop connecting, or put away why it failed)
 * POST   /api/connectors/:id/open           → { ok: true }      (opens its app on igor's machine: `link.fix` is 'open')
 * POST   /api/connectors/:id/disconnect     → ConnectorDetail (signs igor out of it and forgets the account; not for the owner's own)
 * GET    /api/connect/back?code&state       → a page (where a service's sign-in page sends the browser; works once)
 *
 * GET    /api/brains                        → BrainStatus[]
 * GET    /api/brains/:id/login              → BrainLogin | null (the sign-in in progress, or how the last one failed)
 * POST   /api/brains/:id/login              → BrainLogin        (starts one, or the one in progress; also while signed in: the account
 *                                                                in use stays until the new one worked)
 * POST   /api/brains/:id/login/code { code: string } → BrainStatus (what the provider's page showed, when it can't come back by itself)
 * DELETE /api/brains/:id/login              → { ok: true }      (cancels it)
 * POST   /api/brains/:id/logout             → BrainStatus
 * PUT    /api/brains/claude/key  { key: string } → BrainStatus  (an API key instead of a plan; tried first, never sent back)
 * POST   /api/brains/check                  → BrainStatus[]    (looks for updates of Claude Code and Codex now; `software` says what's there)
 * POST   /api/brains/:id/update             → BrainStatus      (installs `software.update` and uses it; returns once it started, brains.changed
 *                                                                says how it goes; 409 { error } when there's none or one is running)
 * POST   /api/brains/:id/rollback           → BrainStatus      (back to `software.previous`; 409 { error } when there's none)
 * GET    /api/brains/updates                → { schedule: AgentUpdates }  (when igor updates them by itself, in a quiet moment)
 * PUT    /api/brains/updates  { schedule: AgentUpdates } → { schedule: AgentUpdates }
 *
 * GET    /api/matrix/accounts               → MatrixAccount[]
 * GET    /api/matrix/setup                  → MatrixSetup      (adding an account for an assistant, step by step)
 * POST   /api/matrix/setup     { origin: string; again?: string; name?: string } → MatrixSetup (starts it, or goes on with the one in progress, unless that's about
 *                                   another account or assistant, or would come back to another address; `origin`: the address
 *                                   the owner has igor open at, where the server's sign-in page comes back to; `again`: the id of an
 *                                   account that's signed out, to sign in to that one again: its assistant and chat stay; `name`: the assistant it's for,
 *                                   who may not be made yet)
 * POST   /api/matrix/setup/answer { n, values } → MatrixSetup    (409 when it's over)
 * POST   /api/matrix/setup/act    { n } → MatrixSetup
 * DELETE /api/matrix/setup                  → MatrixSetup      (stops it, or puts away why it failed)
 * GET    /api/matrix/setup/back/:key?loginToken= → a page (where the server's sign-in page sends the browser; works once)
 * POST   /api/matrix/accounts/:id/invite    → MatrixAccount    (invites the owner again: its state is 'left'; 409 otherwise)
 * DELETE /api/matrix/accounts/:id           → { ok: true }   (detaches, signs out, removes its data)
 *                                   (add/remove publish `agents.changed`; the owner's Matrix ID is
 *                                    OwnerProfile.matrixUserId via PUT /api/profile)
 *
 * GET    /api/computer                      → ComputerStatus
 * POST   /api/computer/start                → ComputerStatus
 * POST   /api/computer/rollback             → ComputerStatus   (back to the previous image; 409 if none)
 * POST   /api/computer/apply-vm-config      → ComputerStatus   (restart the VM with igor's size/mounts; 409 while busy)
 *
 * Computer panels (the advanced layer of /computer: Terminal · Files · Health):
 * GET    /api/computer/terminal             → WebSocket (TerminalClientMessage / TerminalServerMessage;
 *                                             same-origin only; re-attaches the tmux session "owner")
 * GET    /api/computer/health               → ComputerHealth
 * POST   /api/computer/update               → ComputerStatus   (apply the ready update now; 409 { error } with
 *                                             why while busy, or when there is none)
 * POST   /api/computer/sessions/:session/stop → { ok: true }    (stops a live assistant process; igor-run --kill)
 * POST   /api/computer/processes/:pid/stop  → { ok: true }      (TERM, then KILL after 5 s; 404 when gone)
 * POST   /api/computer/caches/clear         → { freedBytes: number }  (empties /cache; 409 while an assistant works)
 *
 * Files (tree paths "<root>/<rel>", see FileRoot; every path is confined to its root, symlinks included):
 * GET    /api/computer/files/roots          → FileRootInfo[]
 * GET    /api/computer/files?path=<dir>     → FileListing      ("" or absent = the roots as folders)
 * GET    /api/computer/files/content?path=  → FileContent      (text ≤ 2 MB; 415 not text, 413 too big)
 * PUT    /api/computer/files/content  { path, content, expectedModifiedAt?: string } → FileEntry
 *                                             (atomic write; creates it when missing; 409 when the file changed
 *                                             since expectedModifiedAt)
 * GET    /api/computer/files/raw?path=&download=1 → bytes      (images/PDFs inline for previews; anything with
 *                                             download=1 as an attachment; a folder downloads as .tar.gz)
 * POST   /api/computer/files/upload?path=<dir>  multipart (file, one or more) → FileEntry[]  (25 MB per file;
 *                                             an existing name gets " (2)")
 * POST   /api/computer/files    { path, kind: 'file' | 'dir' } → FileEntry (201; 409 when it exists)
 * POST   /api/computer/files/rename { from, to } → FileEntry   (same root; 409 when `to` exists)
 * DELETE /api/computer/files?path=          → { ok: true; trashedTo: string }  (moved to the root's trash;
 *                                             inside the trash: deleted for good, trashedTo "")
 * POST   /api/computer/files/restore { path } → FileEntry      (out of the trash, back where it was; " (2)" when taken)
 * POST   /api/computer/files/trash/empty { root: FileRoot } → { ok: true }  (the root's trash deleted for good)
 * GET    /api/computer/files/history?path=  → FileHistory
 * GET    /api/computer/files/diff?path=&commit= → { patch: string }  (unified diff of that version vs. the one before)
 * POST   /api/computer/files/revert { path, commit } → FileEntry   (writes that version's content as a new version)
 *
 * GET    /api/agents/:id/sees               → AgentSees        (What <name> sees: read-only)
 * GET    /api/takeovers/:token              → Takeover
 * POST   /api/takeovers/:token/done { note?: string; outcome: 'done' | 'cant' } → Takeover
 *
 * GET    /api/memory?agentId=<id>&q=        → MemoryFile[]  (shared + that agent's; `q`: the ones with that in their text)
 * GET    /api/memory/file?path=<path>       → { path: string; content: string }
 * PUT    /api/memory/file           { path: string; content: string; was?: string } → MemoryFile  (`was`: the text it was opened with; 409
 *                                   ChangedMeanwhile when that isn't what's there any more)
 * POST   /api/memory/file           NewMemoryFile → MemoryFile (201)
 * DELETE /api/memory/file?path=<path>       → { ok: true }
 *
 * GET    /api/events                        → text/event-stream of AppEvent (global "something changed")
 * GET    /avatars/:file                     → image  (SVGs: CSP "default-src 'none'; style-src 'unsafe-inline';
 *                                             img-src data:; sandbox", X-Content-Type-Options: nosniff)
 * /computer/*                               → live view (proxied to the computer, HTTP + WebSocket)
 */
/**
 * Assistant tools for changing itself (origin igor, effect 'write', no approval). Names for tool labels:
 *   update_profile      { name?, description?, avatar?: { file } | null }
 *   set_owner_profile   { name?, timezone? }              (writes OwnerProfile; publishes profile.changed)
 *   show_action         { action, target?, title, note? } (an ActionPart in the reply + igor.action event;
 *                                                          the web shows the card, not the tool step)
 * Changes made by these tools publish `agents.changed`.
 *
 * Web routes: /new makes an assistant and opens its chat, /a/<slug>. The index goes to /welcome
 * when there are none, which leads to /new. /a/<previous slug> redirects to /a/<slug>.
 */

/** `agents.changed` says when it changed. */
export interface MatrixSetup {
  /** null: nothing is going on */
  step: FlowStep | null
  /** the account the last one ended with (since igor started; null again once another one starts); its assistant is whoever gets it */
  added: MatrixAccount | null
}

/** A sign-in on the provider's own page. When it's done the brain has an account and a `brains.changed` app event is sent. */
export interface BrainLogin {
  /** the provider's page, for the browser that asked */
  url: string
  /** true: igor notices when it's done. false (another device): the owner brings back what the page shows, see `code` in the UI */
  returns: boolean
  /** finishing: the provider said yes, igor is setting it up. failed: `error` says why; start again */
  state: 'waiting' | 'finishing' | 'failed'
  error: string | null
  /** ISO time when it stops waiting */
  expiresAt: string
}

export interface AgentDetail {
  agent: Agent
  instructions: string
  matrix: { botUserId: string; roomId: string | null; state: MatrixAccount['state']; detail: string | null } | null
}

export type {
  AgentSees,
  ComputerHealth,
  ComputerTab,
  FileContent,
  FileEntry,
  FileHistory,
  FileListing,
  FileRootInfo,
  FileVersion,
  HealthSession,
  HealthProcess,
  InstalledExtra,
  TerminalClientMessage,
  TerminalServerMessage,
} from './types'

export type {
  ActionEventValue,
  ActionKind,
  ActionPart,
  Agent,
  Approval,
  BrainStatus,
  ComputerStatus,
  ConnectorInfo,
  MatrixAccount,
  MemoryFile,
  Message,
  OwnerProfile,
  Schedule,
  Takeover,
  Thread,
  Todo,
  Watch,
}

/** longest name an assistant can have */
export const AGENT_NAME_MAX = 60
/** WebSocket path of the Computer page's terminal (same origin) */
export const TERMINAL_PATH = '/api/computer/terminal'
/** largest upload into the Files tree, per file */
export const FILE_UPLOAD_MAX_BYTES = 25 * 1024 * 1024
/** largest text file the Files viewer opens (and saves) */
export const FILE_TEXT_MAX_BYTES = 2 * 1024 * 1024
