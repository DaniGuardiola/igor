// What a TOOL_CALL_RESULT event says: in words, and whether it failed or was turned down.

/** enough to read, and a long chat still fits in memory */
const MAX_RESULT = 4000

/** A result in words: text as it is, or what's in its content parts. */
export function resultText(content: unknown): string {
  const text = textOf(content).trim()
  return text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}…` : text
}

function textOf(content: unknown): string {
  if (content === undefined || content === null) return ''
  if (Array.isArray(content))
    return content
      .map((p: { type?: string; text?: unknown } | null) => (p?.type === 'text' ? String(p.text ?? '') : p?.type ? `[${p.type}]` : ''))
      .filter(Boolean)
      .join('\n')
  if (typeof content !== 'string') return JSON.stringify(content)
  // in an envelope: MCP's {"content":[{"type":"text","text":"…"}]}, or the {"error":"…"} TanStack gives a failed ChatGPT call
  if (content.startsWith('{') && (content.includes('"content"') || content.includes('"error"'))) {
    try {
      const v = JSON.parse(content)
      if (Array.isArray(v?.content)) return textOf(v.content)
      if (typeof v?.error === 'string' && Object.keys(v).length === 1) return v.error
    } catch {
      /* not JSON */
    }
  }
  return content
}

/**
 * Start of the tool result a denied approval returns (tools/approvals.ts). Matched loosely so a
 * prefix the CLI adds ("<tool_use_error>", "Error: ") doesn't hide it.
 */
const DENIED_RE = /^(?:<tool_use_error>\s*)?(?:error:\s*)?(?:denied\b|not approved:)/i

/**
 * Did this TOOL_CALL_RESULT fail? Claude (translateSdkStream) sets a top-level `state: 'output-error'`,
 * ChatGPT (TanStack chat) sets `metadata.tanstack.state`; `isError` / `error` cover other adapters.
 */
export function isToolError(ev: Record<string, unknown>): boolean {
  const meta = (ev.metadata ?? {}) as Record<string, unknown>
  const tanstack = (meta.tanstack ?? {}) as Record<string, unknown>
  return ev.state === 'output-error' || tanstack.state === 'output-error' || ev.isError === true || meta.isError === true || !!meta.error || !!ev.error
}

/** Did the owner turn this call down? `result`: its resultText */
export const isToolDenied = (ev: Record<string, unknown>, result: string): boolean => !!((ev.metadata ?? {}) as Record<string, unknown>).denied || DENIED_RE.test(result)
