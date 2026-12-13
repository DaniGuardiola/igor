#!/usr/bin/env node
// Stands in for a Claude Code process (stream-json on stdin and stdout) whose every turn fails, as 2.1.337 tells it. For its
// sign-in: also when Claude just couldn't renew a good one. "full": because the conversation it resumes is too long; a new
// one answers with what it was told.
import readline from 'node:readline'
const session_id = '11111111-1111-4111-8111-111111111111'
const say = (m) => console.log(JSON.stringify({ session_id, uuid: crypto.randomUUID(), ...m }))
const isFull = process.argv[2] === 'full'
const [error, text] = isFull ? ['invalid_request', 'Prompt is too long'] : ['authentication_failed', 'Failed to authenticate. API Error: 401 OAuth token has expired']
const resumes = process.argv.some((a) => a.startsWith('--resume'))
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.type === 'control_request') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
  if (m.type !== 'user') continue
  say({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'fake', cwd: '/', apiKeySource: 'none' })
  const fails = !isFull || resumes
  const content = fails ? [{ type: 'text', text }] : m.message.content
  say({ type: 'assistant', parent_tool_use_id: null, ...(fails && { error }), message: { id: 'm', role: 'assistant', content } })
  say({ type: 'result', subtype: 'success', is_error: fails, result: text, num_turns: 1, duration_ms: 1, usage: {} })
  say({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
}
