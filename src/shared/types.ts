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
  /**
   * true while the assistant is being set up (a draft made at /new). Drafts may have an empty name
   * (show "New assistant"), are listed by GET /api/agents (the sidebar shows them as "Finish setting
   * up") but are never offered on Matrix, to schedules/watches or as delegate targets until done.
   */
  setup: boolean
  /** setup only: the assistant called finish_setup (the basics are in place); the UI shows "All set" */
  setupReady: boolean
  /**
   * ISO time the assistant last changed its own profile or instructions (update_profile /
   * update_instructions), or null. The web compares it with when the owner last opened the profile
   * panel to show the "changed since you looked" dot. Owner edits never touch it.
   */
  selfEditedAt: string | null
  /** slugs this assistant had before renames (the slug follows the name); /a/<old> redirects to /a/<slug> */
  previousSlugs: string[]
}

export interface AgentFiles {
  /** role + personality, markdown (agents/<slug>/AGENTS.md) */
  instructions: string
}

export type ThreadKind = 'main' | 'task'
export type ThreadStatus = 'idle' | 'running' | 'error'

export interface Thread {
  id: string
  agentId: string
  kind: ThreadKind
  title: string
  parentThreadId: string | null
  status: ThreadStatus
  createdAt: string
  updatedAt: string
}

export type MessageRole = 'user' | 'assistant' | 'system'
export type MessageSource = 'web' | 'matrix' | 'schedule' | 'watch' | 'agent' | 'system' | 'takeover'

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'file'; fileId: string; name: string; mime: string; size: number }
  /** an emoji the agent put on this (user) message */
  | { type: 'reaction'; emoji: string }
  | {
      type: 'tool'
      toolCallId: string
      name: string
      /** JSON-encoded arguments */
      args: string
      /** short human summary of the result, or the error */
      result?: string
      status: 'running' | 'done' | 'error' | 'denied'
    }
  /** a card the agent put in its reply (show_action): one button that navigates inside the app */
  | ActionPart

/** What an action card's button opens. Cards only navigate (or open a dialog); they never change anything. */
export const ACTION_KINDS = [
  'open_connector',
  'add_connector',
  'connect_matrix',
  'sign_in_brain',
  'open_settings',
  'open_assistant_settings',
  'open_computer',
] as const
export type ActionKind = (typeof ACTION_KINDS)[number]

export interface ActionPart {
  type: 'action'
  action: ActionKind
  /** open_connector: a connector id; sign_in_brain: a BrainId; otherwise absent. Validated by the server. */
  target?: string
  /** the card's title, ≤ 60 chars ("Connect your calendar") */
  title: string
  /** one short line under the title, ≤ 160 chars */
  note?: string
}

/**
 * In-app path an action card opens (relative; Matrix prefixes settings.publicUrl). `agentSlug` is the
 * agent that posted the card. Web conventions: /settings#brains and /settings#matrix scroll to those
 * sections; /connectors?add=1 opens the "add a connector" dialog; while an agent is still in setup,
 * open_assistant_settings opens its profile panel instead of navigating.
 */
export function actionPath(part: Pick<ActionPart, 'action' | 'target'>, agentSlug: string): string {
  switch (part.action) {
    case 'open_connector':
      return part.target ? `/connectors/${encodeURIComponent(part.target)}` : '/connectors'
    case 'add_connector':
      return '/connectors?add=1'
    case 'connect_matrix':
      return '/settings#matrix'
    case 'sign_in_brain':
      return '/settings#brains'
    case 'open_settings':
      return '/settings'
    case 'open_assistant_settings':
      return `/a/${encodeURIComponent(agentSlug)}/settings`
    case 'open_computer':
      return '/computer'
  }
}

export interface Message {
  id: string
  threadId: string
  role: MessageRole
  parts: MessagePart[]
  source: MessageSource
  runId: string | null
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
  status: 'pending' | 'approved' | 'denied' | 'expired'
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
  /** lucide icon name */
  icon: string
  state: ConnectorState
  /** human explanation when not ready, e.g. "Proton Mail Bridge isn't running" */
  stateDetail: string | null
  /** what an agent can do with it, plain words */
  capabilities: string[]
  toolCount: number
  /** added by the owner (an MCP server they pointed igor at); can be edited and removed */
  custom: boolean
  /** has owner-editable settings (built-ins with settings fields, and every custom connector) */
  configurable: boolean
  /** needs an open-source helper downloaded once (the Set up button); absent means no */
  installable?: boolean
  /** where that download stands; only for installable connectors */
  install?: ConnectorInstall
}

/** The one-time download of a connector's helper (POST /api/connectors/:id/install starts it). */
export interface ConnectorInstall {
  state: 'needed' | 'installing' | 'installed' | 'failed'
  /** what it's doing right now, while installing ("Installing its packages") */
  step: string | null
  /** why the last try failed, in plain words */
  error: string | null
}

/** One owner-editable setting of a built-in connector (stored in ~/.igor/connectors/<id>/config.json). */
export interface ConnectorSettingField {
  key: string
  label: string
  /** secret: write-only (the server never sends the value back); multiline: a textarea (e.g. a certificate) */
  kind: 'text' | 'secret' | 'number' | 'multiline'
  placeholder?: string
  /** one short plain-language hint under the field */
  help?: string
  required?: boolean
  /** current value; always null for secrets */
  value: string | null
  /** true when a value is saved (lets the UI say "saved" for secrets) */
  isSet: boolean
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
  | { kind: 'url'; url: string; headers: Record<string, string | null> }

export interface ConnectorDetail extends ConnectorInfo {
  /** built-in settings fields (empty for custom connectors and built-ins with nothing to edit) */
  settings: ConnectorSettingField[]
  /** plain-language "how to connect this" when it needs something outside igor (e.g. a sign-in on the Mac) */
  setupHint: string | null
  tools: ConnectorTool[]
  /** false until igor has seen the tool list once (MCP connectors learn it on first start) */
  toolsKnown: boolean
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
}

export interface BrainStatus {
  id: BrainId
  name: string
  state: 'ready' | 'signed_out' | 'unavailable' | 'rate_limited'
  detail: string | null
  models: { id: string; name: string }[]
  defaultModel: string
}

export interface Schedule {
  id: string
  agentId: string
  /** what the agent should do when it fires, self-contained */
  task: string
  /** ISO time for one-off, or cron expression for recurring */
  when: string
  recurring: boolean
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
  status: 'active' | 'fired' | 'expired' | 'cancelled'
  createdAt: string
}

export interface Todo {
  id: string
  agentId: string
  text: string
  due: string | null
  done: boolean
  createdAt: string
  doneAt: string | null
}

export interface ComputerStatus {
  state: 'running' | 'starting' | 'stopped' | 'unavailable'
  detail: string | null
  /** URL of the live view (iframe src); absolute (settings computer.viewOrigin) when served through the tunnel */
  viewUrl: string
  takeover: Takeover | null
  /** the computer's image: in use, wanted, being fetched/tested, rollback */
  image?: ComputerImageStatus
  /** the Linux VM: settings that differ from what igor wants (applying them restarts the VM) */
  vm?: { restartNeeded: boolean; changes: string[] }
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
  size: number
  updatedAt: string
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
}

export interface SetupState {
  /** true once at least one finished (non-draft) agent exists; false sends the index to /new */
  hasAgents: boolean
  /** the owner's profile, or null until onboarding saved a name */
  owner: OwnerProfile | null
  /** the owner's timezone (IANA), saved even before they have a name (first run: the browser's) */
  timezone: string
  brains: BrainStatus[]
  connectors: ConnectorInfo[]
  /** Matrix bot accounts available to attach to an agent (inUseBy: the agent's name, or null) */
  matrixBots: { id: string; userId: string; inUseBy: string | null }[]
}

/** A Matrix account the owner added for their assistants (one assistant per account). */
export interface MatrixAccount {
  /** channel id (what UpdateAgentInput.matrixBotId takes) */
  id: string
  /** e.g. "@my-helper:matrix.org" */
  userId: string
  /** e.g. "https://matrix-client.matrix.org" */
  homeserver: string
  /** the assistant using it, or null (attached to a draft, it only goes live once setup is done) */
  agentId: string | null
  /** that assistant's name, or null */
  inUseBy: string | null
  state: 'connected' | 'error' | 'off'
  /** plain-language problem when not connected ("Add your Matrix ID in Settings first") */
  detail: string | null
}

/** Names of igor CUSTOM AG-UI events */
export const IgorEvent = {
  userMessage: 'igor.user_message',
  message: 'igor.message',
  approval: 'igor.approval',
  run: 'igor.run',
  activity: 'igor.activity',
  takeover: 'igor.takeover',
  /** { messageId, emoji, runId }: the agent reacted to one of the owner's messages */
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
