// "What <name> sees" (the assistant's settings page): the system prompt and tools of its last session,
// stored per agent when a brain session opens (conversation.ts) and completed by the brain's own
// report at start (Claude's init message).
import type { AgentSeenTool, BrainId } from '@shared/types'

/** what conversation.ts stores per agent when a brain session opens (kv `agent.sees.<id>`) */
export interface StoredSees {
  systemPrompt: string
  openedAt: string
  brain: BrainId
  model: string
  /** igor's tools given to the brain */
  tools: { name: string; origin: string; effect: AgentSeenTool['effect'] }[]
  /** the brain's own report at start (Claude's init message): every tool name it sees */
  reported?: string[] | null
}
export const seesKey = (agentId: string) => `agent.sees.${agentId}`

/** "send_to_user" → "Send to user"; "mcp__igor__send_to_user" → "Send to user" */
export const toolLabel = (name: string) => {
  const base = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '')
  const words = base
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
  return words ? words[0].toUpperCase() + words.slice(1).toLowerCase() : name
}

/** the stored record → the tool list: the brain's report when there is one (native tools included), else igor's */
export function seenTools(st: StoredSees): AgentSeenTool[] {
  const byName = new Map(st.tools.map((t) => [t.name, t]))
  if (st.reported?.length) {
    return st.reported.map((name) => {
      const igor = byName.get(name) ?? byName.get(name.replace(/^mcp__[^_]+__/, ''))
      return { name, label: toolLabel(name), origin: igor?.origin ?? (name.startsWith('mcp__') ? name.split('__')[1] : 'native'), effect: igor?.effect ?? null }
    })
  }
  return st.tools.map((t) => ({ name: t.name, label: toolLabel(t.name), origin: t.origin, effect: t.effect }))
}

/** token-shaped strings never reach the page (the prompt shouldn't hold any; this is a backstop) */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk-ant-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, '$1…')
    .replace(/\b(sk-(?:proj-)?[A-Za-z0-9]{6})[A-Za-z0-9_-]{20,}/g, '$1…')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{4})[A-Za-z0-9]{20,}/g, '$1…')
    .replace(/\b(xox[abposr]-[A-Za-z0-9]{4})[A-Za-z0-9-]{10,}/g, '$1…')
    .replace(/\b(AKIA[A-Z0-9]{4})[A-Z0-9]{12}\b/g, '$1…')
    .replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '$1 … $2')
}
