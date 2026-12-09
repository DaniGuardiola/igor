#!/usr/bin/env node
// Stands in for a Claude Code process (stream-json on stdin and stdout) whose every turn fails for its sign-in, as 2.1.337
// tells it: also when Claude just couldn't renew a good one.
import readline from 'node:readline'
const session_id = '11111111-1111-4111-8111-111111111111'
const say = (m) => console.log(JSON.stringify({ session_id, uuid: crypto.randomUUID(), ...m }))
const text = 'Failed to authenticate. API Error: 401 OAuth token has expired'
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.type === 'control_request') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
  if (m.type !== 'user') continue
  say({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'fake', cwd: '/', apiKeySource: 'none' })
  say({ type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text }] } })
  say({ type: 'result', subtype: 'success', is_error: true, result: text, num_turns: 1, duration_ms: 1, usage: {} })
  say({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
}
