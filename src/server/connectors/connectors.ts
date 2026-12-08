// Connector manager: the built-in catalog plus the owner's own MCP servers (custom.ts), enabled
// flags and per-tool policies (connector_setting), built-in settings (config.json), live state +
// health, tool defs for agents (MCP servers started lazily, one shared process per connector),
// elicitation → igor approvals, and the no-model event sources (new mail, new chat messages) that
// feed watches. Creating and changing connectors is for the owner's API only (see services.ts).
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { ConnectorConnect, ConnectorDetail, ConnectorInfo, ConnectorInstall, ConnectorSettingField, ConnectorTestResult, ConnectorTool, ToolEffect, ToolPolicy } from '@shared/types'
import { bus } from '../bus'
import { getDb, kvDelete, kvGet, kvSet, now, tx } from '../db'
import { logger } from '../log'
import type { ConnectorEvent, ConnectorsService, Services } from '../services'
import { humanName } from '../tools/policy'
import type { ToolContext, ToolDef, ToolResult } from '../tools/types'
import { CATALOG, catalogById } from './catalog'
import { broken, connectorDir, ConnectorInputError, ConnectorNotFoundError, errMsg, needsSetup, readValues, writeValues, type ConnectorDef, type Health, type McpSpec } from './common'
import {
  checkDescription,
  checkName,
  customDef,
  downloads,
  getRow,
  launchFor,
  LIMITS,
  listRows,
  maskTransport,
  readTransport,
  removeFiles,
  resolveTransport,
  slugId,
  transportHealth,
  writeTransport,
  type SavedTransport,
} from './custom'
import { McpConnection, type ElicitParams, type McpTool } from './mcp-client'
import { endLeftovers } from './proc'

const log = logger('connectors')
const HEALTH_TTL = 20_000
/** signing in with what didn't work isn't tried again all the time */
const DOUBTED_TTL = 60_000
const MAX_DESCRIPTION = 1500
const NATIVE_DEADLINE = 240_000
const MCP_TIMEOUT = 120_000
/**
 * The registry's per-call limit sits a little above the connector's own deadline, so the
 * connector's clearer message wins. While an MCP server waits on an approval both are paused.
 */
const REGISTRY_GRACE = 15_000
/** MCP calls may first wait for the server to start (30 s) after a crash backoff (up to 30 s) */
const MCP_START_GRACE = 75_000

/** Registry timeout for an MCP connector tool (McpConnection's pausable deadline is the real one). */
export const mcpRegistryTimeout = (spec: McpSpec) => (spec.timeoutMs ?? MCP_TIMEOUT) + MCP_START_GRACE
/** Native tools: their own deadline (default NATIVE_DEADLINE) and the registry limit just above it. */
export function nativeTimeouts(t: { timeoutMs?: number }) {
  const deadline = t.timeoutMs ?? NATIVE_DEADLINE
  return { deadline, registry: deadline + REGISTRY_GRACE }
}

// ── pure helpers (tested) ──────────────────────────────────────────────────────────────────────
export function toolName(connectorId: string, tool: string) {
  return `${connectorId}_${tool}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 64)
}

export function effectFor(spec: McpSpec, t: McpTool): ToolEffect {
  const known = spec.effects[t.name]
  if (known) return known
  if (t.annotations?.readOnlyHint) return 'read'
  if (t.annotations?.destructiveHint) return 'destructive'
  return 'external' // unknown and not declared read-only: treat as speaking for the owner
}

export function describeTool(spec: McpSpec, t: McpTool): string {
  const o = spec.descriptions?.[t.name]
  const d = typeof o === 'string' ? o : o ? o(t.description) : t.description
  return trimDescription(d)
}

export function trimDescription(d: string, max = MAX_DESCRIPTION) {
  const s = d
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'))
  return end > max * 0.6 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`
}

/**
 * Content for an approved form elicitation: pick the "allow" option of each enum, true for
 * booleans. Returns null when the form asks for something we can't answer for the owner.
 */
export function fillApproval(schema: unknown): Record<string, string | boolean> | null {
  const props = (schema as { properties?: Record<string, any> })?.properties ?? {}
  const required: string[] = (schema as { required?: string[] })?.required ?? []
  const out: Record<string, string | boolean> = {}
  for (const [k, p] of Object.entries(props)) {
    if (Array.isArray(p?.enum) && p.enum.length) {
      const allow = p.enum.find((v: unknown) => typeof v === 'string' && !/\b(deny|no|cancel|reject|decline)\b/i.test(v))
      if (allow === undefined) return null
      out[k] = allow
    } else if (p?.type === 'boolean') out[k] = true
    else if (required.includes(k)) return null
  }
  return out
}

/** Native tools get an overall deadline (their own I/O timeouts are shorter) and honour abort. */
export function withDeadline(name: string, p: Promise<ToolResult>, signal: AbortSignal, ms = NATIVE_DEADLINE): Promise<ToolResult> {
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  const stop = new Promise<ToolResult>((resolve) => {
    timer = setTimeout(() => resolve({ content: [{ type: 'text', text: `${name} took longer than ${Math.round(ms / 1000)}s; try again.` }], isError: true }), ms)
    onAbort = () => resolve({ content: [{ type: 'text', text: 'Stopped.' }], isError: true })
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([p.catch((e) => ({ content: [{ type: 'text' as const, text: errMsg(e) }], isError: true })), stop]).finally(() => {
    clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  })
}

// ── manager ────────────────────────────────────────────────────────────────────────────────────
/** POST /connectors/test: the whole throwaway connection, start to stop */
const TEST_LIMIT = 30_000
/** a connector page for a ready MCP connector whose tools igor hasn't seen yet waits this long for them */
const DETAIL_LIST_TIMEOUT = 8_000
/** a new (or checked) connector gets this long to connect before the answer is that it's still starting */
const CREATE_CHECK_TIMEOUT = 25_000
/** how long Connect waits for the person's OK in the other app */
const CONNECT_TIMEOUT = 5 * 60_000
/** one that downloads its server first gets longer to be tested (under Cloudflare's 100 s per request) */
const DOWNLOAD_TEST_LIMIT = 90_000
const UI_DESCRIPTION = 300
const MAX_SETTING = 20_000

type StoredPolicy = Exclude<ToolPolicy, 'default'>
interface ToolSpec {
  name: string
  description: string
  effect: ToolEffect
}

/** "list_calendars" → "List calendars", "searchChats" → "Search chats" */
export function toolLabel(name: string): string {
  return humanName(
    name
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[-_.\s]+/g, ' ')
      .trim()
      .toLowerCase(),
  )
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref())

export function createConnectors(s: Services): ConnectorsService {
  const conns = new Map<string, McpConnection>()
  const health = new Map<string, { at: number; h: Health }>()
  /** bumped when what's known of a connector is forgotten: a check that started before then is about the old one */
  const forgotten = new Map<string, number>()
  const listeners = new Set<(e: ConnectorEvent) => void>()
  const pollTimers = new Map<string, NodeJS.Timeout>()
  const pollAborts = new Map<string, AbortController>()
  const pollFailing = new Map<string, string>()
  /** one-time helper downloads running now, or the last one that failed (cleared when one starts) */
  const installs = new Map<string, { status: ConnectorInstall; abort: AbortController | null }>()
  /** apps being asked now whether igor may come in, or why the last try failed */
  const connects = new Map<string, { status: ConnectorConnect; abort: AbortController | null }>()
  /** bumped on every owner change that alters what agents get from a connector (see revision()) */
  const revisions = new Map<string, number>()
  /** bumped when a custom connector is created or removed: tools handed out before belong to the old one */
  const lives = new Map<string, number>()
  let stopped = false

  const changed = () => bus.publish({ type: 'connectors.changed' })
  /** the owner changed this connector: open chats pick up its new tools and rules at their next turn */
  const bump = (id: string) => revisions.set(id, (revisions.get(id) ?? 0) + 1)

  // ── which connectors exist ──
  /** every connector: the built-ins in catalog order, then the owner's own by creation time */
  function allDefs(): ConnectorDef[] {
    return [...CATALOG, ...listRows().map(customDef)]
  }

  function defById(id: string): ConnectorDef | null {
    const builtin = catalogById.get(id)
    if (builtin) return builtin
    const row = getRow(id)
    return row ? customDef(row) : null
  }

  function defOrThrow(id: string): ConnectorDef {
    const def = defById(id)
    if (!def) throw new ConnectorNotFoundError('Connector not found.')
    return def
  }

  const isCustom = (def: ConnectorDef) => !catalogById.has(def.id)

  /** the owner's choice, or null: a built-in nobody has turned on or off yet */
  function choice(id: string): boolean | null {
    const row = getDb().prepare('SELECT enabled FROM connector_setting WHERE id = ?').get(id) as { enabled: number } | undefined
    return row ? row.enabled === 1 : null
  }

  /** built-ins are off until the owner turns them on; what the owner added is on */
  const enabled = (id: string): boolean => choice(id) ?? !catalogById.has(id)

  function writeEnabled(id: string, on: boolean) {
    getDb()
      .prepare('INSERT INTO connector_setting (id, enabled) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled')
      .run(id, on ? 1 : 0)
  }

  /** built-ins that can't be connected from igor yet are listed only once they are there */
  const listed = (def: ConnectorDef) => !def.connected || choice(def.id) === true || def.connected()

  // ── per-tool policies: connector_setting.config = {"tools": {"<upstream name>": "ask"|"allow"|"off"}} ──
  function readConfig(id: string): Record<string, unknown> {
    const row = getDb().prepare('SELECT config FROM connector_setting WHERE id = ?').get(id) as { config: string } | undefined
    try {
      const v = JSON.parse(row?.config ?? '{}')
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
    } catch {
      return {}
    }
  }

  function policies(id: string): Record<string, StoredPolicy> {
    const t = readConfig(id).tools
    const out: Record<string, StoredPolicy> = {}
    if (t && typeof t === 'object') for (const [k, v] of Object.entries(t)) if (v === 'ask' || v === 'allow' || v === 'off') out[k] = v
    return out
  }

  function writePolicies(id: string, map: Record<string, StoredPolicy>) {
    const config: Record<string, unknown> = { ...readConfig(id), tools: map }
    if (!Object.keys(map).length) delete config.tools
    getDb()
      .prepare('INSERT INTO connector_setting (id, enabled, config) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config')
      .run(id, enabled(id) ? 1 : 0, JSON.stringify(config))
  }

  /** why a tool handed out earlier can't run any more (connector removed or off, tool turned off), or null */
  function noLongerAllowed(id: string, tool: string, life: number): string | null {
    const def = defById(id)
    if (!def || (lives.get(id) ?? 0) !== life) return 'This connector was removed, so this was not done.'
    if (!enabled(id)) return `${def.name} is turned off, so this was not done.`
    if (policies(id)[tool] === 'off') return `This ${def.name} action is turned off, so it was not done.`
    return null
  }

  /**
   * Apply the owner's choice for one tool: null = off (agents don't get it). A chat that is already
   * open keeps the tools it was given until its next turn, so `approval` is read live on every call
   * and `run` refuses when the connector or the tool was turned off (or removed) meanwhile.
   */
  function withPolicy(def: ConnectorDef, tool: string, t: ToolDef, policy: StoredPolicy | undefined): ToolDef | null {
    if (policy === 'off') return null
    const run = t.run
    const life = lives.get(def.id) ?? 0
    const out: ToolDef = {
      ...t,
      run: async (args, ctx) => {
        const why = noLongerAllowed(def.id, tool, life)
        return why ? { content: [{ type: 'text', text: why }], isError: true } : run(args, ctx)
      },
    }
    Object.defineProperty(out, 'approval', {
      enumerable: true,
      get: () => {
        const p = policies(def.id)[tool]
        return p === 'ask' || p === 'allow' ? p : undefined
      },
    })
    return out
  }

  // ── health ──
  function forgetHealth(id: string) {
    health.delete(id)
    doubted.delete(id)
    forgotten.set(id, (forgotten.get(id) ?? 0) + 1)
  }

  /** the last thorough check failed (signed out, a wrong password): the quick one, which doesn't look at that, can't overrule it */
  const doubted = new Set<string>()

  async function healthOf(def: ConnectorDef, fresh = false): Promise<Health> {
    const c = health.get(def.id)
    const thorough = def.deepCheck && doubted.has(def.id)
    if (!fresh && c && Date.now() - c.at < (thorough ? DOUBTED_TTL : HEALTH_TTL)) return c.h
    const since = forgotten.get(def.id)
    let h: Health
    try {
      h = notInstalled(def) ?? (thorough ? await def.deepCheck!() : await def.health())
    } catch (e) {
      h = broken(errMsg(e))
    }
    if (forgotten.get(def.id) !== since) return healthOf(def)
    if (h.state === 'ready') doubted.delete(def.id)
    const prev = health.get(def.id)?.h
    health.set(def.id, { at: Date.now(), h })
    if (prev && (prev.state !== h.state || prev.detail !== h.detail)) changed()
    return h
  }

  /** needs setup while the helper it downloads isn't in place */
  function notInstalled(def: ConnectorDef): Health | null {
    if (!def.install || !def.installed || def.installed()) return null
    return needsSetup(`${def.name} needs a one-time download before it can work. Press Set up.`)
  }

  function installOf(def: ConnectorDef): ConnectorInstall | undefined {
    if (!def.install) return undefined
    const cur = installs.get(def.id)
    if (cur) return cur.status
    let done = true
    try {
      done = def.installed?.() ?? true
    } catch {
      done = false
    }
    return { state: done ? 'installed' : 'needed', step: null, error: null }
  }

  /** start the download in the background; progress and the result arrive as connectors.changed */
  function startInstall(def: ConnectorDef) {
    if (installs.get(def.id)?.status.state === 'installing') return
    const abort = new AbortController()
    const entry: { status: ConnectorInstall; abort: AbortController | null } = { status: { state: 'installing', step: 'Starting', error: null }, abort }
    installs.set(def.id, entry)
    forgetHealth(def.id)
    changed()
    log.info(`${def.id}: setting up`)
    const progress = (step: string) => {
      if (installs.get(def.id) !== entry) return
      entry.status = { ...entry.status, step }
      changed()
    }
    void Promise.resolve()
      .then(() => def.install!(progress, abort.signal))
      .then(
        () => {
          log.info(`${def.id}: set up`)
          installs.delete(def.id)
        },
        (e) => {
          const error = abort.signal.aborted ? 'Stopped.' : errMsg(e)
          log.warn(`${def.id}: setting up failed: ${error}`)
          if (installs.get(def.id) === entry) entry.status = { state: 'failed', step: null, error }
          entry.abort = null
        },
      )
      .finally(async () => {
        // whatever it started with (a server that couldn't launch, a cached "needs setup") is stale now
        dropConnection(def.id)
        bump(def.id)
        if (enabled(def.id) && !installs.has(def.id)) await checkDef(def, CREATE_CHECK_TIMEOUT)
        changed()
      })
  }

  /** save a built-in's settings and start over with them */
  async function applyValues(def: ConnectorDef, values: Record<string, string>) {
    connects.get(def.id)?.abort?.abort()
    connects.delete(def.id)
    writeValues(def.id, values)
    if (choice(def.id) === null) writeEnabled(def.id, true) // setting it up is wanting it
    dropConnection(def.id)
    bump(def.id)
    try {
      await def.reset?.()
    } catch (e) {
      log.warn(`${def.id}: reset after a settings change failed`, errMsg(e))
    }
    changed()
  }

  /** ask in the background; the answer arrives as connectors.changed */
  function startConnect(def: ConnectorDef) {
    if (connects.get(def.id)?.abort) return
    const abort = new AbortController()
    const entry: { status: ConnectorConnect; abort: AbortController | null } = { status: { state: 'waiting', error: null }, abort }
    connects.set(def.id, entry)
    changed()
    let late = false
    const timer = setTimeout(() => {
      late = true
      abort.abort()
    }, CONNECT_TIMEOUT)
    timer.unref()
    void def.connect!(abort.signal)
      .then(async (values) => {
        if (connects.get(def.id) !== entry) return
        entry.abort = null
        await applyValues(def, { ...readValues(def.id), ...values })
        log.info(`${def.id}: connected`)
        await checkDef(def, CREATE_CHECK_TIMEOUT)
        changed()
      })
      .catch((e) => {
        if (connects.get(def.id) !== entry) return
        const error = late ? `${def.name} didn't get an answer from you. Press Connect to ask again.` : errMsg(e)
        log.warn(`${def.id}: connecting failed: ${error}`)
        connects.set(def.id, { status: { state: 'needed', error }, abort: null })
        changed()
      })
      .finally(() => clearTimeout(timer))
  }

  /** thorough check: deepCheck (or health), then start the MCP server and list its tools */
  async function checkDef(def: ConnectorDef, timeoutMs?: number) {
    const since = forgotten.get(def.id)
    let h: Health
    try {
      h = notInstalled(def) ?? (def.deepCheck ? await def.deepCheck() : await def.health())
      if (forgotten.get(def.id) !== since) return
      if (h.state === 'ready' && def.mcp) {
        const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
        try {
          await conn(def).listTools(signal)
        } catch (e) {
          // still starting (a first download can take minutes): it shows as that until it's up or has failed
          if (!signal?.aborted || conn(def).state !== 'starting') h = broken(signal?.aborted ? `${def.name} didn't answer within ${Math.round(timeoutMs! / 1000)} seconds.` : errMsg(e))
        }
      }
    } catch (e) {
      h = broken(errMsg(e))
    }
    if (forgotten.get(def.id) !== since) return
    if (h.state === 'ready') doubted.delete(def.id)
    else doubted.add(def.id)
    health.set(def.id, { at: Date.now(), h })
  }

  // ── MCP connections ──
  function conn(def: ConnectorDef): McpConnection {
    let c = conns.get(def.id)
    if (!c) {
      const spec = def.mcp!
      const created: McpConnection = new McpConnection({
        id: def.id,
        // read fresh: renaming a custom connector doesn't restart it
        name: () => defById(def.id)?.name ?? def.name,
        launch: () => spec.launch(),
        requestTimeoutMs: spec.timeoutMs ?? MCP_TIMEOUT,
        log,
        onStateChange: changed,
        // a connection dropped after a settings change must not overwrite the new tool list
        onTools: (tools) => {
          if (conns.get(def.id) === created) kvSet(`connector.tools.${def.id}`, tools)
        },
        onElicit: (ctx, params) => elicit(def, ctx, params),
      })
      c = created
      conns.set(def.id, c)
    }
    return c
  }

  /**
   * Forget a connector's connection and cached health (its settings changed, it was turned off or
   * removed). The old connection is stopped in the background: a start still in progress (crash
   * backoff, a server that doesn't answer) must not hold up the owner's save.
   */
  function dropConnection(id: string) {
    const c = conns.get(id)
    conns.delete(id)
    forgetHealth(id)
    c?.dispose().catch((e) => log.debug(`${id}: stopping the old connection failed`, errMsg(e)))
  }

  async function elicit(captured: ConnectorDef, ctx: ToolContext, params: ElicitParams) {
    if (params.mode === 'url') return { action: 'decline' as const }
    const def = defById(captured.id) ?? captured // its current name
    const message = String(params.message ?? '').trim() || `${def.name} asks for approval.`
    const approved = await s.approvals.request(ctx, {
      toolName: `${def.id}_approval`,
      title: `${def.name}: ${message.split('\n')[0].slice(0, 160)}`,
      detail: message,
      effect: 'destructive',
    })
    if (!approved) return { action: 'decline' as const }
    const content = fillApproval(params.requestedSchema)
    if (!content) {
      log.warn(`${def.id}: approved elicitation has a form igor can't fill; declined`)
      return { action: 'decline' as const }
    }
    return { action: 'accept' as const, content }
  }

  function cachedTools(def: ConnectorDef): McpTool[] | null {
    return conns.get(def.id)?.tools ?? kvGet<McpTool[]>(`connector.tools.${def.id}`)
  }

  function visible(def: ConnectorDef, tools: McpTool[]) {
    const hide = new Set(def.mcp?.hide ?? [])
    return tools.filter((t) => !hide.has(t.name))
  }

  /** the tools igor knows a connector has (hidden ones left out), or null when an MCP server's list hasn't been seen yet */
  function knownTools(def: ConnectorDef): ToolSpec[] | null {
    if (def.native) return def.native.tools().map((t) => ({ name: t.name, description: t.description, effect: t.effect }))
    if (!def.mcp) return []
    const list = cachedTools(def)
    return list ? visible(def, list).map((t) => ({ name: t.name, description: t.description, effect: effectFor(def.mcp!, t) })) : null
  }

  // ── what the API shows ──
  async function info(def: ConnectorDef, fresh = false): Promise<ConnectorInfo> {
    const custom = isCustom(def)
    const pol = policies(def.id)
    const toolCount = (knownTools(def) ?? []).filter((t) => pol[t.name] !== 'off').length
    const base = {
      id: def.id,
      name: def.name,
      description: def.description,
      icon: def.icon,
      capabilities: def.capabilities,
      toolCount,
      custom,
      configurable: custom || !!def.settings?.length,
      ...(def.install && { installable: true, install: installOf(def) }),
    }
    const asking = connects.get(def.id)
    if (!enabled(def.id)) {
      // never decided, but its app is here and signed in: worth offering
      const found = choice(def.id) === null && (await healthOf(def, fresh)).state === 'ready'
      return { ...base, state: 'disabled', stateDetail: null, ...(found && { found }) }
    }
    if (base.install?.state === 'installing') return { ...base, state: 'starting', stateDetail: `Setting up: ${base.install.step ?? 'starting'}…` }
    const h = await healthOf(def, fresh)
    const connect = def.connect && { connect: h.connect || asking?.abort ? (asking?.status ?? { state: 'needed' as const, error: null }) : null }
    if (h.state !== 'ready') return { ...base, ...connect, state: h.state, stateDetail: h.detail }
    const c = def.mcp ? conns.get(def.id) : undefined
    if (c?.state === 'starting') return { ...base, ...connect, state: 'starting', stateDetail: null }
    if (c?.state === 'error') return { ...base, ...connect, state: 'error', stateDetail: c.lastError }
    return { ...base, ...connect, state: 'ready', stateDetail: null }
  }

  function settingsOf(def: ConnectorDef): ConnectorSettingField[] {
    if (isCustom(def) || !def.settings?.length) return []
    const values = readValues(def.id) ?? {}
    return def.settings.map(({ validate: _validate, ...f }) => {
      const raw = values[f.key]
      const isSet = raw !== undefined && raw !== ''
      return { ...f, value: f.kind === 'secret' || !isSet ? null : raw, isSet }
    })
  }

  async function detailOf(def: ConnectorDef, fresh = false): Promise<ConnectorDetail> {
    let base = await info(def, fresh)
    let list = knownTools(def)
    if (!list && def.mcp && base.state === 'ready') {
      try {
        await conn(def).listTools(AbortSignal.timeout(DETAIL_LIST_TIMEOUT))
      } catch (e) {
        log.debug(`${def.id}: tools not listed yet (${errMsg(e)})`)
      }
      list = knownTools(def)
      base = await info(def)
    }
    const pol = policies(def.id)
    const tools: ConnectorTool[] = (list ?? []).map((t) => ({
      name: t.name,
      label: toolLabel(t.name),
      description: trimDescription(t.description, UI_DESCRIPTION),
      effect: t.effect,
      policy: pol[t.name] ?? 'default',
    }))
    const setupHint = typeof def.setupHint === 'function' ? def.setupHint() : (def.setupHint ?? null)
    const transport = isCustom(def) ? readTransport(def.id) : null
    return { ...base, settings: settingsOf(def), setupHint, tools, toolsKnown: list !== null, transport: transport ? maskTransport(transport) : null }
  }

  // ── tools for agents ──
  function mcpToolDef(def: ConnectorDef, t: McpTool): ToolDef {
    const spec = def.mcp!
    const custom = spec.describe?.[t.name]
    return {
      name: toolName(def.id, t.name),
      origin: def.id,
      description: describeTool(spec, t),
      inputSchema: t.inputSchema,
      effect: effectFor(spec, t),
      timeoutMs: mcpRegistryTimeout(spec),
      describe: (args) => (custom ? custom(args) : `${def.name}: ${t.name.replace(/_/g, ' ')} ${JSON.stringify(args ?? {}).slice(0, 200)}`),
      run: async (args, ctx) => {
        const r = await conn(def).callTool(t.name, args, ctx, spec.timeoutMs)
        const fix = spec.transform?.[t.name]
        if (!fix || r.isError) return r
        try {
          return await fix(r)
        } catch (e) {
          log.warn(`${def.id}: couldn't post-process ${t.name}`, errMsg(e))
          return r
        }
      },
    }
  }

  async function toolsFor(def: ConnectorDef): Promise<ToolDef[]> {
    const pol = policies(def.id)
    if (def.native) {
      return def.native.tools().flatMap((t) => {
        const { deadline, registry } = nativeTimeouts(t)
        const d = withPolicy(
          def,
          t.name,
          {
            name: toolName(def.id, t.name),
            origin: def.id,
            description: trimDescription(t.description),
            inputSchema: t.inputSchema,
            effect: t.effect,
            timeoutMs: registry,
            describe: t.describe ?? ((args) => `${def.name}: ${t.name.replace(/_/g, ' ')} ${JSON.stringify(args ?? {}).slice(0, 200)}`),
            run: (args, ctx) => withDeadline(def.name, t.run(args, ctx), ctx.signal, deadline),
          },
          pol[t.name],
        )
        return d ? [d] : []
      })
    }
    if (!def.mcp) return []
    let list = cachedTools(def)
    if (!list) {
      try {
        list = await conn(def).listTools()
      } catch (e) {
        log.warn(`${def.id}: no tools (${errMsg(e)})`)
        return []
      }
    }
    return visible(def, list).flatMap((t) => {
      const d = withPolicy(def, t.name, mcpToolDef(def, t), pol[t.name])
      return d ? [d] : []
    })
  }

  // ── throwaway test connection ──
  async function testTransport(name: string, t: SavedTransport): Promise<ConnectorTestResult> {
    const h = transportHealth(t)
    if (h.state !== 'ready') return { ok: false, tools: [], error: h.detail }
    const total = downloads(t) ? DOWNLOAD_TEST_LIMIT : TEST_LIMIT
    const c = new McpConnection({
      id: `test-${randomUUID().slice(0, 8)}`,
      name,
      launch: () => launchFor(t),
      requestTimeoutMs: 20_000,
      idleMs: total,
      log,
    })
    const ac = new AbortController()
    const limit = total - 3_000 // leave time to stop it
    const timer = setTimeout(() => ac.abort(), limit)
    try {
      const tools = await c.listTools(ac.signal)
      return { ok: true, tools: tools.map((x) => ({ name: x.name, description: trimDescription(x.description, UI_DESCRIPTION) })), error: null }
    } catch (e) {
      return {
        ok: false,
        tools: [],
        error: ac.signal.aborted ? `${name} didn't answer within ${Math.round(limit / 1000)} seconds.${downloads(t) ? ' It may still be downloading: try again in a moment.' : ''}` : errMsg(e),
      }
    } finally {
      clearTimeout(timer)
      // stop() waits for a start still in progress, then closes it: always cleaned up, even after we answer
      await Promise.race([c.stop().catch(() => {}), sleep(2_500)])
    }
  }

  // ── event sources ──
  function emit(e: ConnectorEvent) {
    log.debug(`event ${e.source}/${e.kind}: ${e.summary.slice(0, 120)}`)
    for (const fn of listeners) {
      try {
        fn(e)
      } catch (err) {
        log.error('event listener failed', err)
      }
    }
  }

  async function pollOnce(def: ConnectorDef) {
    const src = def.events!
    if (!enabled(def.id)) return
    const h = await healthOf(def)
    if (h.state === 'needs_setup') return
    const ac = new AbortController()
    pollAborts.set(def.id, ac)
    const deadline = setTimeout(() => ac.abort(), Math.min(src.intervalMs * 2, 120_000))
    try {
      await src.poll(emit, ac.signal)
      if (pollFailing.has(def.id)) log.info(`${def.id} events: working again`)
      pollFailing.delete(def.id)
    } catch (e) {
      const m = ac.signal.aborted && !stopped ? 'timed out' : errMsg(e)
      if (pollFailing.get(def.id) !== m) log.warn(`${def.id} events: ${m}`)
      pollFailing.set(def.id, m)
    } finally {
      clearTimeout(deadline)
      pollAborts.delete(def.id)
    }
  }

  function schedulePoll(def: ConnectorDef, delay: number) {
    if (stopped) return
    const t = setTimeout(async () => {
      await pollOnce(def).catch((e) => log.error(`${def.id} events crashed`, e))
      schedulePoll(def, def.events!.intervalMs)
    }, delay)
    t.unref()
    pollTimers.set(def.id, t)
  }

  return {
    list: () =>
      Promise.all(
        allDefs()
          .filter(listed)
          .map((d) => info(d)),
      ),

    async get(id) {
      const def = defById(id)
      return def ? info(def) : null
    },

    async detail(id) {
      const def = defById(id)
      return def ? detailOf(def) : null
    },

    async setEnabled(id, on) {
      const def = defOrThrow(id)
      writeEnabled(id, on)
      if (!on) {
        connects.get(id)?.abort?.abort()
        connects.delete(id)
        dropConnection(id)
      }
      bump(id)
      changed()
      return info(def)
    },

    async install(id) {
      const def = defOrThrow(id)
      if (!def.install) throw new ConnectorInputError(`${def.name} has nothing to download.`)
      if (choice(id) === null) writeEnabled(id, true) // setting it up is wanting it
      startInstall(def)
      return detailOf(def)
    },

    async connect(id) {
      const def = defOrThrow(id)
      if (!def.connect) throw new ConnectorInputError(`${def.name} isn't connected this way.`)
      if (!enabled(id)) writeEnabled(id, true) // connecting it is wanting it
      startConnect(def)
      return detailOf(def)
    },

    async cancelConnect(id) {
      const def = defOrThrow(id)
      const cur = connects.get(id)
      if (cur?.abort) {
        connects.delete(id)
        cur.abort.abort()
        changed()
      }
      return detailOf(def)
    },

    async check(id) {
      const def = defOrThrow(id)
      await checkDef(def, CREATE_CHECK_TIMEOUT)
      changed()
      return info(def)
    },

    async update(id, patch) {
      const def = defOrThrow(id)
      if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is built in: its name, description and how it runs can't be changed.`)
      const row = getRow(id)!
      const name = patch.name !== undefined ? checkName(patch.name) : row.name
      const description = patch.description !== undefined ? checkDescription(patch.description) : row.description
      let transport: SavedTransport | null = null
      if (patch.transport !== undefined) {
        const saved = readTransport(id)
        const next = resolveTransport(patch.transport, saved)
        if (JSON.stringify(next) !== JSON.stringify(saved)) transport = next
      }
      if (transport) writeTransport(id, transport)
      getDb().prepare('UPDATE custom_connector SET name = ?, description = ? WHERE id = ?').run(name, description, id)
      // a new transport means a new server: start it afresh (a rename alone doesn't interrupt anything;
      // the connection reads the name when it needs it)
      if (transport) {
        dropConnection(id)
        kvDelete(`connector.tools.${id}`)
      }
      bump(id)
      changed()
      return detailOf(defOrThrow(id))
    },

    async saveSettings(id, input) {
      const def = defOrThrow(id)
      if (isCustom(def)) throw new ConnectorInputError(`${def.name} has no settings like these; change how it runs instead.`)
      const fields = def.settings ?? []
      if (!fields.length) throw new ConnectorInputError(`${def.name} has nothing to set here.`)
      const byKey = new Map(fields.map((f) => [f.key, f]))
      for (const k of Object.keys(input)) if (!byKey.has(k)) throw new ConnectorInputError(`${def.name} has no setting called "${k}".`)
      const next: Record<string, string> = { ...readValues(id) }
      for (const [k, v] of Object.entries(input)) {
        if (v === null || v === undefined) continue // keep what's saved
        const f = byKey.get(k)!
        if (typeof v !== 'string') throw new ConnectorInputError(`${f.label} should be text.`)
        const value = v.trim()
        if (!value) {
          delete next[k]
          continue
        }
        if (value.length > MAX_SETTING) throw new ConnectorInputError(`${f.label} is too long.`)
        if (f.kind !== 'multiline' && /[\r\n]/.test(value)) throw new ConnectorInputError(`${f.label} has to be on one line.`)
        if (f.kind === 'number' && !(/^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535)) throw new ConnectorInputError(`${f.label} should be a number from 1 to 65535.`)
        const bad = f.validate?.(value)
        if (bad) throw new ConnectorInputError(bad)
        next[k] = value
      }
      await applyValues(def, next)
      // whether they're the right ones, too
      if (enabled(id)) await checkDef(def, CREATE_CHECK_TIMEOUT)
      return detailOf(def)
    },

    async setToolPolicy(id, tool, policy) {
      const def = defOrThrow(id)
      const list = knownTools(def)
      if (list && !list.some((t) => t.name === tool)) throw new ConnectorNotFoundError(`${def.name} has no tool called "${tool}".`)
      if (!tool || tool.length > 200) throw new ConnectorInputError('Unknown tool.')
      const map = policies(id)
      if (policy === 'default') delete map[tool]
      else map[tool] = policy
      writePolicies(id, map)
      bump(id)
      changed()
      return detailOf(def)
    },

    async create(input) {
      const name = checkName(input.name)
      const description = checkDescription(input.description)
      const transport = resolveTransport(input.transport, null)
      const id = slugId(name, (x) => !!getRow(x) || fs.existsSync(connectorDir(x)))
      writeTransport(id, transport)
      try {
        tx(() => {
          getDb().prepare('INSERT INTO custom_connector (id, name, description, icon, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, description, 'plug', now())
          // nothing left over from an earlier connector with the same id
          getDb().prepare('DELETE FROM connector_setting WHERE id = ?').run(id)
          kvDelete(`connector.tools.${id}`)
        })
      } catch (e) {
        removeFiles(id)
        throw e
      }
      log.info(`connector added: ${id}`)
      // nothing left over from a removed connector with the same id (its connection, health, open chats)
      dropConnection(id)
      bump(id)
      lives.set(id, (lives.get(id) ?? 0) + 1)
      const def = defOrThrow(id)
      await checkDef(def, CREATE_CHECK_TIMEOUT)
      changed()
      return detailOf(def)
    },

    async test(input) {
      if ('id' in input) {
        const def = defOrThrow(input.id)
        if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is built in; use Check again instead.`)
        return testTransport(def.name, resolveTransport(input.transport, readTransport(def.id)))
      }
      const name = input.name?.trim().slice(0, LIMITS.name) || 'The connector'
      return testTransport(name, resolveTransport(input.transport, null))
    },

    async remove(id) {
      const def = defOrThrow(id)
      if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is built in and can't be removed; you can turn it off instead.`)
      tx(() => {
        getDb().prepare('DELETE FROM custom_connector WHERE id = ?').run(id)
        getDb().prepare('DELETE FROM connector_setting WHERE id = ?').run(id)
        kvDelete(`connector.tools.${id}`)
      })
      // after the row is gone, so a call still in flight can't start it again
      dropConnection(id)
      bump(id)
      lives.set(id, (lives.get(id) ?? 0) + 1)
      removeFiles(id)
      for (const a of s.agents.list()) {
        if (a.connectors.includes(id)) await s.agents.update(a.id, { connectors: a.connectors.filter((c) => c !== id) })
      }
      log.info(`connector removed: ${id}`)
      changed()
    },

    async tools(ids) {
      const out: ToolDef[] = []
      for (const id of new Set(ids)) {
        const def = defById(id)
        if (!def || !enabled(id)) continue
        const h = await healthOf(def)
        if (h.state === 'needs_setup') continue // "app not running" still lists tools: calls explain the problem
        out.push(...(await toolsFor(def)))
      }
      return out
    },

    revision: (id) => revisions.get(id) ?? 0,

    async readyIds() {
      const all = await Promise.all(
        allDefs()
          .filter(listed)
          .map((d) => info(d)),
      )
      return all.filter((c) => c.state === 'ready' || c.state === 'starting').map((c) => c.id)
    },

    onEvent(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    async start() {
      stopped = false
      const left = endLeftovers()
      if (left.length) log.info(`ended ${left.length} connector program(s) left over from an igor that crashed`)
      const defs = allDefs()
      let i = 0
      for (const def of defs) if (def.events) schedulePoll(def, 5_000 + 2_000 * i++)
      // first run ever: learn each MCP connector's tool list once so the UI and agents see it
      void Promise.all(
        defs.map(async (d) => {
          if (!d.mcp || !enabled(d.id) || cachedTools(d)) return
          if ((await healthOf(d)).state === 'ready') await conn(d).listTools()
        }),
      ).catch((e) => log.debug('warm-up', errMsg(e)))
    },

    async stop() {
      stopped = true
      for (const t of pollTimers.values()) clearTimeout(t)
      pollTimers.clear()
      for (const ac of pollAborts.values()) ac.abort()
      for (const i of [...installs.values(), ...connects.values()]) i.abort?.abort()
      await Promise.allSettled([...[...conns.values()].map((c) => c.stop()), ...CATALOG.map((d) => d.native?.stop?.())])
    },
  }
}
