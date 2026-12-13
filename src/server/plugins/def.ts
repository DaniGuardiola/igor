// A plugin from the index as a connector: how the owner connects it, whether it works, and what runs for it. Its code
// and what its server says are somebody else's: only what has the right shape gets through.
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { FlowField } from '@shared/types'
import type { Manifest } from '@shared/plugin'
import type { Step } from '../../plugin/index'
import {
  connectorDir,
  errMsg,
  fail,
  oauthFile,
  readLinked,
  readValues,
  ready,
  signedOut,
  stopped,
  writeValues,
  type ConnectorDef,
  type EventSource,
  type Health,
  type Linked,
  type McpSpec,
  type NativeTool,
} from '../connectors/common'
import { McpConnection, SignedOutError, type McpConnectionOptions, type McpLaunch } from '../connectors/mcp-client'
import { kvDelete, kvGet, kvSet } from '../db'
import { FlowStopped, type ConnectFlow } from '../flow'
import { logger } from '../log'
import { ownerName, ownerTimezone } from '../owner'
import { schedulerStore } from '../scheduler/scheduler'
import type { Catalogue, IndexEntry } from './catalogue'
import { installed, type Installed } from './installed'
import { revoke, savedProvider, signIn, type SignInTo } from './oauth'
import { launchPlugin } from './sandbox'

const log = logger('plugins')

type Values = Record<string, string>
/** a version that is in use, or one that is about to be */
type Version = Pick<Installed, 'manifest' | 'dir'>

export interface PluginHooks {
  /** it said that the owner isn't signed in, and nothing changed since */
  signedOut(): boolean
  /** why it was pulled, or null */
  pulled(): string | null
  /** a request to its code, where its tools run, too (plugin/protocol.ts) */
  ask(method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>
}

/** a new version gets this long to start beside the old one */
const START_LIMIT = 20_000
const CHECK_LIMIT = 20_000
const WATCH_EVERY = 300
/** of one look; of more than that only the last ones are news */
const MAX_EVENTS = 100
/** the banks of a big country */
const MAX_CHOICES = 3_000

// ── what its code says ──
const Account = z
  .object({
    account: z.string().trim().max(200).nullish(),
    extra: z.string().trim().max(200).nullish(),
    ends: z
      .array(z.object({ on: z.string().refine((on) => !Number.isNaN(Date.parse(on)), 'not a date'), what: z.string().trim().min(1).max(60).optional() }))
      .max(50)
      .optional(),
    values: z.record(z.string(), z.string().max(20_000)).optional(),
  })
  .nullish()
const News = z.object({ since: z.unknown(), events: z.array(z.object({ summary: z.string(), data: z.record(z.string(), z.unknown()) })) }).nullish()
const Asking: z.ZodType<Step> = z.object({
  title: z.string().min(1).max(200),
  detail: z.string().max(1000).optional(),
  action: z.object({ label: z.string().min(1).max(60), url: z.url({ protocol: /^https?$/ }) }).optional(),
  fields: z
    .array(
      z.object({
        key: z.string().min(1).max(40),
        label: z.string().min(1).max(60),
        kind: z.enum(['text', 'secret', 'code', 'file']),
        value: z.string().max(1000).optional(),
        placeholder: z.string().max(200).optional(),
        help: z.string().max(300).optional(),
      }),
    )
    .max(20)
    .optional(),
  choices: z
    .array(z.object({ id: z.string().min(1).max(200), label: z.string().min(1).max(200) }))
    .max(MAX_CHOICES)
    .optional(),
  error: z.string().max(500).optional(),
})

function read<T>(name: string, shape: z.ZodType<T>, said: unknown): T {
  const r = shape.safeParse(said)
  if (r.success) return r.data
  throw new Error(`${name} said something igor doesn’t understand: ${r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ')}`.slice(0, 300))
}

// ── what it asks for ──
function fieldsOf(m: Manifest): FlowField[] {
  const own: [string, { label: string; kind?: FlowField['kind'] }][] = m.oauth?.own
    ? [
        ['clientId', { label: 'Client ID' }],
        ['clientSecret', { label: 'Client secret', kind: 'secret' }],
      ]
    : []
  return [...Object.entries(m.fields ?? {}), ...own].map(([key, f]) => ({ key, ...f, kind: f.kind ?? 'text' }))
}

/** one step, or none when it asks for nothing; with what's there already, but never a secret. A key they have to make first comes before it. */
async function askFields(flow: ConnectFlow, m: Manifest, had: Values, wrong?: string): Promise<Values> {
  if (m.oauth?.own && m.link && !had.clientId)
    await flow.ask({
      title: `${m.name} needs a key of your own`,
      detail: 'Making it takes a few minutes, and gives you a client ID and a client secret.',
      action: m.link,
      choices: [{ id: 'made', label: 'I have them' }],
    })
  const fields = fieldsOf(m).map((f) => (f.kind === 'text' && had[f.key] ? { ...f, value: had[f.key] } : f))
  for (let error = wrong; fields.length;) {
    const values = await flow.ask({ title: `Connect ${m.name}`, fields, action: m.link, error })
    const empty = fields.find((f) => !values[f.key]?.trim())
    if (!empty) return values
    error = `${empty.label} is missing.`
  }
  return {}
}

/** the address of its server: one the owner typed has to be one */
function addressOf(m: Manifest, values: Values): string {
  const url = m.server!.url.replace(/\{(\w+)\}/g, (_, key: string, at: number) => (at ? encodeURIComponent(values[key] ?? '') : (values[key] ?? '').trim().replace(/\/+$/, '')))
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) throw new Error('An address starts with https:// or http://.')
  return url
}

const headersOf = (m: Manifest, values: Values): Values =>
  Object.fromEntries(Object.entries(m.server!.headers ?? {}).map(([name, text]) => [name, text.replace(/\{(\w+)\}/g, (_, key: string) => (values[key] ?? '').trim())]))

const signInTo = (m: Manifest, values: Values): SignInTo => ({
  url: addressOf(m, values),
  name: m.name,
  file: oauthFile(m.id),
  oauth: m.oauth!,
  client: m.oauth!.own ? { id: values.clientId, secret: values.clientSecret } : undefined,
})

// ── running it ──
/** What nobody reads in the log or in an error: all of these values but plain text that was asked for, so also what its code keeps itself. */
function hide(secrets: Set<string>, fields: Pick<FlowField, 'key' | 'kind'>[], values: Values = {}): Set<string> {
  const plain = new Set(['choice', ...fields.flatMap((f) => (f.kind === 'text' ? [f.key] : f.kind === 'file' ? [`${f.key}Name`] : []))])
  for (const [key, value] of Object.entries(values)) if (!plain.has(key)) secrets.add(value)
  return secrets
}
const secretsOf = (m: Manifest, values: Values) => hide(new Set(), fieldsOf(m), values)

const launchCode = ({ manifest: m, dir }: Version, values: Values, secrets = secretsOf(m, values)): Promise<McpLaunch> =>
  launchPlugin({ id: m.id, dir, data: path.join(connectorDir(m.id), 'data'), hosts: m.hosts!, given: { id: m.id, values, owner: { name: ownerName(''), timezone: ownerTimezone() } }, secrets })

/** runs it for this only, beside the one that may be in use */
async function once<T>(m: Manifest, launch: McpConnectionOptions['launch'], use: (c: McpConnection) => Promise<T>, setup?: McpConnectionOptions['setup']): Promise<T> {
  const c = new McpConnection({ id: m.id, name: m.name, launch, setup, requestTimeoutMs: 20_000, log })
  try {
    return await use(c)
  } finally {
    // in the background: whoever cancels doesn't wait for a server that doesn't answer
    void c.dispose()
  }
}

/** Throws when a version doesn't start, or doesn't say what its tools are. */
export async function tryVersion(p: Version, signal = new AbortController().signal): Promise<void> {
  if (p.manifest.hosts)
    await once(
      p.manifest,
      () => launchCode(p, readValues(p.manifest.id) ?? {}),
      (c) => c.listTools(AbortSignal.any([signal, AbortSignal.timeout(START_LIMIT)])),
    )
}

// ── connecting ──
type Connected = Linked & { values: Values; save?(): void }

/** Asks until it works. Nothing of the sign-in that's there changes before `save`. */
async function connectVersion(flow: ConnectFlow, p: Version, had: Values): Promise<Connected> {
  const m = p.manifest
  /** the owner answered something in this round, so asking again can help */
  let asked = false
  // no answer helps one that doesn't start
  await tryVersion(p, flow.signal)
  const tryWith = m.server ? connectServer : m.hosts ? connectCode : async (): Promise<Connected> => ({ account: null, values: {} })
  for (let wrong: string | undefined; ;) {
    const values = await askFields(flow, m, had, wrong)
    asked = fieldsOf(m).length > 0
    if (asked) wrong = undefined
    const ask = (step: Step) => {
      asked = true
      const error = step.error ?? wrong
      wrong = undefined
      return flow.ask({ ...step, error })
    }
    try {
      const is = await tryWith(flow, p, values, ask)
      if (flow.signal.aborted) throw new FlowStopped()
      return is
    } catch (e) {
      if (flow.signal.aborted) throw new FlowStopped()
      if (!asked) throw e
      log.debug(`${m.id}: not connected yet: ${errMsg(e)}`)
      wrong = e instanceof SignedOutError ? 'That didn’t work.' : errMsg(e)
      had = { ...had, ...values }
    }
  }
}

async function connectServer(flow: ConnectFlow, { manifest: m }: Version, values: Values): Promise<Connected> {
  const url = addressOf(m, values)
  const is = m.oauth && (await signIn(flow, signInTo(m, values)))
  await once(
    m,
    () => ({ transport: 'http', url, headers: headersOf(m, values), secrets: secretsOf(m, values), authProvider: is?.provider }),
    (c) => c.listTools(flow.signal),
  )
  return { account: null, values, save: is?.save }
}

async function connectCode(flow: ConnectFlow, p: Version, values: Values, ask: (step: Step) => Promise<Values>): Promise<Connected> {
  const { name } = p.manifest
  const secrets = secretsOf(p.manifest, values)
  const request = (method: string) => z.object({ method: z.literal(method), params: z.record(z.string(), z.unknown()) })
  const setup: McpConnectionOptions['setup'] = (client) => {
    client.setRequestHandler(request('igor/ask'), async ({ params }) => {
      const step = read(name, Asking, params.step)
      const value = await ask(step)
      hide(secrets, step.fields ?? [], value)
      return { value }
    })
    client.setNotificationHandler(request('igor/you'), ({ params }) => flow.you(read(name, Asking, params.step)))
    client.setNotificationHandler(request('igor/working'), ({ params }) => {
      const { title, progress } = read(name, z.object({ title: z.string().min(1).max(200), progress: z.number().min(0).max(1).optional() }), params)
      flow.working(title, progress)
    })
  }
  const first = await once(
    p.manifest,
    () => launchCode(p, values, secrets),
    async (c) => read(name, Account, (await c.request('igor/connect', {}, flow.signal)).value),
    setup,
  )
  const all = { ...values, ...first?.values }
  hide(secrets, fieldsOf(p.manifest), all)
  const then = await once(
    p.manifest,
    () => launchCode(p, all, secrets),
    async (c) => read(name, Account, (await c.request('igor/check', {}, AbortSignal.any([flow.signal, AbortSignal.timeout(CHECK_LIMIT)]))).value),
  )
  return { account: then?.account || first?.account || null, extra: then?.extra || first?.extra || null, ends: then?.ends ?? first?.ends, values: { ...all, ...then?.values } }
}

// ── as a connector ──
const base = (m: Manifest, icon: string, by: string | null, source: string) => ({ id: m.id, name: m.name, description: m.about, manifest: m, icon, by, source })

/** One of the index that the owner doesn't have. Connecting gets it; when that doesn't work out, nothing of it stays. */
export function offeredDef(e: IndexEntry, catalogue: Catalogue): ConnectorDef {
  const { id, name } = e.manifest
  return {
    ...base(e.manifest, e.icon, e.by, e.source),
    health: async () => ready,
    async connect(flow) {
      flow.working(`Getting ${name}`)
      const isNew = !fs.existsSync(connectorDir(id))
      try {
        const p = installed.prepare(e, await catalogue.fetchPack(e, flow.signal))
        const { save, ...is } = await connectVersion(flow, p, {})
        installed.use(id)
        save?.()
        return is
      } catch (err) {
        installed.discard(id)
        // what was there before isn't this try's to throw away
        if (isNew) fs.rmSync(connectorDir(id), { recursive: true, force: true })
        throw err
      }
    },
  }
}

/** One the owner has. */
export function pluginDef(p: Installed, hooks: PluginHooks): ConnectorDef {
  const m = p.manifest
  const { id, name } = m
  const values = () => readValues(id) ?? {}
  /** of the one that runs */
  let secrets = new Set<string>()

  async function health(): Promise<Health> {
    const why = hooks.pulled()
    if (why) return stopped(why)
    const has = values()
    // a new version may ask for more
    if (fieldsOf(m).some((f) => !has[f.key])) return signedOut(`${name} needs more from you now.`, 'Connect again')
    if (hooks.signedOut() || (m.oauth && !savedProvider(signInTo(m, has)))) return signedOut(`Signed out of ${name}.`)
    return ready
  }

  const mcp: McpSpec | undefined = (m.server || m.hosts) && {
    launch() {
      const why = hooks.pulled()
      if (why) throw new Error(why)
      secrets = secretsOf(m, values())
      if (m.hosts) return launchCode(p, values(), secrets)
      const signedIn = m.oauth && savedProvider(signInTo(m, values()))
      if (signedIn === null) throw new SignedOutError(`${name} needs a sign-in.`)
      return { transport: 'http', url: addressOf(m, values()), headers: headersOf(m, values()), secrets, authProvider: signedIn?.provider, fetch: signedIn?.fetch }
    },
  }

  const skills = skillsOf(p)
  return {
    ...base(m, fs.readFileSync(path.join(p.dir, 'icon.svg'), 'utf8'), p.by, p.source),
    health,
    mcp,
    ...(skills && { native: { tools: () => [skills] } }),
    ...(m.hosts && {
      async deepCheck() {
        const h = await health()
        if (h.state !== 'ready') return h
        const is = read(name, Account, (await hooks.ask('igor/check', {}, AbortSignal.timeout(CHECK_LIMIT))).value)
        if (is?.values) writeValues(id, { ...values(), ...is.values })
        hide(secrets, fieldsOf(m), is?.values)
        const was = readLinked(id)
        return is?.account || is?.ends ? { ...ready, linked: { account: is.account ?? was?.account ?? null, extra: is.extra, ends: is.ends ?? was?.ends } } : ready
      },
      ...(m.watch && { events: eventsOf(id, name, m.watch, hooks) }),
    }),
    async connect(flow) {
      const { save, ...is } = await connectVersion(flow, p, values())
      save?.()
      return is
    },
    async disconnect() {
      try {
        if (m.oauth) await revoke(signInTo(m, values()))
        if (m.hosts && !hooks.pulled())
          await once(
            m,
            () => launchCode(p, values()),
            (c) => c.request('igor/disconnect', {}, AbortSignal.timeout(CHECK_LIMIT)),
          )
      } catch (e) {
        log.warn(`${id}: it didn't say goodbye to the service: ${errMsg(e)}`)
      }
    },
  }
}

function eventsOf(id: string, name: string, watch: NonNullable<Manifest['watch']>, hooks: PluginHooks): EventSource {
  const key = `connector.${id}.since`
  return {
    intervalMs: (watch.every ?? WATCH_EVERY) * 1000,
    async poll(emit, signal) {
      const since = kvGet(key)
      const news = read(name, News, (await hooks.ask('igor/watch', { since }, signal)).value)
      if (!news || signal.aborted) return
      // the first time it only says where to begin
      if (since !== null) for (const e of news.events.slice(-MAX_EVENTS)) emit({ source: id, kind: 'news', summary: e.summary.slice(0, 300) || watch.what, data: e.data })
      // only now: what wasn't delivered comes again
      kvSet(key, news.since ?? null)
    },
    onDemand: { wanted: () => schedulerStore.isWatched(id), fromNow: () => kvDelete(key) },
  }
}

/** Its skills are one more tool: the texts an assistant reads when it's about that. */
function skillsOf({ manifest: m, dir }: Version): NativeTool | null {
  const folder = path.join(dir, 'skills')
  if (!fs.existsSync(folder)) return null
  /** by what one asks for: "tides", and "tides/boats.md" for what else is in that folder */
  const texts = new Map<string, string>()
  const about: string[] = []
  for (const file of (fs.readdirSync(folder, { recursive: true }) as string[]).filter((f) => f.endsWith('.md')).sort()) {
    const text = fs.readFileSync(path.join(folder, file), 'utf8')
    const name = file.replace(/\/SKILL\.md$/, '')
    texts.set(name, text)
    const description = name !== file && /^description: *(.+)$/m.exec(text)?.[1]
    if (description) about.push(`${name}: ${description.trim().replace(/^(["'])(.*)\1$/, '$2')}`)
  }
  return {
    name: 'skill',
    description: `How to do things with ${m.name}. Read the one that fits before you start.\n${about.join('\n')}`,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: `One of: ${about.map((a) => a.slice(0, a.indexOf(':'))).join(', ')}; or a file one of them names, like "<skill>/file.md".` } },
      required: ['name'],
      additionalProperties: false,
    },
    run: async ({ name }) => {
      const text = texts.get(String(name))
      return text === undefined ? fail(`There is only: ${[...texts.keys()].join(', ')}.`) : { content: [{ type: 'text', text }] }
    },
  }
}
