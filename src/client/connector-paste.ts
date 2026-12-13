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

/** What a paste comes down to: its name, how it runs, and what's still to be filled in. */
export interface Setup {
  name: string
  /** with a mark wherever something is missing: `fillIn` puts it there */
  transport: CustomTransport
  missing: Missing[]
}
interface Missing {
  mark: string
  label: string
  /** not to be read over a shoulder: all but folders and sites */
  isSecret: boolean
}

/** a whole variable or header that's only there to be replaced */
const PLACEHOLDER = /^(<.*>|\$\{.+\}|\$\w+|\{\{?[^{}":]+\}?\}|\[[^"]+\]|x{3,}|\*{3,}|\.{3}|…|(your|my)[-_ ].+|.*[-_]here)$/i
/** "<YOUR_KEY>", "${TOKEN}", "{api_key}", "[TOKEN]", "your-api-key", "token_here", "sk-xxxx", "sk-...", "/path/to/files": the same in the middle of something longer */
const INSIDE =
  /<[a-z][^<>]*>|\$\{[^}]+\}|\{\{[^}]+\}\}|\{[a-z_][\w -]*\}|\[[a-z][a-z0-9]*[_ -][\w -]*\]|\byour[-_][\w-]+|\b[a-z][\w-]*[-_]here\b|[\w-]*x{4,}[\w-]*|\*{4,}|[\w-]*[-_](?:\.{3}|…)|(?:~|\/absolute|\/full)?\/path\/to\/[^\s"':]*|\/Users\/(?:your)?username\b[^\s"':]*/gi
const WORDS = /^\W+|\W+$|^(<|\$\{|\{)?(your|my)[-_ ]|[-_ ]here$/gi

/** "/path/to/notes" → "Folder", "/path/to/build/index.js" → "index.js" */
const ofPath = (path: string) => /[^/]+\.\w+$/.exec(path)?.[0]

/** Takes what's only an example out of what was pasted, and says what to ask for. `env`: "${KEY}" means one of these */
function marker(env: string[] = []) {
  const missing: Missing[] = []
  const known = new Map<string, string>()
  const mark = (label: string, isSecret = true) => {
    const it = `\0${missing.length}\0`
    missing.push({ mark: it, label, isSecret })
    return it
  }
  /** `before`: the flag or the name it comes after */
  const inside = (text: string, before = '') =>
    text.replace(INSIDE, (found) => {
      if (env.some((key) => found === `\${${key}}`)) return found
      const isPath = /^~?\//.test(found)
      const label = isPath ? (ofPath(found) ?? spoken(before || 'folder')) : spoken(found.replace(WORDS, '').replace(WORDS, '')) || spoken(before) || 'Key'
      // the same one twice is asked for once, but two folders are two
      const it = (!isPath && known.get(found)) || mark(/x{4}|\.{3}|…/i.test(found) ? spoken(before) || 'Key' : label, !isPath)
      known.set(found, it)
      return it
    })
  return {
    missing,
    inside,
    pairs(pairs: [string, string][]) {
      const out: Record<string, string> = {}
      for (const [key, value] of pairs) {
        const [, how = '', rest] = /^((?:Bearer|Token|Basic) )?([\s\S]*)$/i.exec(value.trim())!
        out[key] = !rest || PLACEHOLDER.test(rest) ? how + mark(key) : inside(value.trim(), key)
      }
      return out
    },
  }
}

const title = (s: string) => {
  const words = s.replace(/[-_.\s]+/g, ' ').trim()
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 40)
}
/** "YOUR_API_KEY" and "--api-key" → "API key" */
const spoken = (s: string) => title(s.toLowerCase()).replace(/\b(api|id|url)\b/gi, (w) => w.toUpperCase())

/** "@modelcontextprotocol/server-github@1" → "Github", "@playwright/mcp" → "Playwright", "/opt/tools/mcp_notes.py" → "Notes" */
function nameOf(path: string): string {
  const last =
    npmName(path)
      .split('/')
      .pop()!
      .replace(/(:[\w.-]+|\.(m?[jt]s|py))$/, '') || path
  const words = last.split(/[-_.]+/).filter((w) => !/^(mcp|server)$/i.test(w))
  return title(words.join(' ') || /^@([^/]+)\//.exec(path)?.[1] || last)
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

/** "https://", what comes before the path, and the rest */
const partsOf = (url: string) => /^(https?:\/\/)?([^/?#]*)([\s\S]*)$/i.exec(url)!.slice(1) as [string | undefined, string, string]

function setup(p: PastedSetup): Setup | { error: string } {
  const { inside, pairs, missing } = marker(p.kind === 'command' ? p.env.map(([key]) => key) : [])
  if (p.kind === 'url') {
    const url = inside(p.url)
    for (const m of missing) m.isSecret = !partsOf(url)[1].includes(m.mark)
    try {
      const is = new URL(unmark(url.replace(/^\0/, 'https://$&'), () => 'x'))
      if (!/^https?:$/.test(is.protocol)) throw new Error()
      const site = nameOfSite(is)
      return { name: p.name ? title(p.name) : site === 'X' ? missing[0]!.label : site, transport: { kind: 'url', url, headers: pairs(p.headers) }, missing }
    } catch {
      return { error: 'That web address should start with https://' }
    }
  }
  const env = pairs(p.env)
  const command = inside(p.command, p.command.split('/').pop())
  const args = p.args.map((a, i) => inside(a, /^--?([a-z][\w-]*)/i.exec(a)?.[1] ?? /^--?([a-z][\w-]*)$/i.exec(p.args[i - 1] ?? '')?.[1]))
  const npm = fromNpx(command, args)
  const name = p.name ? title(p.name) : nameOfCommand(p.command, p.args)
  return { name, transport: npm ? { kind: 'npm', ...npm, env } : { kind: 'command', command, args, env }, missing }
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

const unmark = (text: string, by: (mark: string) => string) => text.replace(/\0\d+\0/g, by)

/** with what was typed for the missing ones, by their marks */
export function fillIn({ transport: t }: Setup, typed: Record<string, string>): CustomTransport {
  const value = (mark: string) => (typed[mark] ?? '').trim()
  // how it starts ("Bearer ", "fc-") may have been copied, too
  const put = (text: string) =>
    text.replace(/((?:Bearer|Token|Basic) |[a-z]+[-_])?(\0\d+\0)/gi, (_, start: string = '', mark: string) => {
      const v = value(mark)
      return v.toLowerCase().startsWith(start.toLowerCase()) ? v : start + v
    })
  const all = (pairs: Record<string, string | null>) => Object.fromEntries(Object.entries(pairs).map(([k, v]) => [k, put(v ?? '')]))
  if (t.kind !== 'url') return { ...t, ...(t.kind === 'command' ? { command: put(t.command) } : {}), args: t.args.map(put), env: all(t.env) }
  // where the site goes, somebody may paste its whole address
  const [scheme = '', site, rest] = partsOf(t.url)
  const bare = (v: string) => (scheme ? v.replace(/^https?:\/\//i, '') : v).replace(/\/+$/, '')
  return { ...t, url: scheme + unmark(site, (m) => bare(value(m))) + unmark(rest, (m) => encodeURIComponent(value(m))), headers: all(t.headers) }
}
