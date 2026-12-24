// Types and helpers shared by connector definitions (one file per connector) and the manager.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { npmName } from '@shared/npm'
import { Manifest } from '@shared/plugin'
import type { ConnectorLink, ConnectorState } from '@shared/types'
import { HOME, paths, writeAtomic } from '../config'
import type { ConnectorEvent } from '../services'
import { sharedPath } from '../shared-folders'
import type { JsonSchema, ToolContext, ToolResult } from '../tools/types'
import type { ConnectFlow } from '../flow'
import type { McpLaunch, McpTool } from './mcp-client'

export interface Health {
  state: Extract<ConnectorState, 'ready' | 'needs_setup' | 'error'>
  /** human, actionable: "Proton Mail Bridge isn't running — open the Bridge app" */
  detail: string | null
  /** what puts it right; none: it may come back by itself (no internet) */
  fix?: ConnectorLink['fix']
  /** the account as it turned out to be, when the check saw it (kept for the pages) */
  linked?: Linked
}

/** Who is connected: the email or username, and one more thing worth a line. */
export interface Linked {
  account: string | null
  extra?: string | null
  /** when the owner's yes runs out, for all or for one of several ("Monzo") */
  ends?: { on: string; what?: string }[]
  /** their Matrix ID, when it says: whom the assistants' Matrix accounts may write to */
  matrixId?: string | null
}

export const ready: Health = { state: 'ready', detail: null }
/** its sign-in is over: connecting it again is what helps */
export const signedOut = (detail: string, label = 'Sign in again'): Health => ({ state: 'needs_setup', detail, fix: { kind: 'connect', label } })
/** its app has to run (ConnectorDef.open) */
export const closed = (detail: string, label: string): Health => ({ state: 'error', detail, fix: { kind: 'open', label } })
export const broken = (detail: string): Health => ({ state: 'error', detail })
/** it isn't allowed to run any more: what's left is to disconnect it */
export const stopped = (detail: string): Health => ({ state: 'error', detail, fix: { kind: 'disconnect', label: 'Disconnect' } })

/** A tool implemented in-process (no MCP server). `name` is without the connector prefix. */
export interface NativeTool {
  name: string
  description: string
  inputSchema: JsonSchema
  /** what it does, when the manifest can't say it */
  annotations?: McpTool['annotations']
  describe?(args: any): string | Promise<string>
  run(args: any, ctx: ToolContext): Promise<ToolResult>
  /** overall deadline for one call (default 240 s); the registry limit is set just above it */
  timeoutMs?: number
}

export interface EventSource {
  intervalMs: number
  /** check for new items since the stored checkpoint and emit them; throw with a human message on failure */
  poll(emit: (e: ConnectorEvent) => void, signal: AbortSignal): Promise<void>
  /** looked at only while somebody waits for something; none: all the time */
  onDemand?: {
    wanted(): boolean
    /** what's there already isn't news */
    fromNow(): void
  }
}

export interface McpSpec {
  launch(): McpLaunch | Promise<McpLaunch>
  timeoutMs?: number
  /** rewrite an upstream tool's description (`about` in the manifest replaces it) */
  descriptions?: Record<string, (upstream: string) => string>
  /** one-line approval summaries per upstream tool, for what `line` in the manifest can't say */
  describe?: Record<string, (args: any) => string | Promise<string>>
  /** rewrite a tool's result (e.g. copy a downloaded file into igor's files folder) */
  transform?: Record<string, (r: ToolResult) => ToolResult | Promise<ToolResult>>
}

export interface ConnectorDef {
  id: string
  name: string
  description: string
  /** what its tools do, what can be watched for, how it's talked about; null: the owner's own connector */
  manifest: Manifest | null
  /** its logo, SVG text */
  icon: string | null
  /** GitHub name of who made it; null or none: official, or the owner's own */
  by?: string | null
  /** its code on GitHub, when it's from the index */
  source?: string
  /** cheap readiness check of one that's connected (< 3 s, no side effects); used for the connectors list */
  health(): Promise<Health>
  /** thorough check for the Check button (e.g. a real login); defaults to health + starting the server */
  deepCheck?(): Promise<Health>
  mcp?: McpSpec
  /** tools in igor itself, also beside those of `mcp` */
  native?: { tools(): NativeTool[]; stop?(): Promise<void> }
  events?: EventSource
  /**
   * From pressing Connect to an account that works (flow.ts). It gets what's missing, has the owner sign in or say
   * yes, makes sure it works, and only then puts the new sign-in in the old one's place. Throws a message for the owner.
   * `values` replace the saved ones (readValues).
   */
  connect?(flow: ConnectFlow): Promise<Linked & { values?: Record<string, string> }>
  /** sign igor out of it and remove what it kept (its values and account are forgotten anyway) */
  disconnect?(): Promise<void>
  /** open its app on this machine (Health.fix 'open') */
  open?(): Promise<void>
  /** forget cached clients after it was connected or disconnected */
  reset?(): Promise<void> | void
}

/** A plugin that runs inside igor: what its folder says about it (igor.json, icon.svg), and its code. */
export function builtin(json: unknown, icon: string, code: Omit<ConnectorDef, 'id' | 'name' | 'description' | 'manifest' | 'icon'>): ConnectorDef {
  const manifest = Manifest.parse(json)
  return { id: manifest.id, name: manifest.name, description: manifest.about, manifest, icon, ...code }
}

/** A request the owner can fix (bad input): the HTTP layer answers 400 with the message. */
export class ConnectorInputError extends Error {}
/** No such connector (or tool on it): the HTTP layer answers 404. */
export class ConnectorNotFoundError extends Error {}

export const connectorDir = (id: string) => path.join(paths.connectors, id)
/** the sign-in on its service's page (plugins/oauth.ts) */
export const oauthFile = (id: string) => path.join(connectorDir(id), 'oauth.json')

const configFile = (id: string) => path.join(connectorDir(id), 'config.json')

/** The saved settings of a connector (`values` in ~/.igor/connectors/<id>/config.json), or null if there are none. */
export function readValues(id: string): Record<string, string> | null {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile(id), 'utf8'))
    if (!raw || typeof raw.values !== 'object' || raw.values === null) return null
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw.values)) if (v !== null && v !== undefined) out[k] = String(v)
    return out
  } catch {
    return null
  }
}

function readConfigFile(id: string): Record<string, unknown> {
  try {
    const cur = JSON.parse(fs.readFileSync(configFile(id), 'utf8'))
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) return cur
  } catch {}
  return {}
}

/** Replace a connector's saved settings, keeping any other top-level keys of its config.json. */
export function writeValues(id: string, values: Record<string, string>) {
  writePrivateJson(configFile(id), { ...readConfigFile(id), values })
}

/** Who is connected, or null: nobody is. */
export function readLinked(id: string): Required<Linked> | null {
  const l = readConfigFile(id).linked as Linked | undefined
  if (!l || typeof l !== 'object') return null
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return { account: text(l.account), extra: text(l.extra), ends: Array.isArray(l.ends) ? l.ends : [], matrixId: text(l.matrixId) }
}

/** null forgets the saved values with it */
export function writeLinked(id: string, linked: Linked | null) {
  const { linked: _linked, values, ...rest } = readConfigFile(id)
  writePrivateJson(
    configFile(id),
    linked
      ? { ...rest, values: values ?? {}, linked: { account: linked.account, extra: linked.extra ?? null, ends: linked.ends?.length ? linked.ends : undefined, matrixId: linked.matrixId ?? undefined } }
      : rest,
  )
}

/** Write JSON readable only by the owner (folder 0700, file 0600), atomically (temp file + rename). */
export function writePrivateJson(file: string, value: unknown) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n', 0o600)
}

/** "~/x" → "<home>/x" (paths typed in settings) */
export const expandHome = (p: string) => (p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : p)

export function portOpen(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port })
    const done = (ok: boolean) => {
      sock.removeAllListeners()
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(timeoutMs, () => done(false))
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

export const json = (v: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(v) }] })
export const fail = (msg: string): ToolResult => ({ content: [{ type: 'text', text: msg }], isError: true })

/** A fresh private folder for files a connector downloads (~/.igor/files/<id>/<stamp>). */
export function downloadDir(id: string): string {
  const dir = path.join(paths.files, 'connectors', id, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`)
  if (!sharedPath(dir)) throw new Error(`The folder for downloads (${path.join(paths.files, 'connectors', id)}) is a link to somewhere else.`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** Local files agents may attach/upload: igor's files and temp folders only (never arbitrary host files). */
export function checkLocalFile(p: unknown, maxBytes = 25_000_000): string {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error(`Attachments need an absolute path (got ${JSON.stringify(p)}).`)
  let real: string
  try {
    real = fs.realpathSync(p)
  } catch {
    // the computer's own /tmp isn't this Mac's: what the agent made there is out of reach
    throw new Error(`File not found: ${p}. Save it in ${paths.files} first, which the computer shares.`)
  }
  const roots = [paths.files, os.tmpdir(), '/tmp', '/private/tmp'].map((r) => {
    try {
      return fs.realpathSync(r)
    } catch {
      return r
    }
  })
  if (!roots.some((r) => real === r || real.startsWith(r + path.sep))) {
    throw new Error(`Can only use files from igor’s files folder (${paths.files}) or a temp folder; ${p} is outside them.`)
  }
  const st = fs.statSync(real)
  if (!st.isFile()) throw new Error(`${p} is not a file.`)
  if (st.size > maxBytes) throw new Error(`${path.basename(p)} is too big (${Math.round(st.size / 1e6)} MB; max ${Math.round(maxBytes / 1e6)} MB).`)
  return real
}

export function safeFileName(name: string | undefined, fallback = 'file') {
  const base = path
    .basename(name || fallback)
    .replace(/[\0/\\:*?"<>|\r\n]+/g, '_')
    .trim()
  return (base || fallback).slice(0, 180)
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** fetch with a deadline; network failures become a human message */
export async function fetchWithTimeout(url: string | URL, init: RequestInit & { timeoutMs: number; what: string }): Promise<Response> {
  const { timeoutMs, what, ...rest } = init
  const signal = rest.signal ? AbortSignal.any([rest.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  try {
    return await fetch(url, { redirect: 'error', ...rest, signal })
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new Error(`${what} didn’t answer within ${Math.round(timeoutMs / 1000)}s.`)
    if ((e as Error).name === 'AbortError') throw new Error('Stopped.')
    throw new Error(`Couldn’t reach ${what}.`)
  }
}

/** What npx or Bun said when the package couldn't be fetched, in plain words (they say it before the server ever runs) */
export function explainNpm(lines: string[], pkg?: string): string | null {
  const text = lines.filter((l) => /^npm (error|err!)|^error: (GET http|\w+ downloading |No version matching|could not determine)/i.test(l)).join('\n')
  if (!text) return null
  if (/\bE404\b|^error: GET .* 404$/m.test(text)) return pkg ? `There’s no package called ${npmName(pkg)} on npm. Check its name.` : 'npm doesn’t have that package. Check its name.'
  if (/\bETARGET\b|No (matching )?version/i.test(text)) return pkg ? `${npmName(pkg)} has no version like that on npm: ${pkg}.` : 'npm doesn’t have that version of the package.'
  if (/could not determine executable/i.test(text)) return `${pkg ?? 'That package'} isn’t something that can be run. Check its docs for the package of its MCP server.`
  if (/\b(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH)\b|^error: \w+ downloading /m.test(text))
    return 'npm couldn’t be reached to download it. Check this Mac’s internet connection.'
  return null
}
