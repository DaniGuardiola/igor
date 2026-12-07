// Types and helpers shared by connector definitions (one file per connector) and the manager.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { npmName } from '@shared/npm'
import type { ConnectorSettingField, ConnectorState, ToolEffect } from '@shared/types'
import { HOME, paths } from '../config'
import type { ConnectorEvent } from '../services'
import type { JsonSchema, ToolContext, ToolResult } from '../tools/types'
import type { McpLaunch } from './mcp-client'

export interface Health {
  state: Extract<ConnectorState, 'ready' | 'needs_setup' | 'error'>
  /** human, actionable: "Proton Mail Bridge isn't running — open the Bridge app" */
  detail: string | null
  /** what's missing is its person's OK: the Connect button gets it (ConnectorDef.connect) */
  connect?: boolean
}

export const ready: Health = { state: 'ready', detail: null }
export const needsSetup = (detail: string): Health => ({ state: 'needs_setup', detail })
export const needsConnecting = (detail: string): Health => ({ state: 'needs_setup', detail, connect: true })
export const broken = (detail: string): Health => ({ state: 'error', detail })

/** How to set up a connector that works through a program for the Terminal. `command` in backticks: the page offers to copy it. */
export const terminalSteps = (o: { program: string; from: string; login: string }) =>
  `1. Get ${o.program} from ${o.from} and put it in ~/.local/bin.\n2. Run \`${o.login}\` in the Terminal and sign in.\n3. Check again here.`

/** A tool implemented in-process (no MCP server). `name` is without the connector prefix. */
export interface NativeTool {
  name: string
  description: string
  inputSchema: JsonSchema
  effect: ToolEffect
  describe?(args: any): string
  run(args: any, ctx: ToolContext): Promise<ToolResult>
  /** overall deadline for one call (default 240 s); the registry limit is set just above it */
  timeoutMs?: number
}

export interface EventSource {
  intervalMs: number
  /** check for new items since the stored checkpoint and emit them; throw with a human message on failure */
  poll(emit: (e: ConnectorEvent) => void, signal: AbortSignal): Promise<void>
}

export interface McpSpec {
  launch(): McpLaunch
  timeoutMs?: number
  /** effect per upstream tool name; unknown tools fall back to annotations, then 'external' */
  effects: Record<string, ToolEffect>
  /** upstream tools not exposed to agents */
  hide?: string[]
  /** replace (string) or rewrite (function) an upstream tool description */
  descriptions?: Record<string, string | ((upstream: string) => string)>
  /** one-line approval summaries per upstream tool */
  describe?: Record<string, (args: any) => string>
  /** rewrite a tool's result (e.g. copy a downloaded file into igor's files folder) */
  transform?: Record<string, (r: ToolResult) => ToolResult | Promise<ToolResult>>
}

/**
 * An owner-editable setting of a built-in connector, saved in ~/.igor/connectors/<id>/config.json.
 * kind 'secret' makes it write-only: the value is never sent back (and the page shows "saved" and
 * Clear for it). Every other kind is shown as saved, so only use them for values that aren't secret.
 */
export type SettingDef = Omit<ConnectorSettingField, 'value' | 'isSet'> & {
  /** a human message when a (non-empty) value can't be used */
  validate?(value: string): string | null
}

export interface ConnectorDef {
  id: string
  name: string
  description: string
  /** lucide icon name */
  icon: string
  capabilities: string[]
  /** cheap readiness check (< 3 s, no side effects); used for the connectors list */
  health(): Promise<Health>
  /** thorough check for the Check button (e.g. a real login); defaults to health + starting the server */
  deepCheck?(): Promise<Health>
  mcp?: McpSpec
  native?: { tools(): NativeTool[]; stop?(): Promise<void> }
  /** for one that can't be connected from igor yet: whether its account is there anyway. Not listed until then. */
  connected?(): boolean
  events?: EventSource
  /** fields the owner can edit on the connector page */
  settings?: SettingDef[]
  /** plain words on how it gets connected when that happens outside igor; a function may return null (nothing to say) */
  setupHint?: string | (() => string | null)
  /** forget cached clients/config after the owner changed the settings */
  reset?(): Promise<void> | void
  /**
   * Connectors built on an open-source helper igor doesn't ship (it's downloaded on setup, see
   * install.ts): whether it's in place (cheap, no side effects). Until it is, the connector needs setup.
   */
  installed?(): boolean
  /** download and prepare that helper (the Set up button); `progress` gets short plain steps; throws a human message */
  install?(progress: (step: string) => void, signal: AbortSignal): Promise<void>
  /** the Connect button: get the person's OK in the app itself (approve.ts); the settings to save. Throws a human message. */
  connect?(signal: AbortSignal): Promise<Record<string, string>>
}

/** A request the owner can fix (bad input): the HTTP layer answers 400 with the message. */
export class ConnectorInputError extends Error {}
/** No such connector (or tool on it): the HTTP layer answers 404. */
export class ConnectorNotFoundError extends Error {}

export const connectorDir = (id: string) => path.join(paths.connectors, id)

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

/** Replace a connector's saved settings, keeping any other top-level keys of its config.json. */
export function writeValues(id: string, values: Record<string, string>) {
  let raw: Record<string, unknown> = {}
  try {
    const cur = JSON.parse(fs.readFileSync(configFile(id), 'utf8'))
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) raw = cur
  } catch {}
  writePrivateJson(configFile(id), { ...raw, values })
}

/** Write JSON readable only by the owner (folder 0700, file 0600), atomically (temp file + rename). */
export function writePrivateJson(file: string, value: unknown) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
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
    throw new Error(`File not found: ${p}`)
  }
  const roots = [paths.files, os.tmpdir(), '/tmp', '/private/tmp'].map((r) => {
    try {
      return fs.realpathSync(r)
    } catch {
      return r
    }
  })
  if (!roots.some((r) => real === r || real.startsWith(r + path.sep))) {
    throw new Error(`Can only use files from igor's files folder (${paths.files}) or a temp folder; ${p} is outside them.`)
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
    if ((e as Error).name === 'TimeoutError') throw new Error(`${what} didn't answer within ${Math.round(timeoutMs / 1000)}s.`)
    if ((e as Error).name === 'AbortError') throw new Error('Stopped.')
    throw new Error(`Couldn't reach ${what}.`)
  }
}

/** What npx or Bun said when the package couldn't be fetched, in plain words (they say it before the server ever runs) */
export function explainNpm(lines: string[], pkg?: string): string | null {
  const text = lines.filter((l) => /^npm (error|err!)|^error: (GET http|\w+ downloading |No version matching|could not determine)/i.test(l)).join('\n')
  if (!text) return null
  if (/\bE404\b|^error: GET .* 404$/m.test(text)) return pkg ? `There's no package called ${npmName(pkg)} on npm. Check its name.` : "npm doesn't have that package. Check its name."
  if (/\bETARGET\b|No (matching )?version/i.test(text)) return pkg ? `${npmName(pkg)} has no version like that on npm: ${pkg}.` : "npm doesn't have that version of the package."
  if (/could not determine executable/i.test(text)) return `${pkg ?? 'That package'} isn't something that can be run. Check its docs for the package of its MCP server.`
  if (/\b(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH)\b|^error: \w+ downloading /m.test(text))
    return "npm couldn't be reached to download it. Check this Mac's internet connection."
  return null
}
