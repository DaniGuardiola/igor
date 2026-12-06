// Understand what people paste into the "how it runs" editor of a connector they add: a whole
// command line from a README ("API_KEY=x npx -y @foo/server"), or the JSON setup block most MCP
// READMEs show ({"mcpServers": {"foo": {"command": "npx", "args": [...], "env": {...}}}}).
import { splitArgs } from './shell-args'

export type PastedSetup =
  | { kind: 'command'; name: string | null; command: string; args: string[]; env: [string, string][] }
  | { kind: 'url'; name: string | null; url: string; headers: [string, string][] }

const ENV_ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/

/**
 * A pasted command line split the way a shell would: leading NAME=value words become environment
 * variables, then the program, then its arguments. null when it's just one word (nothing to move).
 */
export function splitCommandLine(line: string): { env: [string, string][]; program: string; args: string[] } | { error: string } | null {
  const { args, error } = splitArgs(line)
  if (error) return { error }
  const env: [string, string][] = []
  let i = 0
  // "env A=1 npx …" works in a shell too
  if (args[0] === 'env' && args.length > 2 && ENV_ASSIGN.test(args[1])) i = 1
  for (; i < args.length - 1; i++) {
    const m = ENV_ASSIGN.exec(args[i])
    if (!m) break
    env.push([m[1], m[2]])
  }
  if (i === 0 && args.length < 2) return null
  return { env, program: args[i], args: args.slice(i + 1) }
}

/** true when the text looks like a JSON setup block rather than a command */
export const looksLikeJson = (text: string) => /^\s*[{"]/.test(text) && /[{}]/.test(text)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function stringPairs(v: unknown): [string, string][] | null {
  if (v === undefined || v === null) return []
  if (!isObj(v)) return null
  const out: [string, string][] = []
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'string') out.push([k, x])
    else if (typeof x === 'number' || typeof x === 'boolean') out.push([k, String(x)])
    else return null
  }
  return out
}

/**
 * The JSON setup block from an MCP server's docs. Accepts the whole file ({"mcpServers": {...}} or
 * VS Code's {"servers": {...}}), one entry ("github": {...}), or the server object itself.
 * null: not JSON at all; { error }: JSON we can't use, said plainly.
 */
export function parseSetupJson(text: string): PastedSetup | { error: string } | null {
  if (!looksLikeJson(text)) return null
  const raw = text.trim().replace(/,\s*$/, '')
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    try {
      v = JSON.parse(`{${raw}}`) // one entry copied without the braces around it
    } catch {
      return { error: "That looks like a setup block from the docs, but it isn't complete. Copy the whole block, including the { } around it." }
    }
  }
  if (!isObj(v)) return { error: "That setup block doesn't describe a server." }

  let name: string | null = null
  let server: Record<string, unknown> = v
  const wrapper = [v.mcpServers, v.servers, isObj(v.mcp) ? v.mcp.servers : undefined].find(isObj)
  const entries = Object.entries(wrapper ?? (v.command || v.url || v.serverUrl ? {} : v))
  if (wrapper || entries.length) {
    const servers = entries.filter(([, x]) => isObj(x))
    if (servers.length === 0) return { error: "That setup block doesn't describe a server." }
    if (servers.length > 1) return { error: `That block sets up ${servers.length} servers. Add them one at a time: copy just one of them.` }
    name = servers[0][0]
    server = servers[0][1] as Record<string, unknown>
  }

  const url = typeof server.url === 'string' ? server.url : typeof server.serverUrl === 'string' ? server.serverUrl : null
  if (url) {
    const headers = stringPairs(server.headers)
    if (!headers) return { error: 'The headers in that block should be names and text values.' }
    return { kind: 'url', name, url: url.trim(), headers }
  }
  if (typeof server.command === 'string' && server.command.trim()) {
    const args = server.args ?? []
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string' || typeof a === 'number')) return { error: 'The "args" in that block should be a list of text.' }
    const env = stringPairs(server.env)
    if (!env) return { error: 'The "env" in that block should be names and text values.' }
    // some docs put the whole line in "command"
    const line = splitCommandLine(server.command)
    if (line && !('error' in line)) return { kind: 'command', name, command: line.program, args: [...line.args, ...args.map(String)], env: [...line.env, ...env] }
    return { kind: 'command', name, command: server.command.trim(), args: args.map(String), env }
  }
  return { error: 'That setup block has no "command" or "url" in it.' }
}
