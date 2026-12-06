import type { ChatGptLogin, ClaudeLogin } from '@shared/api'
import type { BrainId, BrainStatus, Effort } from '@shared/types'
import type { ToolDef, ToolContext } from '../tools/types'

/** An AG-UI event object (from @tanstack/ai's StreamChunk / @ag-ui/core). Kept loose on purpose. */
export type AguiEvent = { type: string; [k: string]: unknown }

export interface BrainInput {
  /** text of the user turn (already includes the one-line header: source, time) */
  text: string
  /** absolute paths of image files to show the model (Claude supports; ChatGPT may ignore) */
  images?: { path: string; mime: string }[]
  /**
   * steer(): the message is the owner's own (web/Matrix). Other steered messages (helper results,
   * other agents, takeover notes) must not be presented to the model as his words.
   */
  fromUser?: boolean
}

export interface OpenSessionOptions {
  threadId: string
  agentId: string
  /** session id from a previous session of the same brain, to resume */
  resumeSessionId: string | null
  model: string
  effort: Effort
  systemPrompt: string
  /** the agent's tools (igor + connectors + computer), already filtered for this agent */
  tools: ToolDef[]
  /**
   * igor MCP endpoint base URL for this session, e.g. http://127.0.0.1:7420/mcp/<token>. Claude doesn't
   * use it: it gets the tools in-process over its stdio pipe.
   */
  mcpUrl: string
  /** called whenever the brain reports its session id (store it for resume) */
  onSessionId(id: string): void
  /** the brain reported what it has at start (Claude's init message: every tool name, the model) */
  onInit?(info: { tools: string[]; model?: string }): void
}

export interface BrainSession {
  /**
   * Run one turn. Yields AG-UI events (RUN_STARTED … RUN_FINISHED | RUN_ERROR). Tool calls are
   * executed through the igor MCP endpoint / tool registry with `ctx`.
   */
  send(input: BrainInput, run: { runId: string; ctx: ToolContext }): AsyncIterable<AguiEvent>
  /** add a message to the turn in progress (the owner wrote again while it was working) */
  steer(input: BrainInput): Promise<void>
  /** stop the turn in progress */
  interrupt(): Promise<void>
  /** free everything (process, sockets). Safe to call twice. */
  close(): Promise<void>
}

/** Signing a brain in from the web app (ChatGPT: Codex device sign-in). */
export interface BrainLogin {
  /** starts a sign-in, or returns the one in progress; rejects with a readable message */
  start(): Promise<ChatGptLogin>
  /** the sign-in waiting for the owner, if any */
  current(): ChatGptLogin | null
}

/** Signing a brain in with a link and a pasted code (Claude: `claude setup-token` in the computer). */
export interface CodeLogin {
  /** starts a sign-in (or returns the one in progress) and resolves with its link */
  start(): Promise<ClaudeLogin>
  current(): ClaudeLogin | null
  /** types the code the owner pasted; resolves once the sign-in is saved; rejects with a readable message */
  submit(code: string): Promise<void>
  cancel(): Promise<void>
  /** forgets the saved sign-in */
  signOut(): Promise<void>
}

export interface Brain {
  id: BrainId
  status(): Promise<BrainStatus>
  open(opts: OpenSessionOptions): Promise<BrainSession>
  login?: BrainLogin
  codeLogin?: CodeLogin
  /** stop background work (sign-in processes, checks); shutdown */
  stop?(): Promise<void>
}
