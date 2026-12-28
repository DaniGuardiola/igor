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
  /** a voice call: of the brain's own tools only those that look (no shell, no writing of files) */
  onlyLooks?: boolean
  /** the agent's tools (igor + connectors + computer), already filtered for this agent */
  tools: ToolDef[]
  /** called whenever the brain reports its session id (store it for resume) */
  onSessionId(id: string): void
  /** the brain reported what it has at start (Claude's init message: every tool name, the model) */
  onInit?(info: { tools: string[]; model?: string }): void
}

export interface BrainSession {
  /**
   * Run one turn. Yields AG-UI events (RUN_STARTED … RUN_FINISHED | RUN_ERROR). Tool calls are
   * executed through the tool registry with `ctx`.
   */
  send(input: BrainInput, run: { runId: string; ctx: ToolContext }): AsyncIterable<AguiEvent>
  /** add a message to the turn in progress (the owner wrote again while it was working) */
  steer(input: BrainInput): Promise<void>
  /** stop the turn in progress. Before the model was told anything, its last event says so (`unread: true`). */
  interrupt(): Promise<void>
  /** a turn is about to come: whatever can start without one does, so that it answers sooner */
  warm?(): Promise<void>
  /** free everything (process, sockets). Safe to call twice. */
  close(): Promise<void>
}

/** A sign-in on the provider's page, as igor's server sees it: one link for a browser on this machine, one for any other. */
export interface SignInProgress {
  /** comes back to this machine by itself when it's done */
  here: string
  /** for another device: what its page shows (or where it ends) is pasted into igor */
  elsewhere: string
  state: 'waiting' | 'finishing' | 'failed'
  error: string | null
  expiresAt: string
}

/** Signing a brain in from the web app. Messages it throws are for the owner. */
export interface BrainSignIn {
  /** starts one (or goes on with the one in progress); resolves when its links are there. Whoever is signed in stays until it worked. */
  start(): Promise<SignInProgress>
  /** the one in progress, or the last one if it failed and nobody started or cancelled since */
  current(): SignInProgress | null
  /** what the owner brought back from the provider's page; resolves when they're signed in. Half of it doesn't end the sign-in. */
  submit(text: string): Promise<void>
  cancel(): Promise<void>
  signOut(): Promise<void>
  /** an API key instead of a plan: tried, then kept */
  useKey?(key: string): Promise<void>
}

export interface Brain {
  id: BrainId
  status(): Promise<BrainStatus>
  open(opts: OpenSessionOptions): Promise<BrainSession>
  signIn: BrainSignIn
  /** stop background work (sign-in processes, checks); shutdown */
  stop?(): Promise<void>
}
