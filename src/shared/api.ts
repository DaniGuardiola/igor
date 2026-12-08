// HTTP API contract between the web app and the server. All JSON unless noted.
// Server: src/server/http/*. Client: src/web/lib/api.ts.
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
  MatrixAccount,
  MemoryFile,
  Message,
  OwnerProfile,
  Schedule,
  SetupState,
  Takeover,
  Thread,
  Todo,
  Watch,
} from './types'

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
  /** attach a Matrix bot (id from SetupState.matrixBots) */
  matrixBotId?: string
  /**
   * data: URL (png/jpeg/webp/gif, or image/svg+xml — sanitized server-side, ≤ 64 KB), a URL path from
   * GET /api/agents/:id/avatars (reuse an earlier picture, e.g. one the assistant drew), or null (monogram)
   */
  avatar?: string | null
  /** it writes first, as soon as it's made (the first run) */
  hello?: boolean
}

/**
 * POST /api/agents with `setup: true` makes a DRAFT (the /new flow, first run too): empty name,
 * default avatar, default connectors (the ready ones), setup = true. The server then starts a run on
 * its main thread so the assistant greets the owner first; that conversation becomes the start of
 * its main chat history.
 */
export interface CreateDraftInput {
  setup: true
  brain: BrainId
  model?: string
  /** the browser's IANA zone; saved as the owner's timezone when none is set yet (first run) */
  timezone?: string
}

/** body of POST /api/agents: a draft (the default UX) or a fully specified agent (kept for API use) */
export type CreateAgentRequest = CreateAgentInput | CreateDraftInput

export interface UpdateAgentInput extends Partial<Omit<CreateAgentInput, 'matrixBotId' | 'hello'>> {
  /** attach a Matrix account (MatrixAccount.id); null detaches the current one */
  matrixBotId?: string | null
  /**
   * false finishes setup (draft → normal assistant; 400 "Give your assistant a name first." when the
   * name is empty). Nothing else may set it. Sending an empty name is a 400 at any time.
   */
  setup?: false
}

/** A picture this assistant has had (uploaded by the owner or drawn by the assistant as SVG) */
export interface AgentAvatarOption {
  /** URL path under /avatars/ (pass it back as UpdateAgentInput.avatar to use it again) */
  url: string
  kind: 'drawn' | 'uploaded'
  current: boolean
  createdAt: string
}

export interface AddMatrixAccountInput {
  /** default https://matrix-client.matrix.org; a bare domain gets https:// */
  homeserver?: string
  /** "@name:server" or just "name" (on `homeserver`) */
  username: string
  /** used once to sign in; never stored */
  password: string
  /** for an account that has encryption from another app: the answer to an error with `needs` */
  encryption?: MatrixEncryption
}

/** its recovery key (used once, never stored), or new keys: its other apps and old encrypted messages are then cut off */
export type MatrixEncryption = { recoveryKey: string } | { startOver: true }

/** POST /api/matrix/accounts answers 409 { error, needs } when there's something to decide; then send it again. */
export type MatrixAccountNeeds =
  /** the account has encryption from another app; `recoveryKey`: whether that key can be used */
  | { kind: 'encryption'; recoveryKey: boolean }
  /** new keys have to be allowed on this page of its server, signed in there as that account */
  | { kind: 'approval'; url: string }

export interface OwnerProfileInput {
  /** required, trimmed, 1-60 characters */
  name: string
  /** IANA zone; onboarding sends the browser's. Defaults to the server's zone when never set. */
  timezone?: string
  /** free-form notes about the owner (up to ~8k characters) */
  about?: string
  /** the owner's Matrix ID ("@you:beeper.com"); absent = keep, null or "" = clear; 400 when malformed */
  matrixUserId?: string | null
}

export interface MessagesPage {
  messages: Message[]
  hasMore: boolean
  running: boolean
  /** seq of the last event in the thread log; stream with ?after=lastSeq */
  lastSeq: number
}

export interface PostMessageInput {
  text: string
  fileIds?: string[]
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
 * GET    /api/setup                         → SetupState
 * GET    /api/service                       → ServiceStatus    (version, machine, addresses, working, busy)
 * GET    /api/news                          → News[]           (what waits for the person's OK, and what assistants wrote to them by themselves; oldest first)
 * PATCH  /api/service          { startsAtLogin: boolean } → ServiceStatus
 * POST   /api/service/stop     { computer: boolean } → { ok: true }  (igor answers, then stops; `computer`: its VM too)
 * POST   /api/service/sign-in-link          → { url }          (opens igor signed in, in a browser on its own machine;
 *                                                               works once, within a minute; 403 from elsewhere)
 * POST   /api/service/open-browser          → { ok: true }     (igor's machine opens its browser; 403 from elsewhere)
 * GET    /api/service/command               → CommandStatus | null  (the `igor` command; null from source)
 * POST   /api/service/command               → CommandStatus    (puts it where terminals look; 409 when something else is there)
 * GET    /api/web-access                    → WebAccess
 * PUT    /api/web-access       RemoteAccess → WebAccess        (all empty = off; 400 { error } in plain words)
 * POST   /api/web-access/check              → WebAccessCheck[] (asks the saved addresses, from here)
 * GET    /api/profile                       → OwnerProfile | null
 * PUT    /api/profile            OwnerProfileInput → OwnerProfile
 * PUT    /api/profile/timezone   { timezone: string } → { timezone: string }  (works before there's a name: first run)
 * GET    /api/agents                        → Agent[]          (drafts included, `setup: true`; the web filters)
 * POST   /api/agents             CreateAgentRequest → Agent (201)  (CreateDraftInput: draft + greeting run)
 * GET    /api/agents/:id                    → AgentDetail
 * PATCH  /api/agents/:id         UpdateAgentInput → AgentDetail
 *                                   (each manual change of name/description/avatar/instructions/brain/model/
 *                                    connectors/Matrix is told to the assistant at its next turn;
 *                                    `setup: false` finishes setup; `matrixBotId: null` detaches)
 * DELETE /api/agents/:id                    → { ok: true }    (also how a draft is discarded)
 * POST   /api/agents/:id/greet              → { started: boolean } (a draft that hasn't said anything yet
 *                                   greets you, if its brain is ready; 409 after setup. The server also
 *                                   does this by itself whenever a brain turns ready.)
 * GET    /api/agents/:id/avatars            → AgentAvatarOption[] (newest first, ≤ 12; incl. SVGs it drew)
 * GET    /api/agents/:id/tasks              → Thread[]            (background task threads, newest first)
 * GET    /api/agents/:id/schedules          → Schedule[]
 * GET    /api/agents/:id/watches            → Watch[]
 * GET    /api/agents/:id/todos              → Todo[]
 * DELETE /api/schedules/:id                 → { ok: true }
 * DELETE /api/watches/:id                   → { ok: true }
 * PATCH  /api/todos/:id          { done: boolean } → Todo
 *
 * GET    /api/threads/:id                   → Thread
 * GET    /api/threads/:id/messages?before=<iso>&limit=<n> → MessagesPage (oldest→newest)
 * GET    /api/threads/:id/stream?after=<seq>  → text/event-stream of ThreadEvent (id: seq, event: message)
 * POST   /api/threads/:id/messages  PostMessageInput → Message
 * POST   /api/threads/:id/interrupt         → { ok: true }
 *
 * POST   /api/files                 multipart (file) → UploadedFile
 * GET    /api/files/:id                     → bytes (Content-Type from file)
 * GET    /api/voice-notes                   → VoiceNotes
 * PUT    /api/voice-notes      { key }      → VoiceNotes       (a Groq key, tried first; empty = off; it is never sent back)
 * POST   /api/transcribe            multipart (file: audio) → { text: string }
 *
 * GET    /api/approvals?agentId=<id>        → Approval[] (pending)
 * POST   /api/approvals/:id         { approved: boolean } → Approval
 *
 * GET    /api/connectors                    → ConnectorInfo[] (built-ins, then the owner's own by creation time)
 * GET    /api/connectors/:id                → ConnectorDetail
 * PATCH  /api/connectors/:id        { enabled?, name?, description?, transport?: CustomTransport } → ConnectorDetail
 *                                   (name/description/transport: custom only; env/header value null = keep)
 * PUT    /api/connectors/:id/settings  { values: Record<string, string | null> } → ConnectorDetail
 *                                   (built-ins; null/absent = keep, "" = clear; unknown keys → 400)
 * PUT    /api/connectors/:id/tools/:tool  { policy: ToolPolicy } → ConnectorDetail
 * POST   /api/connectors            NewConnector → ConnectorDetail (201; saved even if it can't connect yet)
 * POST   /api/connectors/test       NewConnector | { id, transport } → ConnectorTestResult
 * DELETE /api/connectors/:id                → { ok: true } (custom only; also leaves every agent)
 * POST   /api/connectors/:id/check          → ConnectorInfo
 * POST   /api/connectors/:id/install        → ConnectorDetail (starts the one-time download of its helper; `install` shows progress)
 * POST   /api/connectors/:id/connect        → ConnectorDetail (asks in the app itself, on igor's machine; `connect` shows where it stands)
 * DELETE /api/connectors/:id/connect        → ConnectorDetail (stops waiting for the answer)
 *
 * GET    /api/brains                        → BrainStatus[]
 * GET    /api/brains/claude/login           → ClaudeLogin | null    (the sign-in in progress, if any)
 * POST   /api/brains/claude/login           → ClaudeLogin           (runs `claude setup-token` in the computer,
 *                                                                    returns its link; 409 if signed in)
 * POST   /api/brains/claude/login/code { code: string } → BrainStatus (types the code; the token is saved
 *                                                                    on the Mac and never returned)
 * DELETE /api/brains/claude/login           → { ok: true }          (cancels the sign-in in progress)
 * POST   /api/brains/claude/logout          → BrainStatus           (forgets the saved token)
 * GET    /api/brains/chatgpt/login          → ChatGptLogin | null   (the sign-in in progress, if any)
 * POST   /api/brains/chatgpt/login          → ChatGptLogin          (starts a device sign-in, or returns
 *                                                                    the one in progress; 409 if signed in)
 *
 * GET    /api/matrix/accounts               → MatrixAccount[]
 * POST   /api/matrix/accounts  AddMatrixAccountInput → MatrixAccount (201; signs in, sets up encryption like
 *                                   existing channels, stores the session — never the password;
 *                                   400 { error } in plain words for a bad login/unreachable homeserver;
 *                                   409 when that Matrix account is already added)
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
 * POST   /api/computer/extras/bake  { kind: InstalledExtra['kind']; name: string } → BakeResult
 *                                             (403 when the checkout isn't writable; 400 for a loose binary)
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
 * GET    /api/memory?agentId=<id>           → MemoryFile[]  (shared + that agent's)
 * GET    /api/memory/file?path=<path>       → { path: string; content: string }
 * PUT    /api/memory/file           { path: string; content: string } → MemoryFile
 * DELETE /api/memory/file?path=<path>       → { ok: true }
 *
 * GET    /api/events                        → text/event-stream of AppEvent (global "something changed")
 * GET    /avatars/:file                     → image  (SVGs: CSP "default-src 'none'; style-src 'unsafe-inline';
 *                                             img-src data:; sandbox", X-Content-Type-Options: nosniff)
 * /computer/*                               → live view (proxied to the computer, HTTP + WebSocket)
 */
/**
 * Assistant tools added for self-setup (origin igor, effect 'write', no approval). Names for tool labels:
 *   update_profile      { name?, description?, avatar?: { svg } | { file } | null }
 *   update_instructions { instructions }                  (its full AGENTS.md, ≤ 20k chars)
 *   set_owner_profile   { name?, timezone?, about? }      (writes OwnerProfile; publishes profile.changed)
 *   finish_setup        {}                                (setup only: sets Agent.setupReady; never navigates)
 *   show_action         { action, target?, title, note? } (an ActionPart in the reply + igor.action event;
 *                                                          the web shows the card, not the tool step)
 * Changes made by these tools publish `agents.changed` (and set Agent.selfEditedAt for profile/instructions).
 *
 * Web routes: /new (pick a brain → POST draft) and /new/<agentId> (the split-view setup of that draft;
 * reload-safe); Done → PATCH { setup: false } → /a/<slug>. The index goes to /welcome
 * when there are no assistants, which leads to /new. /a/<previous slug> redirects to /a/<slug>.
 */

/**
 * A ChatGPT device sign-in in progress (`codex login --device-auth`): open `url`, enter `code`.
 * When it completes, the ChatGPT brain turns ready and a `brains.changed` app event is sent.
 */
export interface ChatGptLogin {
  /** where to enter the code, e.g. https://auth.openai.com/codex/device */
  url: string
  /** one-time code, e.g. "ABCD-EFGH" */
  code: string
  /** ISO time when the code stops working */
  expiresAt: string
}

/** A Claude sign-in waiting for the owner: open the link, sign in, paste the code shown back. */
export interface ClaudeLogin {
  /** the claude.ai sign-in page */
  url: string
  /** ISO time when this sign-in stops waiting */
  expiresAt: string
}

/** POST /api/computer/extras/bake */
export interface BakeResult {
  /** e.g. "computer/packages/apt.txt" */
  file: string
  /** the line added (or already there) */
  line: string
  /** plain words: what happens next ("The computer image will rebuild on this Mac with it…") */
  note: string
}

export interface AgentDetail {
  agent: Agent
  instructions: string
  matrix: { botUserId: string; roomId: string | null; state: 'connected' | 'error' | 'off'; detail: string | null } | null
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
  SetupState,
  Takeover,
  Thread,
  Todo,
  Watch,
}

/** WebSocket path of the Computer page's terminal (same origin) */
export const TERMINAL_PATH = '/api/computer/terminal'
/** largest upload into the Files tree, per file */
export const FILE_UPLOAD_MAX_BYTES = 25 * 1024 * 1024
/** largest text file the Files viewer opens (and saves) */
export const FILE_TEXT_MAX_BYTES = 2 * 1024 * 1024
