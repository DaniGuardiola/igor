#!/usr/bin/env node
// A stand-in for `codex exec --experimental-json` used by chatgpt.test.ts. It reads the prompt from
// stdin, calls igor's tools through the MCP bridge URL the adapter configured (like real Codex), and
// prints Codex JSONL thread events. Behaviour is chosen by words in the prompt:
//   "echo"   → call the echo tool with "hi" and report its result
//   "sleep"  → hang for 60 s (interrupt tests); "nap" → 1.5 s (steer tests)
//   "env"    → report what it can see (CODEX_HOME, API keys, instructions file, resume id)
//   "model"  → ask igor's model relay, like every turn of the real one, and report what it says
//   "blink"  → lose the connection once and find it again
// A thread id that starts with "gone" can't be resumed.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
const configs = {}
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--config') {
    const [k, ...v] = args[i + 1].split('=')
    configs[k] = v.join('=')
    i++
  }
}
const resumeIdx = args.indexOf('resume')
const resume = resumeIdx >= 0 ? args[resumeIdx + 1] : null
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\n')

let prompt = ''
for await (const chunk of process.stdin) prompt += chunk

if (resume?.startsWith('gone')) {
  console.error(`Reading prompt from stdin...\nError: thread/resume: thread/resume failed: no rollout found for thread id ${resume} (code -32600)`)
  process.exit(1)
}
const threadId = resume ?? randomUUID()
if (!resume) out({ type: 'thread.started', thread_id: threadId })
out({ type: 'turn.started' })

if (/blink/.test(prompt)) out({ type: 'error', message: 'Reconnecting... 1/5 (stream disconnected before completion: stream closed before response.completed)' })

if (/sleep/.test(prompt)) {
  await new Promise((r) => setTimeout(r, 60_000))
}
if (/nap/.test(prompt)) {
  await new Promise((r) => setTimeout(r, 1500))
}

let text = ''
if (/model/.test(prompt)) {
  const provider = configs[`model_providers.${JSON.parse(configs.model_provider)}`]
  const of = (k) => JSON.parse(provider.match(new RegExp(`\\b${k}=("[^"]*")`))[1])
  const res = await fetch(`${of('base_url').replace('//host.lima.internal:', '//127.0.0.1:')}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env[of('env_key')]}` },
    body: JSON.stringify({ model: args[args.indexOf('--model') + 1], store: false, stream: true }),
  })
  const body = await res.text()
  if (!res.ok) {
    // what the real one makes of it: the code is gone
    out({ type: 'turn.failed', error: { message: res.status === 400 ? body : `exceeded retry limit, last status: ${res.status}` } })
    process.exit(1)
  }
  text += body.match(/"delta":"([^"]*)"/)[1]
}
if (/echo/.test(prompt)) {
  // in the computer, host.lima.internal is Colima's forwarder to the Mac's loopback; here it is the loopback
  const url = JSON.parse(configs['mcp_servers.tanstack.url']).replace('//host.lima.internal:', '//127.0.0.1:')
  // the bearer comes by env var name (igor keeps it out of argv), or as a header override
  const byEnv = configs['mcp_servers.tanstack.bearer_token_env_var']
  const auth = byEnv ? `Bearer ${process.env[JSON.parse(byEnv)]}` : configs['mcp_servers.tanstack.http_headers'].match(/"Authorization" = "([^"]+)"/)[1]
  const call = async (body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth, 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify(body),
    })
    const raw = await res.text()
    const line = raw.split('\n').find((l) => l.startsWith('data: '))
    return JSON.parse(line ? line.slice(6) : raw)
  }
  await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-codex', version: '0' } } })
  const item = { id: 'item_1', type: 'mcp_tool_call', server: 'tanstack', tool: 'echo', arguments: { text: 'hi' }, status: 'in_progress' }
  out({ type: 'item.started', item })
  const r = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } })
  out({ type: 'item.completed', item: { ...item, status: r.result?.isError ? 'failed' : 'completed', result: { content: r.result?.content ?? [] } } })
  text += `4. Tool said: ${(r.result?.content ?? []).map((c) => c.text).join('')}`
}

if (/env/.test(prompt)) {
  let instructions = ''
  try {
    instructions = readFileSync(JSON.parse(configs.model_instructions_file), 'utf8').split('\n')[0]
  } catch {}
  text += JSON.stringify({
    codexHome: process.env.CODEX_HOME ?? null,
    openaiKey: process.env.OPENAI_API_KEY ?? null,
    originator: process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE ?? null,
    relayKey: process.env.IGOR_CHATGPT_KEY ?? null,
    provider: configs['model_providers.igor_chatgpt'] ?? null,
    instructions,
    resume,
    shell: configs['features.shell_tool'] ?? null,
    sandbox: args[args.indexOf('--sandbox') + 1] ?? null,
    cwd: process.cwd(),
    browserSession: process.env.AGENT_BROWSER_SESSION ?? null,
    bearerInArgv: process.argv.some((a) => /Bearer/.test(a)),
    bearerEnv: configs['mcp_servers.tanstack.bearer_token_env_var'] ?? null,
    bridgeUrl: configs['mcp_servers.tanstack.url'] ? JSON.parse(configs['mcp_servers.tanstack.url']) : null,
    prompt,
  })
}

if (!text) text = `ok: ${prompt.trim().split('\n').pop()}`
out({ type: 'item.completed', item: { id: 'msg_1', type: 'agent_message', text } })
out({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } })
