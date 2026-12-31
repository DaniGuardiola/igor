import type { ToolEffect, MessageSource, ToolWords } from '@shared/types'

/** JSON Schema object (draft 2020-12 subset) for tool input */
export type JsonSchema = { type: 'object'; properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown }

/** Content a tool returns. Mirrors MCP CallToolResult content. */
export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string } // base64

export interface ToolResult {
  content: ToolContent[]
  isError?: boolean
}

/** Sources that mean "a fresh message from the owner": what a turn says goes to them. (`call`: they asked for it out loud) */
export const USER_SOURCES = new Set<MessageSource>(['web', 'matrix', 'takeover', 'call'])

/** Who/what a tool call runs for. Built by the conversation actor for each run. */
export interface ToolContext {
  agentId: string
  threadId: string
  /** main thread of this agent (where send_to_user posts) */
  mainThreadId: string
  runId: string
  /** what started the run; those not in USER_SOURCES are background */
  trigger: MessageSource
  /** true when the run was started by a message from the owner in this run's thread */
  userInitiated: boolean
  signal: AbortSignal
  /** the run only waits for the owner now: another one may work meanwhile. Returns what to call when it goes on. */
  pause?(): () => void
  /** stops the clock of the call it was given to (an MCP server waits for the owner's OK, say). Returns what to call when it goes on. */
  pauseDeadline?(): () => void
  /** mark that this run delivered something to the owner (send_to_user) */
  markSent(): void
  /** short live progress line shown in the UI ("Searching mail") */
  activity(text: string): void
}

export interface ToolDef {
  /** unique, [a-z0-9_]+, e.g. "mail_query", "send_to_user" */
  name: string
  /** where it comes from: "igor" | "computer" | connector id */
  origin: string
  description: string
  inputSchema: JsonSchema
  effect: ToolEffect
  review?(args: unknown, agentId: string): 'read' | { title: string; detail: string } | undefined
  /**
   * one line describing a call for approval cards / UI ("Send an email to ana@x.com: Friday plans").
   * Optional; default is "<name>(<args>)".
   */
  describe?(args: any): string | Promise<string>
  /** how a call reads in the status line while it runs (the chat's come from ConnectorsService.words); none: `describe` */
  words?: ToolWords
  run(args: any, ctx: ToolContext): Promise<ToolResult>
  /** per-call timeout (default 120 s) */
  timeoutMs?: number
  /**
   * the owner's per-tool choice: 'ask' always asks first (whatever the agent's approval mode),
   * 'allow' never asks, unless the agent asks before everything; unset = decided by effect and mode
   */
  approval?: 'ask' | 'allow'
}

export const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] })
export const errorResult = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true })
