// What an assistant's message shows, in order: steps folded together, text, files, cards.
import { isHiddenTool } from '@shared/thread-reducer'
import type { ActionPart, MessagePart } from '@shared/types'

/** steps: tool calls, thinking, and a private turn's own note */
export type StepPart = Extract<MessagePart, { type: 'tool' } | { type: 'thinking' }> | { type: 'text'; text: string; private: true }

type Block =
  | { kind: 'steps'; parts: StepPart[]; key: string }
  | { kind: 'text'; text: string; key: string }
  | { kind: 'files'; parts: Extract<MessagePart, { type: 'file' }>[]; key: string }
  | { kind: 'action'; part: ActionPart; key: string }

/**
 * Contiguous tools/thinking fold into one steps block; text and files stay in order. Action cards go
 * last, under the reply that mentions them (as on Matrix), wherever in the run the tool was called.
 */
export function toBlocks(parts: MessagePart[]): Block[] {
  const blocks: Block[] = []
  const cards: Block[] = []
  parts.forEach((p, i) => {
    const last = blocks[blocks.length - 1]
    // show_action shows as its card, not as a step
    if (p.type === 'tool' && isHiddenTool(p.name)) return
    if (p.type === 'action') cards.push({ kind: 'action', part: p, key: `a${i}` })
    else if (p.type === 'tool' || p.type === 'thinking' || (p.type === 'text' && p.private)) {
      if (p.type === 'text' && !p.text.trim()) return
      const step: StepPart = p.type === 'text' ? { type: 'text', text: p.text, private: true } : p
      if (last?.kind === 'steps') last.parts.push(step)
      else blocks.push({ kind: 'steps', parts: [step], key: `s${i}` })
    } else if (p.type === 'text') {
      if (!p.text.trim()) return
      if (last?.kind === 'text') last.text += `\n\n${p.text}`
      else blocks.push({ kind: 'text', text: p.text, key: `t${i}` })
    } else if (p.type === 'file') {
      if (last?.kind === 'files') last.parts.push(p)
      else blocks.push({ kind: 'files', parts: [p], key: `f${i}` })
    }
  })
  return [...blocks, ...cards]
}
