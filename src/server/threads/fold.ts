// Folds a run's AG-UI events into the parts of one assistant Message.
import { add, closed, emptyTurn, fold, interject } from '@shared/fold'
import { parseArgs } from '@shared/tool-labels'
import type { ActionPart, MessagePart } from '@shared/types'
import type { AguiEvent } from '../brains/types'
import { normalizeAction } from '../tools/action'

export class RunFold {
  /** `cardsApart`: a card is a message of its own, and no part of this one */
  constructor(private cardsApart = false) {}

  private turn = emptyTurn
  error: string | null = null
  errorCode: string | null = null
  /** called when a show_action call succeeded and its card joined the message */
  onAction: ((toolCallId: string, part: ActionPart) => void) | null = null

  add(ev: AguiEvent) {
    const before = this.turn
    this.turn = fold(before, ev)
    if (ev.type === 'RUN_ERROR') {
      this.errorCode = typeof ev.code === 'string' ? ev.code : null
      this.error = String(ev.message ?? (ev.error as { message?: string } | undefined)?.message ?? 'The assistant stopped with an error.')
    }
    if (ev.type === 'TOOL_CALL_RESULT' && this.turn !== before) this.addAction(String(ev.toolCallId))
  }

  /** a show_action call that went through: its card follows it in the message */
  private addAction(id: string) {
    const call = this.turn.parts.find((p) => p.type === 'tool' && p.toolCallId === id)
    if (call?.type !== 'tool' || call.name !== 'show_action' || call.status !== 'done') return
    const part = normalizeAction(parseArgs(call.args))
    if (typeof part === 'string') return
    if (!this.cardsApart) this.turn = add(this.turn, part)
    this.onAction?.(id, part)
  }

  /** this message came now, while it was at work */
  interject(messageId: string) {
    this.turn = interject(this.turn, messageId)
  }

  /** The message parts, with unfinished tool calls closed. Empty: it did nothing. */
  result(opts: { interrupted?: boolean } = {}): MessagePart[] {
    const { parts } = this.turn
    // what came before it had done anything is before its message
    const from = parts.findIndex((p) => p.type !== 'interjection')
    return from < 0 ? [] : closed(parts.slice(from), !opts.interrupted)
  }

  call(toolCallId: string) {
    return this.turn.parts.find((p) => p.type === 'tool' && p.toolCallId === toolCallId) as Extract<MessagePart, { type: 'tool' }> | undefined
  }

  /** What the agent wrote after its last tool call: what it came to (an action card or a message of the owner's doesn't split it). */
  finalText(): string {
    const texts: string[] = []
    for (let i = this.turn.parts.length - 1; i >= 0; i--) {
      const p = this.turn.parts[i]
      if (p.type === 'tool' && p.name === 'show_action') continue
      if (p.type === 'tool') break
      if (p.type === 'text') texts.unshift(p.text)
    }
    return texts.join('\n\n').trim()
  }
}
