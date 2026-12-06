// How a TOOL_CALL_RESULT event says it failed or was turned down. Shared by the server fold
// (stored messages) and the web reducer (live turn) so both show the same status.

/**
 * Start of the tool result a denied approval returns (tools/registry.ts). Matched loosely so a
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
  return (
    ev.state === 'output-error' ||
    tanstack.state === 'output-error' ||
    ev.isError === true ||
    meta.isError === true ||
    !!meta.error ||
    !!ev.error
  )
}

/** Did the owner turn this call down? (`summary` is summarizeResult of the content) */
export function isToolDenied(ev: Record<string, unknown>, summary: string): boolean {
  const meta = (ev.metadata ?? {}) as Record<string, unknown>
  if (meta.denied || DENIED_RE.test(summary)) return true
  // a raw `{"error": "…"}` body (the web reducer passes unsummarized content)
  if (summary.trimStart().startsWith('{')) {
    try {
      const err = (JSON.parse(summary) as { error?: unknown }).error
      return typeof err === 'string' && DENIED_RE.test(err)
    } catch {
      /* not JSON */
    }
  }
  return false
}
