// Connectors the owner adds: any MCP server, either an npm package or a command run on this Mac (stdio),
// or an address (Streamable HTTP). Name and description live in sqlite (custom_connector); how it runs, secrets
// included, lives in ~/.igor/connectors/<id>/connector.json (0600) and never leaves the server with
// its env/header values. Only the owner's API creates or changes them: a command connector runs
// code on the Mac, so no agent-facing tool may reach this module's write side.
import fs from 'node:fs'
import path from 'node:path'
import { npmPackage } from '@shared/npm'
import type { CustomTransport } from '@shared/types'
import { HOME } from '../config'
import { getDb } from '../db'
import { CATALOG } from './catalog'
import { broken, connectorDir, ConnectorInputError, expandHome, explainNpm, ready, writePrivateJson, type ConnectorDef, type Health } from './common'
import type { McpLaunch } from './mcp-client'
import { childEnv, resolveBin } from './proc'

/** A transport as saved: every env/header value is a string. */
export type SavedTransport =
  | { kind: 'command'; command: string; args: string[]; env: Record<string, string> }
  | { kind: 'npm'; package: string; args: string[]; env: Record<string, string> }
  | { kind: 'url'; url: string; headers: Record<string, string> }

export interface CustomRow {
  id: string
  name: string
  description: string
  icon: string
  created_at: string
}

export const LIMITS = {
  name: 60,
  description: 300,
  command: 500,
  args: 50,
  arg: 2000,
  entries: 50,
  value: 8000,
  url: 2000,
  id: 24,
}

/**
 * Ids are [a-z][a-z0-9]* (no "_"), so `<id>_<tool>` can't be confused with another connector's
 * tools; they also must not be a built-in id, a tool origin, or the first word of igor's own tool
 * names (send_to_user, todo_add, …), and not a word the API uses after /connectors/.
 */
export const ID_RE = /^[a-z][a-z0-9]{0,23}$/
const RESERVED = new Set([
  'igor',
  'scheduler',
  'computer',
  'matrix',
  'connector',
  'connectors',
  'mcp',
  'api',
  'test',
  'new',
  'check',
  'settings',
  'tools',
  'ask',
  'cancel',
  'delegate',
  'forget',
  'list',
  'react',
  'recall',
  'remember',
  'schedule',
  'send',
  'todo',
  'watch',
  'system',
  'user',
  'agent',
])
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
/** an HTTP header name: the RFC 9110 token characters (the web form checks the same set) */
const HEADER_KEY = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** "My Notes" → "mynotes"; "Notes" twice → "notes", "notes2". `taken` says whether an id is already used. */
export function slugId(name: string, taken: (id: string) => boolean): string {
  let base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
  if (!base) base = 'custom'
  if (!/^[a-z]/.test(base)) base = `c${base}`
  base = base.slice(0, LIMITS.id)
  const unusable = (id: string) => RESERVED.has(id) || CATALOG.some((d) => d.id === id) || taken(id)
  if (!unusable(base)) return base
  for (let n = 2; ; n++) {
    const suffix = String(n)
    const id = base.slice(0, LIMITS.id - suffix.length) + suffix
    if (!unusable(id)) return id
  }
}

export function checkName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!n) throw new ConnectorInputError('Give the connector a name.')
  if (n.length > LIMITS.name) throw new ConnectorInputError(`The name can be up to ${LIMITS.name} characters.`)
  return n
}

export function checkDescription(d: unknown): string {
  const s = typeof d === 'string' ? d.trim() : ''
  if (s.length > LIMITS.description) throw new ConnectorInputError(`The description can be up to ${LIMITS.description} characters.`)
  return s
}

function entries(
  input: Record<string, string | null> | undefined,
  saved: Record<string, string> | undefined,
  what: { plural: string; keyRe: RegExp; badKey: (k: string) => string; badValue: (k: string, v: string) => string | null },
): Record<string, string> {
  const list = Object.entries(input ?? {})
  if (list.length > LIMITS.entries) throw new ConnectorInputError(`You can add up to ${LIMITS.entries} ${what.plural}.`)
  const out: Record<string, string> = {}
  for (const [k, v] of list) {
    if (!what.keyRe.test(k)) throw new ConnectorInputError(what.badKey(k))
    let value: string
    if (v === null || v === undefined) {
      const keep = saved?.[k]
      if (keep === undefined) throw new ConnectorInputError(`Enter a value for ${k}.`)
      value = keep
    } else if (typeof v !== 'string') {
      throw new ConnectorInputError(`The value of ${k} should be text.`)
    } else value = v
    if (value.length > LIMITS.value) throw new ConnectorInputError(`The value of ${k} can be up to ${LIMITS.value} characters.`)
    const bad = what.badValue(k, value)
    if (bad) throw new ConnectorInputError(bad)
    out[k] = value
  }
  return out
}

function checkArgs(args: string[] = []): string[] {
  if (!Array.isArray(args)) throw new ConnectorInputError('The arguments should be a list.')
  if (args.length > LIMITS.args) throw new ConnectorInputError(`You can add up to ${LIMITS.args} arguments.`)
  for (const a of args) {
    if (typeof a !== 'string') throw new ConnectorInputError('Each argument should be text.')
    if (a.length > LIMITS.arg) throw new ConnectorInputError(`Each argument can be up to ${LIMITS.arg} characters.`)
    if (a.includes('\0')) throw new ConnectorInputError("An argument can't contain that character.")
  }
  return [...args]
}

const checkEnv = (env: Record<string, string | null> | undefined, saved: SavedTransport | null) =>
  entries(env, saved && saved.kind !== 'url' ? saved.env : undefined, {
    plural: 'environment variables',
    keyRe: ENV_KEY,
    badKey: (k) => `"${k}" can't be used as an environment variable name: use letters, digits and _, not starting with a digit.`,
    badValue: (k, v) => (v.includes('\0') ? `The value of ${k} can't contain that character.` : null),
  })

/**
 * Validate a transport from the owner and fill null env/header values from the saved transport
 * (null = keep the saved value; keys left out are dropped). Throws ConnectorInputError.
 */
export function resolveTransport(input: CustomTransport, saved: SavedTransport | null): SavedTransport {
  if (!input || typeof input !== 'object') throw new ConnectorInputError('Choose how the connector runs: an npm package, a command or an address.')
  if (input.kind === 'npm') {
    const pkg = npmPackage(typeof input.package === 'string' ? input.package : '')
    if (!pkg) throw new ConnectorInputError('Enter the name of an npm package, like @modelcontextprotocol/server-everything.')
    return { kind: 'npm', package: pkg, args: checkArgs(input.args), env: checkEnv(input.env, saved) }
  }
  if (input.kind === 'command') {
    const command = typeof input.command === 'string' ? input.command.trim() : ''
    if (!command) throw new ConnectorInputError('Enter the command to run.')
    if (command.length > LIMITS.command) throw new ConnectorInputError(`The command can be up to ${LIMITS.command} characters.`)
    if (command.includes('\0')) throw new ConnectorInputError("The command can't contain that character.")
    return { kind: 'command', command, args: checkArgs(input.args), env: checkEnv(input.env, saved) }
  }
  if (input.kind === 'url') {
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    if (!url) throw new ConnectorInputError('Enter the address of the connector.')
    if (url.length > LIMITS.url) throw new ConnectorInputError(`The address can be up to ${LIMITS.url} characters.`)
    let u: URL
    try {
      u = new URL(url)
    } catch {
      throw new ConnectorInputError('The address should start with https:// (or http://).')
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ConnectorInputError('The address should start with https:// (or http://).')
    if (u.username || u.password) throw new ConnectorInputError('Put sign-in details in a header instead of the address.')
    const headers = entries(input.headers, saved?.kind === 'url' ? saved.headers : undefined, {
      plural: 'headers',
      keyRe: HEADER_KEY,
      badKey: (k) => `"${k}" can't be used as a header name: use letters, digits, - or _, and no spaces.`,
      badValue: (k, v) => (/[\r\n\0]/.test(v) ? `The value of ${k} has to be on one line.` : null),
    })
    return { kind: 'url', url, headers }
  }
  throw new ConnectorInputError('Choose how the connector runs: an npm package, a command or an address.')
}

/** The transport as the API shows it: env/header keys only, values null. */
export function maskTransport(t: SavedTransport): CustomTransport {
  const mask = (r: Record<string, string>) => Object.fromEntries(Object.keys(r).map((k) => [k, null]))
  return t.kind === 'url' ? { ...t, headers: mask(t.headers) } : { ...t, args: [...t.args], env: mask(t.env) }
}

const transportFile = (id: string) => path.join(connectorDir(id), 'connector.json')

export function readTransport(id: string): SavedTransport | null {
  if (!ID_RE.test(id)) return null
  try {
    const raw = JSON.parse(fs.readFileSync(transportFile(id), 'utf8'))?.transport
    const args = Array.isArray(raw?.args) ? raw.args.map(String) : []
    if (raw?.kind === 'command' && typeof raw.command === 'string') return { kind: 'command', command: raw.command, args, env: strings(raw.env) }
    if (raw?.kind === 'npm' && typeof raw.package === 'string') return { kind: 'npm', package: raw.package, args, env: strings(raw.env) }
    if (raw?.kind === 'url' && typeof raw.url === 'string') return { kind: 'url', url: raw.url, headers: strings(raw.headers) }
  } catch {}
  return null
}

const strings = (r: unknown): Record<string, string> =>
  r && typeof r === 'object' ? Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v === 'string')) : {}

export function writeTransport(id: string, t: SavedTransport) {
  if (!ID_RE.test(id)) throw new Error(`Bad connector id "${id}".`)
  writePrivateJson(transportFile(id), { transport: t })
}

/** Remove a custom connector's folder (its transport and anything else it kept). */
export function removeFiles(id: string) {
  if (!ID_RE.test(id)) return
  fs.rmSync(connectorDir(id), { recursive: true, force: true })
}

// ── rows ──
export const listRows = (): CustomRow[] => getDb().prepare('SELECT * FROM custom_connector ORDER BY created_at, id').all() as unknown as CustomRow[]
export const getRow = (id: string): CustomRow | null => (getDb().prepare('SELECT * FROM custom_connector WHERE id = ?').get(id) as unknown as CustomRow | undefined) ?? null

// ── running ──
/** The program a command transport runs, or a human reason it can't be found. */
export function resolveCommand(command: string): { bin: string } | { error: string } {
  const c = expandHome(command.trim())
  if (c.includes('/') && !path.isAbsolute(c)) return { error: `Use the full path of the program (starting with /), or just its name: "${command}" isn't either.` }
  const bin = resolveBin(c)
  if (bin) return { bin }
  if (/\s/.test(c) && !path.isAbsolute(c))
    return { error: `Can't find a program called "${command}". Put only the program in Command and the rest in Arguments.` }
  return { error: `Can't find "${command}" on this Mac. Check it's installed, or use its full path.` }
}

/** programs that fetch the server they run */
const DOWNLOADERS = new Set(['npx', 'npm', 'pnpx', 'pnpm', 'yarn', 'bunx', 'uvx', 'uv', 'pipx', 'deno', 'docker'])
export const downloads = (t: SavedTransport) => t.kind === 'npm' || (t.kind === 'command' && DOWNLOADERS.has(path.basename(t.command)))

/** How McpConnection starts it; throws a human message when the program can't be found. */
export function launchFor(t: SavedTransport): McpLaunch {
  if (t.kind === 'url') return { transport: 'http', url: t.url, headers: { ...t.headers } }
  const [command, args, pkg] = t.kind === 'npm' ? ['npx', ['-y', t.package, ...t.args], t.package] : [t.command, t.args]
  const r = resolveCommand(command)
  if ('error' in r) throw new Error(r.error)
  return { transport: 'stdio', command: r.bin, args: [...args], env: childEnv(t.env), cwd: HOME, downloads: downloads(t), explain: (lines) => explainNpm(lines, pkg) }
}

/** Cheap readiness: the program exists / the address is usable. The connection itself is checked by starting it. */
export function transportHealth(t: SavedTransport | null): Health {
  if (!t) return broken("This connector's settings are missing. Edit it and save again.")
  if (t.kind !== 'url') {
    const r = resolveCommand(t.kind === 'npm' ? 'npx' : t.command)
    if (!('error' in r)) return ready
    return broken(t.kind === 'npm' ? "Packages from npm need Node.js, and its npx wasn't found on this Mac." : r.error)
  }
  try {
    const u = new URL(t.url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? ready : broken('The address should start with https:// (or http://).')
  } catch {
    return broken("The connector's address isn't valid.")
  }
}

/** A runtime ConnectorDef for a saved custom connector (effects unknown: annotations, then 'external'). */
export function customDef(row: CustomRow): ConnectorDef {
  const id = row.id
  return {
    id,
    name: row.name,
    description: row.description,
    icon: row.icon || 'plug',
    capabilities: [],
    async health() {
      return transportHealth(readTransport(id))
    },
    mcp: {
      launch() {
        const t = readTransport(id)
        if (!t) throw new Error(`${row.name}'s settings are missing. Edit it and save again.`)
        return launchFor(t)
      },
      timeoutMs: 120_000,
      effects: {},
    },
  }
}
