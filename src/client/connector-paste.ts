// Understand what people paste to add a server of their own: a whole command line from a README
// ("API_KEY=x npx -y @foo/server"), an address with its headers, the JSON setup block most MCP READMEs show
// ({"mcpServers": {"foo": {"command": "npx", "args": [...], "env": {...}}}}), or "claude mcp add …".
import { fromNpx, npmName, npmPackage } from '@shared/npm'
import type { CustomTransport } from '@shared/types'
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
      return { error: 'That looks like a setup block from the docs, but it isn’t complete. Copy the whole block, including the { } around it.' }
    }
  }
  if (!isObj(v)) return { error: 'That setup block doesn’t describe a server.' }

  let name: string | null = null
  let server: Record<string, unknown> = v
  const wrapper = [v.mcpServers, v.servers, isObj(v.mcp) ? v.mcp.servers : undefined].find(isObj)
  const entries = Object.entries(wrapper ?? (v.command || v.url || v.serverUrl ? {} : v))
  if (wrapper || entries.length) {
    const servers = entries.filter(([, x]) => isObj(x))
    if (servers.length === 0) return { error: 'That setup block doesn’t describe a server.' }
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

/** What a paste comes down to: its name, how it runs, and which of its values are still to be filled in. */
export interface Setup {
  name: string
  transport: CustomTransport
  /** variables or headers; `before`: what the value starts with ("Bearer ") */
  missing: { key: string; before: string }[]
}

/** "<YOUR_KEY>", "your-api-key", "${TOKEN}", "xxx": what docs write where a value goes */
const PLACEHOLDER = /^(<.*>|\$\{.+\}|\$\w+|\{\{?.+\}?\}|\[.+\]|x{3,}|\*{3,}|\.{3}|…|(your|my)[-_ ].+|.*[-_]here)$/i

function keyed(pairs: [string, string][]): { values: Record<string, string>; missing: Setup['missing'] } {
  const values: Record<string, string> = {}
  const missing: Setup['missing'] = []
  for (const [key, value] of pairs) {
    const [, before, rest] = /^((?:Bearer|Token|Basic) )?([\s\S]*)$/i.exec(value.trim())!
    const there = !!rest && !PLACEHOLDER.test(rest)
    values[key] = there ? value.trim() : ''
    if (!there) missing.push({ key, before: before ?? '' })
  }
  return { values, missing }
}

const title = (s: string) => {
  const words = s.replace(/[-_.\s]+/g, ' ').trim()
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 40)
}

/** "@modelcontextprotocol/server-github@1" → "Github", "/opt/tools/mcp_notes.py" → "Notes" */
function nameOf(path: string): string {
  const last =
    npmName(path)
      .split('/')
      .pop()!
      .replace(/(:[\w.-]+|\.(m?[jt]s|py))$/, '') || path
  const words = last.split(/[-_.]+/).filter((w) => !/^(mcp|server)$/i.test(w))
  return title(words.join(' ') || last)
}

const RUNNERS = /^(npx|bunx|uvx|uv|node|bun|deno|python[\d.]*|docker|podman|pipx)$/
const NOT_IT = new Set(['run', 'exec', 'tool', 'x', 'dlx'])

/** the program, or what a runner runs */
function nameOfCommand(command: string, args: string[]): string {
  if (!RUNNERS.test(command.split('/').pop()!)) return nameOf(command)
  const words = args.filter((a) => !a.startsWith('-') && !NOT_IT.has(a))
  return nameOf(words.find((a) => /mcp/i.test(a)) ?? words[0] ?? command)
}

/** "https://mcp.notion.com/mcp" → "Notion" */
function nameOfSite(url: URL): string {
  const parts = url.hostname.split('.')
  return /^[\d.]+$|^localhost$/.test(url.hostname) ? 'Local' : title(parts.at(-2) ?? parts[0]!)
}

function setup(p: PastedSetup): Setup | { error: string } {
  if (p.kind === 'url') {
    let url: URL
    try {
      url = new URL(p.url)
      if (!/^https?:$/.test(url.protocol)) throw new Error()
    } catch {
      return { error: 'That web address should start with https://' }
    }
    const { values, missing } = keyed(p.headers)
    return { name: p.name ? title(p.name) : nameOfSite(url), transport: { kind: 'url', url: p.url, headers: values }, missing }
  }
  const { values, missing } = keyed(p.env)
  const npm = fromNpx(p.command, p.args)
  const name = p.name ? title(p.name) : nameOfCommand(p.command, p.args)
  return { name, transport: npm ? { kind: 'npm', ...npm, env: values } : { kind: 'command', command: p.command, args: p.args, env: values }, missing }
}

const ADDRESS = /^https?:\/\//i
const PAIR = /^([^:=\s]+)\s*[:=]\s*([\s\S]*)$/

/** claude mcp add [--transport http] [-e KEY=value] [--header "Name: value"] name (address | [--] command …) */
function fromMcpAdd(words: string[]): PastedSetup | { error: string } {
  const pairs: [string, string][] = []
  const rest: string[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    // from its command on, everything is the command's
    if (w === '--' || (rest.length === 2 && !ADDRESS.test(rest[1]!))) {
      rest.push(...words.slice(w === '--' ? i + 1 : i))
      break
    }
    if (!w.startsWith('-')) {
      rest.push(w)
      continue
    }
    const [flag, stuck] = w.split(/=(.*)/s) as [string, string | undefined]
    const value = stuck ?? words[++i] ?? ''
    const pair = /^(-e|--env|-H|--header)$/.test(flag) ? PAIR.exec(value) : null
    if (pair) pairs.push([pair[1]!, pair[2]!])
  }
  const [name, what, ...args] = rest
  if (!name || !what) return { error: 'There’s something missing at the end of that line.' }
  return ADDRESS.test(what) ? { kind: 'url', name, url: what, headers: pairs } : { kind: 'command', name, command: what, args, env: pairs }
}

/** Anything from a server's docs: a command, an address (its headers on the lines below), a setup block, a package. null: nothing yet. */
export function readSetup(text: string): Setup | { error: string } | null {
  const all = text
    .trim()
    .replace(/^```\w*\n([\s\S]*)```$/, '$1')
    .trim()
    .replace(/^\$ /, '')
  if (!all) return null
  const json = parseSetupJson(all)
  if (json) return 'error' in json ? json : setup(json)

  const pkg = npmPackage(all)
  if (pkg) return { name: nameOf(pkg), transport: { kind: 'npm', package: pkg, args: [], env: {} }, missing: [] }

  if (ADDRESS.test(all)) {
    const [url, ...lines] = all
      .split('\n')
      .map((l) => l.trim().replace(/^-H\s+|^["']|["']$/g, ''))
      .filter(Boolean)
    const headers = lines.map((l) => PAIR.exec(l))
    if (headers.some((h) => !h)) return { error: 'Below the address go its headers, like “Authorization: Bearer …”.' }
    return setup({ kind: 'url', name: null, url: url!, headers: headers.map((h) => [h![1]!, h![2]!]) })
  }

  const { args, error } = splitArgs(all)
  if (error) return { error }
  const add = args.findIndex((a, i) => a === 'add' && args[i - 1] === 'mcp')
  if (add > 0 && add < 3) {
    const p = fromMcpAdd(args.slice(add + 1))
    return 'error' in p ? p : setup(p)
  }
  const line = splitCommandLine(all)
  if (line && 'error' in line) return line
  return setup({ kind: 'command', name: null, command: line?.program ?? args[0]!, args: line?.args ?? [], env: line?.env ?? [] })
}

/** with what was typed for the missing ones */
export function fillIn({ transport: t, missing }: Setup, typed: Record<string, string>): CustomTransport {
  const given = Object.fromEntries(
    missing.map(({ key, before }) => {
      const v = (typed[key] ?? '').trim()
      return [key, v.toLowerCase().startsWith(before.toLowerCase()) ? v : before + v]
    }),
  )
  return t.kind === 'url' ? { ...t, headers: { ...t.headers, ...given } } : { ...t, env: { ...t.env, ...given } }
}
