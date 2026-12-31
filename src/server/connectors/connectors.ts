// Connector manager: the built-ins (plugins/builtin.ts), the plugins from the index (plugins/def.ts; follow.ts keeps them
// at its version) and the owner's own MCP servers (custom.ts), enabled flags and per-tool policies (connector_setting), what
// each tool does (effectOf), connecting (flow.ts), live state + health, tool defs for agents (MCP servers started lazily, one
// shared process per connector), elicitation → igor approvals, and the no-model event sources (new mail, new chat messages)
// that feed watches. Creating and changing connectors is for the owner's API only (see services.ts).
import { t3Reviews } from './t3'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { ConnectorDetail, ConnectorInfo, ConnectorLink, ConnectorTestResult, ConnectorTool, PluginInfo, ToolEffect, ToolPolicy, ToolWords } from '@shared/types'
import { bus } from '../bus'
import { getDb, kvDelete, kvGet, kvSet, now, tx } from '../db'
import { logger } from '../log'
import type { ConnectorEvent, ConnectorsService, Services } from '../services'
import { bareTool, effectIn, labelOf, popularFirst, toolLabel, toolName, type Manifest } from '@shared/plugin'
import { ownerTimezone } from '../owner'
import { schedulerStore } from '../scheduler/scheduler'
import { mainArg, normalizeToolName, toolWords } from '@shared/tool-labels'
import type { ToolContext, ToolDef, ToolResult } from '../tools/types'
import { BUILTINS, builtinById } from '../plugins/builtin'
import { createCatalogue, type Catalogue } from '../plugins/catalogue'
import { offeredDef, pluginDef, type PluginHooks } from '../plugins/def'
import { createFollow } from '../plugins/follow'
import { installed } from '../plugins/installed'
import { moveBank } from '../plugins/moved'
import {
  broken,
  connectorDir,
  ConnectorInputError,
  ConnectorNotFoundError,
  errMsg,
  oauthFile,
  readLinked,
  writeLinked,
  writeValues,
  type ConnectorDef,
  type EventSource,
  type Health,
  type Linked,
  type McpSpec,
  type NativeTool,
} from './common'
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
  signsIn,
  slugId,
  transportHealth,
  writeTransport,
  type SavedTransport,
} from './custom'
import { Flow, FlowStopped } from '../flow'
import { McpConnection, SignedOutError, type ElicitParams, type McpTool } from './mcp-client'
import { endLeftovers } from './proc'

const log = logger('connectors')
const HEALTH_TTL = 20_000
/** a check that takes longer (a network that swallows everything) doesn't hold up pages and chats: what's known will do */
const PATIENCE = 3_000
/** signing in with what didn't work isn't tried again all the time */
const DOUBTED_TTL = 60_000
const WEEK = 7 * 24 * 60 * 60_000
const ENDINGS_EVERY = 6 * 60 * 60_000
/** looks for news that fail for this long are worth a word */
const BLIND_AFTER = 60 * 60_000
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
/**
 * What a tool does: what the manifest says, else what the server says about it. What says nothing in the owner's own connector
 * counts as speaking for them; in a plugin it's a tool nobody looked at, so it asks, as MCP has it. 'off': not for assistants.
 */
export function effectOf(def: Pick<ConnectorDef, 'manifest'>, t: Pick<McpTool, 'name' | 'annotations'>): ToolEffect | 'off' {
  const known = def.manifest && effectIn(def.manifest, t.name)
  if (known) return known
  if (t.annotations?.readOnlyHint) return 'read'
  if (def.manifest) return t.annotations?.destructiveHint === false ? 'external' : 'destructive'
  return t.annotations?.destructiveHint ? 'destructive' : 'external'
}

/** the rest of what the manifest says about a tool */
function saidOf(def: ConnectorDef, tool: string): { about?: string; line?: string; said?: [string, string] } {
  const t = def.manifest && Object.hasOwn(def.manifest.tools, tool) ? def.manifest.tools[tool] : null
  return t && typeof t === 'object' ? t : {}
}

const labelIn = (def: ConnectorDef, tool: string) => (def.manifest ? labelOf(def.manifest, tool) : toolLabel(tool))

/** "Todoist: moving a project (Home)": as the chat says it, with its main argument when that reads as words. The approval card lists every argument below it. */
function callLine(def: ConnectorDef, tool: string, args: unknown): string {
  const what = mainArg(args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : null)
  const says = saidOf(def, tool).said?.[0] ?? labelIn(def, tool)
  const isNamed = says.toLowerCase().includes(def.name.toLowerCase())
  return `${isNamed ? says : `${def.name}: ${says.charAt(0).toLowerCase()}${says.slice(1)}`}${what ? ` (${what})` : ''}`
}

/** one the owner added themselves may have several tools of the same name behind different starts */
const shortName = (def: ConnectorDef, tool: string) => (def.manifest ? bareTool(def.id, tool) : tool)

function wordsOf(def: ConnectorDef, tool: string): ToolWords {
  const { said } = saidOf(def, tool)
  return { ...(said ? { doing: said[0], done: said[1] } : toolWords(shortName(def, tool), def.manifest?.noun ?? def.name)), from: def.id }
}

/** "Comment: {body}" with the call's arguments in it */
export function fillLine(line: string, args: unknown): string {
  const given = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  return line.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = Object.hasOwn(given, name) ? given[name] : null
    const text = v === null || v === undefined ? '…' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)
    const one = text.replace(/\s+/g, ' ').trim()
    return one.length > 120 ? `${one.slice(0, 119)}…` : one
  })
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

/** what connecting it once more is for; null: it asks for nothing */
function againOf(m: Manifest | null): string | null {
  if (m?.again || m?.fields) return m.again ?? 'Change…'
  return !m || m.builtin || m.hosts || m.oauth ? 'Use another account' : null
}

/** soonest first */
const endings = (linked: Linked | null) => (linked?.ends ?? []).map((e) => ({ at: Date.parse(e.on), what: e.what })).sort((a, b) => a.at - b.at)

/** "5 March", "Friday 5 March", and with its year when that's another one */
function dayOf(at: number, weekday?: 'long') {
  const timeZone = ownerTimezone()
  const year = (t: number) => new Date(t).toLocaleDateString('en-GB', { year: 'numeric', timeZone })
  return new Date(at).toLocaleDateString('en-GB', { weekday, day: 'numeric', month: 'long', year: year(at) === year(Date.now()) ? undefined : 'numeric', timeZone })
}
const endingSays = (name: string, e: { at: number; what?: string }, weekday?: 'long') => `Access to ${e.what ?? name} ${e.at > Date.now() ? 'ends' : 'ended'} on ${dayOf(e.at, weekday)}`

// ── manager ────────────────────────────────────────────────────────────────────────────────────
/** POST /connectors/test: the whole throwaway connection, start to stop */
const TEST_LIMIT = 30_000
/** a connector page for a ready MCP connector whose tools igor hasn't seen yet waits this long for them */
const DETAIL_LIST_TIMEOUT = 8_000
/** a new (or checked) connector gets this long to connect before the answer is that it's still starting */
const CREATE_CHECK_TIMEOUT = 25_000
/** somebody who walked away while connecting something */
const CONNECT_TIMEOUT = 60 * 60_000
/** one that downloads its server first gets longer to be tested (under Cloudflare's 100 s per request) */
const DOWNLOAD_TEST_LIMIT = 90_000
const UI_DESCRIPTION = 300

/** allow-risky: said about a tool that paid or deleted for good already */
type StoredPolicy = Exclude<ToolPolicy, 'default'> | 'allow-risky'
interface ToolSpec {
  name: string
  description: string
  effect: ToolEffect
}

/** looks for news that failed one after the other, up to the last one. Counted in looks: a Mac that slept didn't fail. */
interface Blind {
  since: string
  why: string
  looks: number
  /** the owner was told */
  told: boolean
}
const blindKey = (id: string) => `connector.${id}.blind`
const isLong = (src: EventSource, b: Blind | null) => !!b && b.looks > 1 && b.looks * src.intervalMs >= BLIND_AFTER

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref())

export function createConnectors(s: Services, catalogue: Catalogue = createCatalogue()): ConnectorsService {
  const conns = new Map<string, McpConnection>()
  const health = new Map<string, { at: number; h: Health }>()
  /** quick checks going on: whoever asks meanwhile gets the same answer */
  const checking = new Map<string, Promise<Health>>()
  /** bumped when what's known of a connector is forgotten: a check that started before then is about the old one */
  const forgotten = new Map<string, number>()
  const listeners = new Set<(e: ConnectorEvent) => void>()
  /** connectors that are looked at for news, each with the next look */
  const pollTimers = new Map<string, NodeJS.Timeout>()
  const pollAborts = new Map<string, AbortController>()
  /** when the last look that ended began */
  const lookedAt = new Map<string, number>()
  /** the owner's plugins from the index */
  const plugins = new Map<string, ConnectorDef>()
  /** said that the owner isn't signed in, and nothing changed since */
  const signedOutNow = new Set<string>()
  /** being connected now, or why the last try failed */
  const flows = new Map<string, Flow>()
  /** step numbers never repeat, whatever was cancelled in between */
  let steps = 0
  /** bumped on every owner change that alters what agents get from a connector (see revision()) */
  const revisions = new Map<string, number>()
  /** bumped when a custom connector is created or removed: tools handed out before belong to the old one */
  const lives = new Map<string, number>()
  /** nothing is looked at for news before start() */
  let stopped = true
  let endingTimers: NodeJS.Timeout[] = []

  const changed = () => bus.publish({ type: 'connectors.changed' })
  /** the owner changed this connector: open chats pick up its new tools and rules at their next turn */
  const bump = (id: string) => revisions.set(id, (revisions.get(id) ?? 0) + 1)

  // ── which connectors exist ──
  const hooksOf = (id: string): PluginHooks => ({
    pulled: () => catalogue.pulled(id),
    signedOut: () => signedOutNow.has(id),
    ask: (method, params, signal) => conn(defOrThrow(id)).request(method, params, signal),
  })

  /** the version on the disk is the one in use */
  function usePlugin(id: string) {
    const p = installed.get(id)
    if (p) plugins.set(id, pluginDef(p, hooksOf(id)))
  }
  for (const { manifest } of installed.all()) {
    if (readLinked(manifest.id)) usePlugin(manifest.id)
    // igor was stopped while it was being connected, or disconnected
    else installed.remove(manifest.id)
  }

  /**
   * Every connector: the built-ins in their order, the plugins by name, what's being connected for the first time, then the owner's
   * own by creation time (which keep an id a newer plugin has, too).
   */
  function allDefs(): ConnectorDef[] {
    const own = listRows().map((row) => customDef(row, () => signedOutNow.has(row.id)))
    const theirs = [...plugins.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'))
    const defs = [...BUILTINS, ...theirs.filter((d) => !builtinById.has(d.id)), ...offered().filter((d) => flows.has(d.id))]
    return [...defs.filter((d) => !own.some((o) => o.id === d.id)), ...own]
  }

  /** what's in the index besides */
  function offered(): ConnectorDef[] {
    const own = new Set(listRows().map((r) => r.id))
    return catalogue
      .entries()
      .filter((e) => !own.has(e.manifest.id) && !plugins.has(e.manifest.id))
      .map((e) => offeredDef(e, catalogue))
  }

  function defById(id: string): ConnectorDef | null {
    const row = getRow(id)
    if (row) return customDef(row, () => signedOutNow.has(id))
    const def = builtinById.get(id) ?? plugins.get(id)
    const entry = def ? null : catalogue.find(id)
    return def ?? (entry && offeredDef(entry, catalogue))
  }

  function defOrThrow(id: string): ConnectorDef {
    const def = defById(id)
    if (!def) throw new ConnectorNotFoundError('Plugin not found.')
    return def
  }

  const isCustom = (def: ConnectorDef) => !def.manifest

  /** plugins are on once they're connected; what the owner added is on until they turn it off */
  function enabled(id: string): boolean {
    if (!getRow(id)) return (builtinById.has(id) || plugins.has(id)) && readLinked(id) !== null
    const row = getDb().prepare('SELECT enabled FROM connector_setting WHERE id = ?').get(id) as { enabled: number } | undefined
    return row?.enabled !== 0
  }

  function writeEnabled(id: string, on: boolean) {
    getDb()
      .prepare('INSERT INTO connector_setting (id, enabled) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled')
      .run(id, on ? 1 : 0)
  }

  /** what the owner has: their own, and what is connected or being connected */
  const had = (def: ConnectorDef) => isCustom(def) || enabled(def.id) || flows.has(def.id)

  // ── per-tool policies: connector_setting.config = {"tools": {"<upstream name>": StoredPolicy}} ──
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
    if (t && typeof t === 'object') for (const [k, v] of Object.entries(t)) if (v === 'ask' || v === 'allow' || v === 'allow-risky' || v === 'off') out[k] = v
    return out
  }

  function writePolicies(id: string, map: Record<string, StoredPolicy>) {
    const config: Record<string, unknown> = { ...readConfig(id), tools: map }
    if (!Object.keys(map).length) delete config.tools
    getDb()
      .prepare('INSERT INTO connector_setting (id, enabled, config) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config')
      .run(id, enabled(id) ? 1 : 0, JSON.stringify(config))
  }

  const isRisky = (effect?: ToolEffect) => effect === 'money' || effect === 'destructive'

  /** "Never ask" was said about what a tool did then: one that pays or deletes for good only since goes by the default again */
  function policyNow(stored: StoredPolicy | undefined, effect: ToolEffect): ToolPolicy {
    if (stored === 'allow-risky') return 'allow'
    return !stored || (stored === 'allow' && isRisky(effect)) ? 'default' : stored
  }

  /** why a plugin of the owner's may not run any more, or null */
  const pulled = (id: string) => (plugins.has(id) ? catalogue.pulled(id) : null)

  /** why a tool handed out earlier can't run any more (connector removed, off or pulled, tool turned off), or null */
  function noLongerAllowed(id: string, tool: string, life: number): string | null {
    const def = defById(id)
    if (!def || (lives.get(id) ?? 0) !== life) return 'This plugin was removed, so this was not done.'
    if (!enabled(id)) return `${def.name} ${isCustom(def) ? 'is turned off' : 'isn’t connected any more'}, so this was not done.`
    const why = pulled(id)
    if (why) return `${def.name} was stopped, so this was not done: ${why}`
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
        const p = policyNow(policies(def.id)[tool], t.effect)
        return p === 'ask' || p === 'allow' ? p : undefined
      },
    })
    return out
  }

  // ── health ──
  function forgetHealth(id: string) {
    health.delete(id)
    checking.delete(id)
    doubted.delete(id)
    signedOutNow.delete(id)
    forgotten.set(id, (forgotten.get(id) ?? 0) + 1)
  }

  /** the last thorough check failed (signed out, a wrong password): the quick one, which doesn't look at that, can't overrule it */
  const doubted = new Set<string>()

  async function healthOf(def: ConnectorDef): Promise<Health> {
    const c = health.get(def.id)
    const thorough = !!def.deepCheck && doubted.has(def.id)
    if (c && Date.now() - c.at < (thorough ? DOUBTED_TTL : HEALTH_TTL)) return c.h
    let going = checking.get(def.id)
    if (!going) {
      const mine = lookAt(def, thorough).finally(() => {
        if (checking.get(def.id) === mine) checking.delete(def.id)
      })
      checking.set(def.id, (going = mine))
    }
    return Promise.race([going, sleep(PATIENCE).then(() => health.get(def.id)?.h ?? going)])
  }

  function signOut(id: string) {
    if (signedOutNow.has(id)) return
    forgetHealth(id)
    signedOutNow.add(id)
    changed()
  }

  async function lookAt(def: ConnectorDef, thorough: boolean): Promise<Health> {
    const since = forgotten.get(def.id)
    let h: Health
    try {
      h = thorough ? await def.deepCheck!() : await def.health()
    } catch (e) {
      h = broken(errMsg(e))
    }
    if (forgotten.get(def.id) !== since) return healthOf(def)
    // a thorough one said otherwise meanwhile
    const known = health.get(def.id)
    if (!thorough && def.deepCheck && doubted.has(def.id) && known) return known.h
    if (h.state === 'ready') doubted.delete(def.id)
    noteLinked(def, h)
    const prev = health.get(def.id)?.h
    health.set(def.id, { at: Date.now(), h })
    if (prev && (prev.state !== h.state || prev.detail !== h.detail)) changed()
    return h
  }

  /** a check that saw the account says what it's called now */
  function noteLinked(def: ConnectorDef, h: Health) {
    const was = h.linked && readLinked(def.id)
    if (!was) return
    writeLinked(def.id, h.linked!)
    if (JSON.stringify(was) !== JSON.stringify(readLinked(def.id))) changed()
  }

  /** what it had before (its connection, its cached client, what open chats know of it) is over */
  async function startOver(def: ConnectorDef) {
    void dropConnection(def.id)
    bump(def.id)
    try {
      await def.reset?.()
    } catch (e) {
      log.warn(`${def.id}: starting over failed`, errMsg(e))
    }
    kvDelete(blindKey(def.id))
    syncPolls()
  }

  /** connect in the background; each step arrives as connectors.changed */
  function startConnect(def: ConnectorDef, home: string) {
    const cur = flows.get(def.id)
    if (cur?.step && cur.step.kind !== 'failed') return
    const flow: Flow = new Flow(
      steps,
      () => {
        steps = Math.max(steps, flow.last)
        if (flows.get(def.id) === flow) changed()
      },
      home,
    )
    flows.set(def.id, flow)
    flow.working(`Connecting ${def.name}`)
    let late = false
    const timer = setTimeout(() => {
      late = true
      flow.stop()
    }, CONNECT_TIMEOUT)
    timer.unref()
    void def.connect!(flow)
      .then(async ({ values, ...linked }) => {
        if (flows.get(def.id) !== flow) return
        if (values) writeValues(def.id, values)
        writeLinked(def.id, linked)
        log.info(`${def.id}: connected`)
        usePlugin(def.id)
        const now = defOrThrow(def.id)
        await startOver(now)
        // learns its tools, too
        await checkDef(now, CREATE_CHECK_TIMEOUT)
      })
      .then(() => {
        if (flows.get(def.id) !== flow) return
        flows.delete(def.id)
        changed()
      })
      .catch((e) => {
        if (flows.get(def.id) !== flow) return
        const why = late ? new Error('That took too long. Try again when you have a moment.') : e
        log.warn(`${def.id}: connecting failed: ${errMsg(why)}`)
        if (e instanceof FlowStopped && !late) {
          flows.delete(def.id)
          changed()
        } else flow.fail(why)
      })
      .finally(() => clearTimeout(timer))
  }

  function stopConnect(id: string) {
    const flow = flows.get(id)
    flows.delete(id)
    flow?.stop()
    return !!flow
  }

  const connectable = (id: string): ConnectorDef => {
    const def = defOrThrow(id)
    if (!def.connect) throw new ConnectorInputError(`${def.name} isn’t connected this way.`)
    return def
  }

  function linkOf(def: ConnectorDef, fix: ConnectorLink['fix'] = null): ConnectorLink | undefined {
    if (!def.connect) return undefined
    const linked = readLinked(def.id)
    const until = endings(linked).find((e) => e.at > Date.now())
    return {
      via: def.manifest?.via ?? def.name,
      account: linked?.account ?? null,
      extra: [linked?.extra, until && `until ${dayOf(until.at)}`].filter(Boolean).join(' · ') || null,
      fix,
      again: againOf(def.manifest),
      step: flows.get(def.id)?.step ?? null,
    }
  }

  /** thorough check: deepCheck (or health), then start the MCP server and list its tools */
  async function checkDef(def: ConnectorDef, timeoutMs?: number) {
    // it may be signed in by now, which only a new connection finds out
    if (signedOutNow.has(def.id)) await dropConnection(def.id)
    const since = forgotten.get(def.id)
    let h: Health
    try {
      h = def.deepCheck ? await def.deepCheck() : await def.health()
      if (forgotten.get(def.id) !== since) return
      if (h.state === 'ready' && def.mcp) {
        const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
        try {
          await conn(def).listTools(signal)
        } catch (e) {
          // still starting (a first download can take minutes): it shows as that until it's up or has failed
          if (!signal?.aborted || conn(def).state !== 'starting') h = broken(signal?.aborted ? `${def.name} didn’t answer within ${Math.round(timeoutMs! / 1000)} seconds.` : errMsg(e))
        }
      }
    } catch (e) {
      h = broken(errMsg(e))
    }
    if (forgotten.get(def.id) !== since) return
    if (h.state === 'ready') doubted.delete(def.id)
    else doubted.add(def.id)
    noteLinked(def, h)
    health.set(def.id, { at: Date.now(), h })
  }

  // ── MCP connections ──
  function conn(def: ConnectorDef): McpConnection {
    let c = conns.get(def.id)
    if (!c) {
      // a chat may still have a tool of the version before
      const spec = defById(def.id)?.mcp ?? def.mcp!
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
        onSignedOut: () => signOut(def.id),
      })
      c = created
      conns.set(def.id, c)
    }
    return c
  }

  /**
   * Forget a connector's connection and cached health (its settings changed, it was turned off or
   * removed), and stop looking for news there. The old connection is stopped in the background: a start still in
   * progress (crash backoff, a server that doesn't answer) must not hold up the owner's save. Resolves when it's gone.
   */
  let t3 = t3Reviews()
  async function dropConnection(id: string) {
    if (id === 't3code') t3 = t3Reviews()
    const c = conns.get(id)
    conns.delete(id)
    forgetHealth(id)
    const poll = pollAborts.get(id)
    pollAborts.delete(id)
    poll?.abort()
    await c?.dispose().catch((e) => log.debug(`${id}: stopping the old connection failed`, errMsg(e)))
  }

  async function elicit(captured: ConnectorDef, ctx: ToolContext, params: ElicitParams) {
    if (params.mode === 'url') return { action: 'decline' as const }
    const def = defById(captured.id) ?? captured // its current name
    const message = String(params.message ?? '').trim() || `${def.name} asks for approval.`
    const answer = await s.approvals.request(ctx, {
      toolName: `${def.id}_approval`,
      title: `${def.name}: ${message.split('\n')[0].slice(0, 160)}`,
      detail: message,
      effect: 'destructive',
    })
    if (answer !== 'approved') return { action: answer === 'denied' ? ('decline' as const) : ('cancel' as const) }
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

  const specOf = (def: ConnectorDef, t: Pick<McpTool, 'name' | 'annotations'> & { description: string }): ToolSpec[] => {
    const effect = effectOf(def, t)
    return effect === 'off' ? [] : [{ name: t.name, description: saidOf(def, t.name).about ?? t.description, effect }]
  }

  /** the tools igor knows a connector has (those that are off left out), or null when an MCP server's list hasn't been seen yet */
  function knownTools(def: ConnectorDef): ToolSpec[] | null {
    // one that isn't connected yet has neither
    const list = def.mcp ? cachedTools(def) : def.native ? [] : null
    return list && [...(def.native?.tools() ?? []), ...list].flatMap((t) => specOf(def, t))
  }

  /** until then, what the manifest says */
  const promisedTools = (def: ConnectorDef): ToolSpec[] => Object.keys(def.manifest?.tools ?? {}).flatMap((name) => specOf(def, { name, description: '' }))

  // ── what the API shows ──
  /** the address changes with the picture, so it can be kept for good */
  const iconOf = (def: ConnectorDef) => (def.icon ? `/api/connectors/${def.id}/icon?${createHash('sha256').update(def.icon).digest('hex').slice(0, 8)}` : null)

  async function info(def: ConnectorDef): Promise<ConnectorInfo> {
    const pol = policies(def.id)
    const toolCount = (knownTools(def) ?? promisedTools(def)).filter((t) => pol[t.name] !== 'off').length
    const base = {
      id: def.id,
      name: def.name,
      description: def.description,
      icon: iconOf(def),
      toolCount,
      custom: isCustom(def),
      by: def.by ?? null,
      source: def.source ?? null,
      version: def.manifest?.version ?? null,
      unofficial: def.manifest?.unofficial ?? false,
      try: def.manifest?.try ?? null,
      update: plugins.has(def.id) ? follow.waiting(def.id) : null,
    }
    const link = (fix?: ConnectorLink['fix']) => (def.connect ? { link: linkOf(def, fix) } : {})
    if (!enabled(def.id)) return { ...base, ...link(), state: 'disabled', stateDetail: null }
    const h = await healthOf(def)
    const [first] = endings(readLinked(def.id))
    const ends = first && first.at < Date.now() + WEEK ? { link: linkOf(def, { kind: 'connect', label: 'Renew' }), stateDetail: endingSays(def.name, first) } : null
    if (h.state === 'needs_setup' && ends && first.at < Date.now()) return { ...base, ...ends, state: h.state }
    if (h.state !== 'ready') return { ...base, ...link(h.fix), state: h.state, stateDetail: h.detail }
    const c = def.mcp ? conns.get(def.id) : undefined
    if (c?.state === 'starting') return { ...base, ...link(), state: 'starting', stateDetail: null }
    if (c?.state === 'error') return { ...base, ...link(), state: 'error', stateDetail: c.lastError }
    const blind = polled(def) ? kvGet<Blind>(blindKey(def.id)) : null
    if (blind && isLong(def.events!, blind)) return { ...base, ...link(), state: 'error', stateDetail: `igor can’t look for anything new: ${blind.why}` }
    return { ...base, ...link(), state: 'ready', stateDetail: null, ...ends }
  }

  const infos = () =>
    Promise.all(
      allDefs()
        .filter(had)
        .map((d) => info(d)),
    )

  async function detailOf(def: ConnectorDef): Promise<ConnectorDetail> {
    let base = await info(def)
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
    const promised = promisedTools(def)
    const tools: ConnectorTool[] = (list ?? promised).map((t) => ({
      name: t.name,
      label: labelIn(def, t.name),
      description: trimDescription(t.description, UI_DESCRIPTION),
      effect: t.effect,
      policy: policyNow(pol[t.name], t.effect),
    }))
    const transport = isCustom(def) ? readTransport(def.id) : null
    return { ...base, tools, toolsKnown: list !== null || promised.length > 0, hosts: def.manifest?.hosts ?? [], transport: transport ? maskTransport(transport) : null }
  }

  // ── tools for agents ──
  type ToolCode = Pick<ToolDef, 'description' | 'inputSchema' | 'timeoutMs' | 'describe' | 'run'>

  function nativeCode(def: ConnectorDef, t: NativeTool): ToolCode {
    const { deadline, registry } = nativeTimeouts(t)
    return {
      description: t.description,
      inputSchema: t.inputSchema,
      timeoutMs: registry,
      describe: t.describe,
      run: (args, ctx) => withDeadline(def.name, t.run(args, ctx), ctx.signal, deadline),
    }
  }

  function mcpCode(def: ConnectorDef, t: McpTool): ToolCode {
    const spec = def.mcp!
    return {
      description: spec.descriptions?.[t.name]?.(t.description) ?? t.description,
      inputSchema: t.inputSchema,
      timeoutMs: mcpRegistryTimeout(spec),
      describe: spec.describe?.[t.name],
      run: async (args, ctx) => {
        const r = await conn(def).callTool(t.name, args, ctx, spec.timeoutMs)
        if (def.manifest?.id === 't3code') t3.observe(t.name, args, ctx.agentId, r)
        const fix = spec.transform?.[t.name]
        if (!fix) return r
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
    let list = def.mcp ? cachedTools(def) : []
    if (!list) {
      try {
        list = await conn(def).listTools()
      } catch (e) {
        log.warn(`${def.id}: no tools (${errMsg(e)})`)
        list = []
      }
    }
    /** with what the manifest and the owner say about it */
    const give = (t: Pick<McpTool, 'name' | 'annotations'>, code: ToolCode): ToolDef[] => {
      const effect = effectOf(def, t)
      if (effect === 'off') return []
      const { about, line } = saidOf(def, t.name)
      const tool: ToolDef = {
        ...code,
        name: toolName(def.id, t.name),
        origin: def.id,
        description: trimDescription(about ?? code.description),
        effect,
        words: wordsOf(def, t.name),
        review: def.manifest?.id === 't3code' ? (args, agent) => t3.review(t.name, args, agent) : undefined,
        describe: line ? (args) => fillLine(line, args) : (code.describe ?? ((args) => callLine(def, t.name, args))),
      }
      const d = withPolicy(def, t.name, tool, pol[t.name])
      return d ? [d] : []
    }
    return [...(def.native?.tools() ?? []).flatMap((t) => give(t, nativeCode(def, t))), ...list.flatMap((t) => give(t, mcpCode(def, t)))]
  }

  // ── throwaway test connection ──
  async function testTransport(name: string, t: SavedTransport): Promise<ConnectorTestResult> {
    const h = transportHealth(t)
    if (h.state !== 'ready') return { ok: false, tools: [], error: h.detail, signIn: false }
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
      return { ok: true, tools: tools.map((x) => ({ name: x.name, description: trimDescription(x.description, UI_DESCRIPTION) })), error: null, signIn: false }
    } catch (e) {
      return {
        ok: false,
        tools: [],
        error: ac.signal.aborted ? `${name} didn’t answer within ${Math.round(limit / 1000)} seconds.${downloads(t) ? ' It may still be downloading: try again in a moment.' : ''}` : errMsg(e),
        // with a key in its headers it's the key that's wrong
        signIn: e instanceof SignedOutError && signsIn(t),
      }
    } finally {
      clearTimeout(timer)
      // stop() waits for a start still in progress, then closes it: always cleaned up, even after we answer
      await Promise.race([c.stop().catch(() => {}), sleep(2_500)])
    }
  }

  // ── event sources ──
  function emit(e: ConnectorEvent) {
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
    const began = Date.now()
    const ac = new AbortController()
    pollAborts.set(def.id, ac)
    // it was disconnected, or is looked at afresh
    const isOver = () => stopped || pollAborts.get(def.id) !== ac
    const deadline = setTimeout(() => ac.abort(), Math.min(src.intervalMs * 2, 120_000))
    try {
      const h = await healthOf(def)
      if (isOver()) return
      if (h.state !== 'ready') throw new Error(h.detail ?? 'It isn’t working right now.')
      await src.poll(emit, ac.signal)
      if (isOver()) return
      lookedAt.set(def.id, began)
      if (!kvGet(blindKey(def.id))) return
      log.info(`${def.id} events: working again`)
      kvDelete(blindKey(def.id))
      changed()
    } catch (e) {
      if (isOver()) return
      lookedAt.set(def.id, began)
      couldNotLook(def, src, ac.signal.aborted ? `${def.name} didn’t answer in time.` : errMsg(e))
    } finally {
      clearTimeout(deadline)
      if (pollAborts.get(def.id) === ac) pollAborts.delete(def.id)
    }
  }

  /** One failed look is nothing. When it goes on, its page says so, and a chat does once if an assistant waits for something there. */
  function couldNotLook(def: ConnectorDef, src: EventSource, why: string) {
    const was = kvGet<Blind>(blindKey(def.id))
    if (was?.why !== why) log.warn(`${def.id} events: ${why}`)
    const is: Blind = { since: was?.since ?? now(), why: why.slice(0, 300), looks: (was?.looks ?? 0) + 1, told: was?.told ?? false }
    if (isLong(src, is) && !is.told) is.told = tellBlind(def)
    kvSet(blindKey(def.id), is)
    if (isLong(src, is) && !isLong(src, was)) changed()
  }

  function tellBlind(def: ConnectorDef): boolean {
    const watches = schedulerStore.watchesOn(def.id)
    if (!watches.length) return false
    const what = watches.slice(0, 3).map((w) => `“${w.description}”`)
    if (watches.length > 3) what.push(`${watches.length - 3} more`)
    return tellOwner(
      def.id,
      `igor can’t look at ${def.name}`,
      `So it isn’t watching for ${new Intl.ListFormat('en-GB').format(what)}.`,
      s.agents.list().filter((a) => watches.some((w) => w.agentId === a.id)),
    )
  }

  /** it's connected, has news, and somebody wants to know */
  function polled(def: ConnectorDef | null): def is ConnectorDef & { events: EventSource } {
    return !!def?.events && enabled(def.id) && (def.events.onDemand?.wanted() ?? true)
  }

  function schedulePoll(id: string, delay: number) {
    const t = setTimeout(async () => {
      const def = defById(id)
      if (polled(def)) await pollOnce(def).catch((e) => log.error(`${id} events crashed`, e))
      // not when it was disconnected or started afresh meanwhile
      if (pollTimers.get(id) !== t) return
      const now = defById(id)
      if (polled(now)) schedulePoll(id, now.events.intervalMs)
      else pollTimers.delete(id)
    }, delay)
    t.unref()
    pollTimers.set(id, t)
  }

  function lookNow(id: string) {
    pollAborts.get(id)?.abort()
    pollAborts.delete(id)
    clearTimeout(pollTimers.get(id))
    if (!stopped) schedulePoll(id, 0)
  }

  /** what is connected and has news is looked at, the rest isn't (any more) */
  function syncPolls() {
    if (stopped) return
    const defs = allDefs().filter(polled)
    for (const [id, t] of pollTimers) {
      if (defs.some((d) => d.id === id)) continue
      pollAborts.get(id)?.abort()
      pollAborts.delete(id)
      clearTimeout(t)
      pollTimers.delete(id)
    }
    let i = 0
    for (const def of defs) if (!pollTimers.has(def.id)) schedulePoll(def.id, 5_000 + 2_000 * i++)
  }

  // ── plugins from the index ──
  const follow = createFollow({
    catalogue,
    busy: (id) => (conns.get(id)?.busy ?? 0) > 0,
    replaced(id) {
      usePlugin(id)
      kvDelete(`connector.tools.${id}`)
      void startOver(plugins.get(id)!)
      changed()
    },
    pulled({ manifest: { id, name } }, why) {
      void dropConnection(id)
      bump(id)
      changed()
      if (why) tellOwner(id, `${name} was stopped`, why)
    },
    changed,
  })

  /** in the chat of one assistant that uses it, one on Matrix if there is one */
  function tellOwner(id: string, title: string, note?: string, agents = s.agents.list()) {
    const mine = agents.filter((a) => a.connectors.includes(id))
    const who = mine.find((a) => s.matrix.status(a.id)?.roomId) ?? mine[0]
    if (who)
      s.conversation.deliver(who.mainThreadId, { role: 'system', parts: [{ type: 'action', action: 'open_connector', target: id, title, ...(note ? { note } : {}) }], source: 'system', push: true })
    return !!who
  }

  /** A yes that's about to run out is said once in a chat: that reaches the owner's phone, too. */
  async function sayEndings() {
    for (const def of allDefs()) {
      if (!enabled(def.id) || !endings(readLinked(def.id)).length || pulled(def.id)) continue
      // it may have ended, or been renewed, without igor
      const h = await (def.deepCheck ?? def.health)().catch(() => null)
      if (h) noteLinked(def, h)
      const key = `connector.${def.id}.ends`
      const said = kvGet<string[]>(key) ?? []
      const keyOf = (e: { at: number; what?: string }) => `${new Date(e.at).toISOString().slice(0, 10)} ${e.what ?? ''}`
      const soon = endings(readLinked(def.id)).filter((e) => e.at > Date.now() && e.at < Date.now() + WEEK && !said.includes(keyOf(e)))
      const [first, ...more] = soon.map((e) => endingSays(def.name, e, 'long'))
      if (first && tellOwner(def.id, first, more.join('. '))) kvSet(key, [...said, ...soon.map(keyOf)].slice(-50))
    }
  }

  async function bankMoves() {
    // being connected, it gets its plugin there
    if (stopped || flows.has('bank') || !(await moveBank(catalogue))) return
    usePlugin('bank')
    bump('bank')
    changed()
  }

  return {
    list: infos,

    async plugins() {
      // what's new in it comes as connectors.changed
      void catalogue.refresh()
      const builtins = allDefs().filter((d) => builtinById.has(d.id))
      return [...builtins, ...offered()]
        .filter((d) => !had(d))
        .sort((a, b) => popularFirst(a.id, b.id))
        .map((d): PluginInfo => ({
          id: d.id,
          name: d.name,
          description: d.description,
          icon: iconOf(d)!,
          category: d.manifest!.category,
          by: d.by ?? null,
          unofficial: d.manifest!.unofficial ?? false,
        }))
    },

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
      if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is connected or it isn’t: connect or disconnect it instead.`)
      writeEnabled(id, on)
      if (!on) void dropConnection(id)
      bump(id)
      changed()
      return info(def)
    },

    async connect(id, home) {
      const def = connectable(id)
      const why = pulled(id)
      if (why) throw new ConnectorInputError(why)
      startConnect(def, home)
      return detailOf(def)
    },

    async answerConnect(id, n, values) {
      const def = connectable(id)
      if (!flows.get(id)?.answer(n, values)) throw new ConnectorInputError('That question is over. Look at what it asks now.')
      return detailOf(def)
    },

    async actConnect(id, n) {
      const def = connectable(id)
      if (!(await flows.get(id)?.perform(n))) throw new ConnectorInputError('That step is over. Look at what it needs now.')
      return detailOf(def)
    },

    async cancelConnect(id) {
      const def = connectable(id)
      if (stopConnect(id)) changed()
      return detailOf(def)
    },

    async openApp(id) {
      const def = connectable(id)
      if (!def.open) throw new ConnectorInputError(`${def.name} has no app to open.`)
      await def.open()
    },

    async disconnect(id) {
      const def = connectable(id)
      if (isCustom(def)) throw new ConnectorInputError(`${def.name} is yours: remove it instead.`)
      stopConnect(id)
      // first what its tools run on, then its sign-in
      await Promise.race([dropConnection(id), sleep(4_000)])
      try {
        await def.disconnect?.()
      } finally {
        // the next account there is another one
        writePolicies(id, Object.fromEntries(Object.entries(policies(id)).filter(([, p]) => !p.startsWith('allow'))))
        if (builtinById.has(id)) writeLinked(id, null)
        else {
          plugins.delete(id)
          fs.rmSync(connectorDir(id), { recursive: true, force: true })
          installed.remove(id)
          for (const key of [`connector.tools.${id}`, `connector.${id}.since`, `connector.${id}.pulled`, `connector.${id}.ends`]) kvDelete(key)
        }
        log.info(`${id}: disconnected`)
        await startOver(def)
        changed()
      }
      // one that isn't in the index any more is gone for good
      return detailOf(defById(id) ?? def)
    },

    async check(id) {
      const def = defOrThrow(id)
      await checkDef(def, CREATE_CHECK_TIMEOUT)
      if (kvGet(blindKey(id))) lookNow(id)
      changed()
      return info(def)
    },

    async update(id, patch) {
      const def = defOrThrow(id)
      if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is a plugin: its name, description and how it runs can’t be changed.`)
      const row = getRow(id)!
      const name = patch.name !== undefined ? checkName(patch.name) : row.name
      const description = patch.description !== undefined ? checkDescription(patch.description) : row.description
      let transport: SavedTransport | null = null
      if (patch.transport !== undefined) {
        const saved = readTransport(id)
        const next = resolveTransport(patch.transport, saved)
        if (JSON.stringify(next) !== JSON.stringify(saved)) transport = next
        // signed in there, not here
        if (next.kind !== 'url' || saved?.kind !== 'url' || next.url !== saved.url) fs.rmSync(oauthFile(id), { force: true })
      }
      if (transport) writeTransport(id, transport)
      getDb().prepare('UPDATE custom_connector SET name = ?, description = ? WHERE id = ?').run(name, description, id)
      // a new transport means a new server: start it afresh (a rename alone doesn't interrupt anything;
      // the connection reads the name when it needs it)
      if (transport) {
        void dropConnection(id)
        kvDelete(`connector.tools.${id}`)
      }
      bump(id)
      changed()
      return detailOf(defOrThrow(id))
    },

    async takeUpdate(id, lines) {
      defOrThrow(id)
      await follow.take(id, lines)
      return detailOf(defOrThrow(id))
    },

    icon: (id) => defById(id)?.icon ?? null,

    async setToolPolicy(id, tools, policy) {
      const def = defOrThrow(id)
      const list = knownTools(def)
      const nope = list && tools.find((name) => !list.some((t) => t.name === name))
      if (nope) throw new ConnectorNotFoundError(`${def.name} has no tool called "${nope}".`)
      const map = policies(id)
      for (const tool of tools) {
        if (policy === 'default') delete map[tool]
        else if (policy === 'allow' && isRisky((list ?? promisedTools(def)).find((t) => t.name === tool)?.effect)) map[tool] = 'allow-risky'
        else map[tool] = policy
      }
      writePolicies(id, map)
      bump(id)
      changed()
      return detailOf(def)
    },

    async create(input) {
      const name = checkName(input.name)
      const description = checkDescription(input.description)
      const transport = resolveTransport(input.transport, null)
      const id = slugId(name, (x) => !!getRow(x) || !!defById(x) || catalogue.pulled(x) !== null || fs.existsSync(connectorDir(x)))
      writeTransport(id, transport)
      try {
        tx(() => {
          getDb().prepare('INSERT INTO custom_connector (id, name, description, created_at) VALUES (?, ?, ?, ?)').run(id, name, description, now())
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
      void dropConnection(id)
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
        if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is a plugin; use Check again instead.`)
        return testTransport(def.name, resolveTransport(input.transport, readTransport(def.id)))
      }
      const name = input.name?.trim().slice(0, LIMITS.name) || 'The plugin'
      return testTransport(name, resolveTransport(input.transport, null))
    },

    async remove(id) {
      const def = defOrThrow(id)
      if (!isCustom(def)) throw new ConnectorInputError(`${def.name} is a plugin and can’t be removed; you can disconnect it instead.`)
      stopConnect(id)
      tx(() => {
        getDb().prepare('DELETE FROM custom_connector WHERE id = ?').run(id)
        getDb().prepare('DELETE FROM connector_setting WHERE id = ?').run(id)
        kvDelete(`connector.tools.${id}`)
      })
      // after the row is gone, so a call still in flight can't start it again
      void dropConnection(id)
      bump(id)
      lives.set(id, (lives.get(id) ?? 0) + 1)
      // it has read its sign-in by the time that's gone
      void def.disconnect?.()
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
        if (!def || !enabled(id) || pulled(id)) continue
        const h = await healthOf(def)
        if (h.state === 'needs_setup') continue // "app not running" still lists tools: calls explain the problem
        out.push(...(await toolsFor(def)))
      }
      return out
    },

    revision: (id) => revisions.get(id) ?? 0,

    words(name) {
      const called = normalizeToolName(name)
      const def = called.includes('_') ? defById(called.slice(0, called.indexOf('_'))) : null
      if (!def) return null
      const tool = (knownTools(def) ?? promisedTools(def)).find((t) => toolName(def.id, t.name) === called)
      return wordsOf(def, tool?.name ?? called.slice(def.id.length + 1))
    },

    watchable: (ids) =>
      ids.flatMap((id) => {
        const def = defById(id)
        return def?.events && def.manifest?.watch && enabled(id) ? [{ id, watch: def.manifest.watch }] : []
      }),

    watching(id) {
      const news = defById(id)?.events?.onDemand
      // the rest are looked at all the time
      if (!news) return
      news.fromNow()
      kvDelete(blindKey(id))
      lookNow(id)
    },
    watchingAgain: syncPolls,

    lookedUntil(id, at) {
      const def = defById(id)
      if (!polled(def)) return { since: null, why: 'It isn’t connected.' }
      if ((lookedAt.get(id) ?? 0) < Date.parse(at)) return false
      const blind = kvGet<Blind>(blindKey(id))
      return blind ? isLong(def.events, blind) && blind : true
    },

    async readyIds() {
      return (await infos()).filter((c) => c.state === 'ready' || c.state === 'starting').map((c) => c.id)
    },

    onEvent(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    async start() {
      stopped = false
      const left = endLeftovers()
      if (left.length) log.info(`ended ${left.length} connector program(s) left over from an igor that crashed`)
      await bankMoves()
      catalogue.onChange(() => void bankMoves())
      syncPolls()
      follow.start()
      // first what they run on may still be starting
      endingTimers = [setTimeout(() => void sayEndings(), 60_000), setInterval(() => void sayEndings(), ENDINGS_EVERY)]
      for (const t of endingTimers) t.unref()
      // first run ever: learn each MCP connector's tool list once so the UI and agents see it
      void Promise.all(
        allDefs().map(async (d) => {
          if (!d.mcp || !enabled(d.id) || cachedTools(d)) return
          if ((await healthOf(d)).state === 'ready') await conn(d).listTools()
        }),
      ).catch((e) => log.debug('warm-up', errMsg(e)))
    },

    async stop() {
      stopped = true
      follow.stop()
      endingTimers.forEach(clearTimeout)
      for (const t of pollTimers.values()) clearTimeout(t)
      pollTimers.clear()
      for (const ac of pollAborts.values()) ac.abort()
      for (const id of flows.keys()) stopConnect(id)
      await Promise.allSettled([...[...conns.values()].map((c) => c.stop()), ...BUILTINS.map((d) => d.native?.stop?.())])
    },
  }
}
