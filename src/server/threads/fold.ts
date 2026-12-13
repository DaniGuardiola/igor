// Folds a run's AG-UI events into the parts of one assistant Message.
import type { ActionPart, MessagePart, ToolWords } from '@shared/types'
import type { AguiEvent } from '../brains/types'
import { normalizeAction } from '../tools/action'

const MAX_ARGS = 20_000
const MAX_RESULT_SUMMARY = 300

type ToolPart = Extract<MessagePart, { type: 'tool' }>

/** "mcp__igor__send_to_user" → "send_to_user" */
export function cleanToolName(name: string): string {
  return String(name ?? 'tool').replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '')
}

/** Short human summary of a tool result's content (string or AG-UI content parts). */
export function summarizeResult(content: unknown): string {
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content
      .map((p: any) => (p?.type === 'text' ? String(p.text ?? '') : p?.type ? `[${p.type}]` : ''))
      .filter(Boolean)
      .join(' ')
  } else if (content != null) {
    try {
      text = JSON.stringify(content)
    } catch {
      text = String(content)
    }
  }
  // JSON envelopes: MCP-style {"content":[{"type":"text","text":"…"}]}, and the {"error":"…"} body
  // TanStack gives a failed ChatGPT tool call
  if (text.startsWith('{') && (text.includes('"content"') || text.includes('"error"'))) {
    try {
      const v = JSON.parse(text)
      if (Array.isArray(v?.content)) return summarizeResult(v.content)
      if (typeof v?.error === 'string' && Object.keys(v).length === 1) return summarizeResult(v.error)
    } catch {}
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > MAX_RESULT_SUMMARY ? text.slice(0, MAX_RESULT_SUMMARY - 1) + '…' : text
}

export { isToolDenied, isToolError } from '@shared/tool-result'
import { isToolDenied, isToolError } from '@shared/tool-result'

export class RunFold {
  private parts: MessagePart[] = []
  /** messageId of the text/thinking part currently at the end, if any */
  private lastId: string | null = null
  private tools = new Map<string, ToolPart>()
  private userMessageIds = new Set<string>()
  error: string | null = null
  /** called when a show_action call succeeded and its card joined the message */
  onAction: ((toolCallId: string, part: ActionPart) => void) | null = null

  add(ev: AguiEvent) {
    // a helper's (subagent's) steps stream live but are not part of the agent's own message
    if (ev.subagentRunId) return
    switch (ev.type) {
      case 'TEXT_MESSAGE_START':
        if (ev.role && ev.role !== 'assistant') this.userMessageIds.add(String(ev.messageId))
        return
      case 'TEXT_MESSAGE_CONTENT':
      case 'TEXT_MESSAGE_CHUNK': {
        if (ev.role && ev.role !== 'assistant') return
        const id = String(ev.messageId ?? 'text')
        if (this.userMessageIds.has(id)) return
        this.appendText('text', id, String(ev.delta ?? ''))
        return
      }
      case 'REASONING_MESSAGE_CONTENT':
      case 'REASONING_MESSAGE_CHUNK':
        this.appendText('thinking', `r:${String(ev.messageId ?? 'thinking')}`, String(ev.delta ?? ''))
        return
      case 'TOOL_CALL_START': {
        const id = String(ev.toolCallId)
        if (this.tools.has(id)) return
        const part: ToolPart = {
          type: 'tool',
          toolCallId: id,
          name: cleanToolName(String(ev.toolCallName ?? ev.toolName ?? 'tool')),
          args: '',
          status: 'running',
          ...(ev.words ? { words: ev.words as ToolWords } : {}),
        }
        this.tools.set(id, part)
        this.parts.push(part)
        this.lastId = null
        return
      }
      case 'TOOL_CALL_ARGS': {
        const t = this.tool(ev.toolCallId)
        if (t && t.args.length < MAX_ARGS) t.args += String(ev.delta ?? '')
        return
      }
      case 'TOOL_CALL_END': {
        const t = this.tool(ev.toolCallId)
        if (t && !t.args && ev.input !== undefined) {
          try {
            t.args = JSON.stringify(ev.input).slice(0, MAX_ARGS)
          } catch {}
        }
        return
      }
      case 'TOOL_CALL_RESULT': {
        let t = this.tool(ev.toolCallId)
        if (!t) {
          // result without a start (some adapters): still show it
          this.add({ type: 'TOOL_CALL_START', toolCallId: ev.toolCallId, toolCallName: (ev as any).toolName ?? 'tool' })
          t = this.tool(ev.toolCallId)
          if (!t) return
        }
        const summary = summarizeResult(ev.content)
        t.result = summary
        const wasRunning = t.status === 'running'
        if (isToolDenied(ev, summary)) t.status = 'denied'
        else if (isToolError(ev)) t.status = 'error'
        else t.status = 'done'
        if (wasRunning && t.status === 'done' && t.name === 'show_action') this.addAction(t)
        return
      }
      case 'RUN_ERROR': {
        const err = ev.error as { message?: string } | undefined
        this.error = String(ev.message ?? err?.message ?? 'The assistant stopped with an error.')
        return
      }
    }
  }

  /** a show_action call that went through: its card follows it in the message */
  private addAction(t: ToolPart) {
    let args: unknown
    try {
      args = JSON.parse(t.args || '{}')
    } catch {
      return
    }
    const part = normalizeAction(args)
    if (typeof part === 'string') return
    this.parts.push(part)
    this.lastId = null
    this.onAction?.(t.toolCallId, part)
  }

  /** the action cards in this run's message so far */
  actions(): ActionPart[] {
    return this.parts.filter((p): p is ActionPart => p.type === 'action')
  }

  /** the owner wrote this message now, while it was at work */
  interject(messageId: string) {
    this.parts.push({ type: 'interjection', messageId })
  }

  /** that message waits for the next run */
  withdraw(messageId: string) {
    this.parts = this.parts.filter((p) => p.type !== 'interjection' || p.messageId !== messageId)
  }

  private tool(id: unknown): ToolPart | null {
    return this.tools.get(String(id)) ?? null
  }

  private appendText(type: 'text' | 'thinking', id: string, delta: string) {
    if (!delta) return
    // a sentence goes on where it was, also when the owner wrote in the middle of it
    const last = this.parts.findLast((p) => p.type !== 'interjection')
    if (last && last.type === type && this.lastId === id) {
      last.text += delta
      return
    }
    this.parts.push({ type, text: delta })
    this.lastId = id
  }

  /** The message parts, with empty text dropped and unfinished tool calls closed. Empty: it did nothing. */
  result(opts: { interrupted?: boolean } = {}): MessagePart[] {
    const out: MessagePart[] = []
    for (const p of this.parts) {
      if ((p.type === 'text' || p.type === 'thinking') && !p.text.trim()) continue
      // written before it had done anything: that's before its message
      if (p.type === 'interjection' && !out.length) continue
      if (p.type === 'tool' && p.status === 'running') {
        out.push({ ...p, status: opts.interrupted ? 'error' : 'done', result: p.result ?? (opts.interrupted ? 'Stopped' : undefined) })
        continue
      }
      out.push({ ...p })
    }
    return out
  }

  /** What the agent wrote after its last tool call: the reply (an action card or a message of the owner's doesn't split it). */
  finalText(): string {
    const texts: string[] = []
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i]
      if (p.type === 'tool' && p.name === 'show_action') continue
      if (p.type === 'tool') break
      if (p.type === 'text') texts.unshift(p.text)
    }
    return texts.join('\n\n').trim()
  }

  /** true when the run called this tool (by clean name) */
  usedTool(name: string): boolean {
    return this.parts.some((p) => p.type === 'tool' && p.name === name)
  }
}
