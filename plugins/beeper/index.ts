// Beeper: chats across networks through Beeper Desktop's built-in MCP server (Streamable HTTP,
// bearer token) and its API for marking chats read, plus a no-model event source that polls
// Beeper's message search for new messages from others.
import fs from 'node:fs'
import path from 'node:path'
import { kvDelete, kvGet, kvSet } from '@server/db'
import type { ConnectFlow } from '@server/flow'
import { logger } from '@server/log'
import { apps } from '@server/open-browser'
import type { ConnectorEvent } from '@server/services'
import { text, type ToolResult } from '@server/tools/types'
import { getThrough, openApp } from '@server/connectors/app-steps'
import { approve } from '@server/connectors/approve'
import { broken, builtin, closed, downloadDir, errMsg, fetchWithTimeout, readValues, ready, safeFileName, signedOut, type Health, type Linked, type NativeTool } from '@server/connectors/common'
import { ownerName } from '@server/owner'
import icon from './icon.svg' with { type: 'text' }
import manifest from './igor.json'

const log = logger('beeper')
const ID = 'beeper'
const BEEPER = { id: 'com.automattic.beeper.desktop', file: 'Beeper Desktop' }
const CHECKPOINT_KEY = 'connector.beeper.watch'
/** how far back each poll looks (bridges can deliver late); the seen-set dedupes the overlap */
const OVERLAP_MS = 15 * 60_000

const savedToken = () => readValues(ID)?.token ?? null

// ── finding it ─────────────────────────────────────────────────────────────────────────────────
/** Beeper takes the first free one of these. An object, so that tests can have their own. */
export const ports = { first: 23373, last: 23423 }
/** where it was the last time */
let base: URL | null = null

async function answersAt(port: number): Promise<{ url: URL; on: boolean } | null> {
  const url = new URL(`http://127.0.0.1:${port}`)
  try {
    const res = await fetchWithTimeout(new URL('/v1/info', url), { timeoutMs: 1500, what: 'Beeper' })
    const v = (await res.json()) as { app?: { bundle_id?: string }; code?: string; message?: string }
    // with connections off it says that to everything
    if (res.status === 404 && v.code === 'disabled' && /beeper/i.test(v.message ?? '')) return { url, on: false }
    return v.app?.bundle_id === BEEPER.id ? { url, on: true } : null
  } catch {
    return null
  }
}

/** what keeps igor out before it's about igor */
type Missing = 'absent' | 'closed' | 'signedOut' | 'off'

async function find(): Promise<URL | Exclude<Missing, 'signedOut'>> {
  let found = await answersAt(Number(base?.port || ports.first))
  found ??= (await Promise.all(Array.from({ length: ports.last - ports.first + 1 }, (_, i) => answersAt(ports.first + i)))).find((x) => x) ?? null
  base = found?.on ? found.url : null
  if (!found) return (await apps.installed(BEEPER)) ? 'closed' : 'absent'
  return base ?? 'off'
}

/** Without igor's token: signed in it wants one, signed out it says so. (An older Beeper doesn't know the question.) */
async function needsLogin(at: URL): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(new URL('/v1/app/setup', at), { timeoutMs: 1500, what: 'Beeper' })
    return res.ok && ((await res.json()) as { state?: string }).state === 'needs-login'
  } catch {
    return false
  }
}

async function look(): Promise<URL | Missing> {
  const at = await find()
  return at instanceof URL && (await needsLogin(at)) ? 'signedOut' : at
}

const WRONG: Record<Missing, Health> = {
  absent: signedOut('Beeper isn’t on your Mac any more.', 'Fix it'),
  closed: closed('Beeper is closed.', 'Open Beeper'),
  signedOut: closed('Beeper is signed out. Sign in there.', 'Open Beeper'),
  off: closed('Beeper doesn’t let apps in. Turn on “Allow connections” there, in Settings, Integrations.', 'Open Beeper'),
}

// ── asking it ──────────────────────────────────────────────────────────────────────────────────
class Refused extends Error {
  constructor() {
    super('Beeper doesn’t let igor in any more.')
  }
}

/** a GET, or with `body` a POST */
async function call<T>(at: URL, token: string, path: string, { body, timeoutMs = 2500, signal }: { body?: object; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetchWithTimeout(new URL(path, at), {
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    timeoutMs,
    what: 'Beeper',
    signal,
  })
  if (res.status === 401) throw new Refused()
  if (!res.ok) throw new Error(`Beeper couldn’t answer that (${res.status}).`)
  return (await res.json()) as T
}

/** what its person calls a chat */
async function chatName(id: unknown): Promise<string> {
  const token = savedToken()
  const chat = base && token && (await call<{ title?: string }>(base, token, `/v1/chats/${encodeURIComponent(String(id))}`).catch(() => null))
  return (chat && chat.title) || 'a chat'
}

interface BeeperAccount {
  accountID?: string
  network?: string
  bridge?: { type?: string }
  user?: { id?: string; username?: string; email?: string }
  status?: string
}
/** what the owner allowed when they said yes; `exp` in seconds */
interface Access {
  scope?: string
  exp?: number
}

const and = (names: string[]) => new Intl.ListFormat('en-GB').format(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)

/** Pure: whose Beeper it is, with which chats and limits. Exported for tests. */
export function linkedFrom(accounts: BeeperAccount[], access: Access): Linked {
  const own = accounts.find((a) => a.accountID === 'matrix') ?? accounts.find((a) => a.network === 'Beeper')
  const networks = (down: boolean) => {
    const some = accounts.filter((a) => a !== own && a.network !== 'Beeper' && a.status !== 'disabled' && /_required$|^disconnected$/.test(a.status ?? '') === down)
    return and([...new Set(some.map((a) => a.network || (a.bridge?.type ?? '').replace(/^./, (c) => c.toUpperCase())).filter(Boolean))])
  }
  const down = networks(true)
  const extra = [networks(false), down && `${down} disconnected`, access.scope !== undefined && !access.scope.split(' ').includes('write') && 'can’t send']
  return {
    account: own?.user?.email || own?.user?.username || own?.user?.id || null,
    extra: extra.filter(Boolean).join(' · ') || null,
    ends: access.exp ? [{ on: new Date(access.exp * 1000).toISOString() }] : [],
    matrixId: own?.user?.id ?? null,
  }
}

/** What igor may do there, and for whom. Throws Refused. */
async function letIn(at: URL, token: string): Promise<Health> {
  // only a no counts: an older Beeper may not have these
  const ask = <T>(path: string) =>
    call<T>(at, token, path).catch((e) => {
      if (e instanceof Refused) throw e
      log.debug(`${path}: ${errMsg(e)}`)
      return null
    })
  const [access, accounts] = await Promise.all([ask<Access>('/oauth/userinfo'), ask<BeeperAccount[]>('/v1/accounts')])
  if (access?.exp && access.exp * 1000 <= Date.now()) throw new Refused()
  return { ...ready, ...(Array.isArray(accounts) ? { linked: linkedFrom(accounts, access ?? {}) } : {}) }
}

async function health(): Promise<Health> {
  const at = await find()
  if (typeof at === 'string') return WRONG[at]
  const token = savedToken()
  try {
    if (!token) throw new Refused()
    const h = await letIn(at, token)
    return !h.linked?.account && (await needsLogin(at)) ? WRONG.signedOut : h
  } catch (e) {
    if (!(e instanceof Refused)) return broken('Beeper isn’t answering.')
    return (await needsLogin(at)) ? WRONG.signedOut : signedOut(e.message, 'Connect again')
  }
}

/** igor's entry under Approved connections goes; best effort, as what igor had is forgotten either way */
async function revoke(token: string) {
  const at = base ?? (await find())
  if (typeof at === 'string') return
  await fetchWithTimeout(new URL('/oauth/revoke', at), { method: 'POST', body: new URLSearchParams({ token, token_type_hint: 'access_token' }), timeoutMs: 2500, what: 'Beeper' }).catch((e) =>
    log.warn(`couldn't give back the old access: ${errMsg(e)}`),
  )
}

// ── connecting it ──────────────────────────────────────────────────────────────────────────────
const open = () => openApp(BEEPER, 'Beeper')
const openBeeper = { label: 'Open Beeper', run: open }
/** until the browser's page has asked Beeper; before that it would end up on top */
const TO_FRONT = 1500

async function connect(flow: ConnectFlow) {
  const at = await getThrough<Missing, URL>(flow, look, {
    absent: { title: 'Get Beeper', detail: 'igor uses its app on your Mac.', action: { label: 'Get Beeper', url: 'https://www.beeper.com/download' } },
    closed: { title: 'Open Beeper', action: openBeeper },
    signedOut: { title: 'Sign in to Beeper', detail: 'In its app on your Mac.', action: openBeeper },
    off: { title: 'Let apps into Beeper', detail: 'Settings, Integrations, “Allow connections”.', action: openBeeper },
  })
  let front: NodeJS.Timeout | undefined
  const token = await approve({
    app: 'Beeper',
    base: at,
    scope: 'read write',
    signal: flow.signal,
    // Beeper itself gives up after 2 minutes
    timeoutMs: 125_000,
    asked() {
      flow.you({ title: 'Say yes in Beeper', detail: 'On your Mac. Pick Never for “Expires in”.', action: openBeeper })
      front = setTimeout(() => void apps.open(BEEPER), TO_FRONT)
    },
  }).finally(() => clearTimeout(front))
  try {
    flow.working('Connecting Beeper')
    const { linked } = await letIn(at, token)
    flow.working('Connecting Beeper') // not when it was cancelled meanwhile
    const old = savedToken()
    if (old) void revoke(old)
    return { account: null, ...linked, values: { token } }
  } catch (e) {
    void revoke(token)
    throw e
  }
}

interface BeeperMessage {
  id: string
  chatID: string
  senderID?: string
  senderName?: string
  timestamp: string
  type?: string
  text?: string
  isSender?: boolean
  isDeleted?: boolean
  isHidden?: boolean
  linkedMessageID?: string
  attachments?: { type?: string; fileName?: string; mimeType?: string }[]
}
interface SearchPage {
  items: BeeperMessage[]
  /** `localChatID`: the short one its tools give for the same chat, "12" */
  chats?: Record<string, { title?: string; type?: string; network?: string; localChatID?: string | null }>
  hasMore?: boolean
  oldestCursor?: string | null
}
interface Checkpoint {
  since: string
  seen: string[]
  /**
   * Older stretches a poll couldn't read in full (more than MAX_PAGES pages of new messages, e.g.
   * after igor or Beeper was down); later polls keep walking back through them until done.
   */
  backfill?: { from: string; to: string }[]
}
export type { Checkpoint as BeeperCheckpoint, SearchPage as BeeperSearchPage }

/** pages of 20 per search pass; pages come newest-first */
const MAX_PAGES = 5
/** backfill windows walked per poll (each up to MAX_PAGES pages) */
const BACKFILL_PER_POLL = 2
const MAX_BACKFILL = 10

const clip = (s: string | undefined, n: number) => (!s ? '' : s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/** Pure: turn a search page into events, given what was already seen. Exported for tests. */
export function newMessageEvents(page: SearchPage, seen: Set<string>, sinceMs: number): ConnectorEvent[] {
  const out: ConnectorEvent[] = []
  for (const m of page.items) {
    if (seen.has(m.id) || m.isSender || m.isDeleted || m.isHidden) continue
    if (m.type === 'REACTION' || m.type === 'NOTICE') continue
    if (Date.parse(m.timestamp) < sinceMs) continue
    const chat = page.chats?.[m.chatID]
    const chatName = chat?.title ?? ''
    const sender = m.senderName ?? m.senderID ?? 'someone'
    const text = clip(m.text, 1000)
    const where = chat?.type === 'single' || !chatName || chatName === sender ? '' : ` in ${chatName}`
    out.push({
      source: ID,
      kind: 'message-received',
      summary: `Message from ${sender}${where}: ${clip(text, 140) || `[${(m.type ?? 'message').toLowerCase()}]`}`,
      data: {
        messageId: m.id,
        chatId: m.chatID,
        localChatId: chat?.localChatID ?? null,
        chatName,
        chatType: chat?.type ?? null,
        network: chat?.network ?? null,
        senderId: m.senderID ?? null,
        senderName: m.senderName ?? null,
        text,
        type: m.type ?? null,
        timestamp: m.timestamp,
        replyTo: m.linkedMessageID ?? null,
        attachments: (m.attachments ?? []).slice(0, 8).map((a) => ({ type: a.type, name: a.fileName, mime: a.mimeType })),
      },
    })
  }
  return out
}

type FetchPage = (q: URLSearchParams) => Promise<SearchPage>

/**
 * One search pass over [after, before), newest-first. `truncatedAt` is the timestamp of the
 * oldest message read when the page cap stopped it with more left.
 */
async function scan(fetchPage: FetchPage, after: string, before: string | undefined, seen: Set<string>, minMs: number) {
  const events: ConnectorEvent[] = []
  const ids: string[] = []
  let oldest = Infinity
  let cursor: string | null | undefined
  let truncated = false
  for (let page = 0; ; page++) {
    const q = new URLSearchParams({ sender: 'others', limit: '20', excludeLowPriority: 'false', dateAfter: after })
    if (before) q.set('dateBefore', before)
    if (cursor) {
      q.set('cursor', cursor)
      q.set('direction', 'before')
    }
    const res = await fetchPage(q)
    if (!Array.isArray(res.items)) throw new Error('Beeper returned an unexpected search response.')
    events.push(...newMessageEvents(res, seen, minMs))
    for (const m of res.items) {
      ids.push(m.id)
      const t = Date.parse(m.timestamp)
      if (t < oldest) oldest = t
    }
    if (!res.hasMore || !res.oldestCursor || res.oldestCursor === cursor) break
    if (page + 1 >= MAX_PAGES) {
      truncated = Number.isFinite(oldest)
      break
    }
    cursor = res.oldestCursor
  }
  for (const id of ids) seen.add(id)
  // oldest first, so watches see a conversation in order
  return { events: events.reverse(), ids, truncatedAt: truncated ? oldest : null }
}

/**
 * One poll: new messages since the checkpoint, plus a bounded walk back through stretches earlier
 * polls couldn't finish. Emits oldest stretch first and returns the next checkpoint. Exported for tests.
 */
export async function pollMessages(cp: Checkpoint, now: number, fetchPage: FetchPage, emit: (e: ConnectorEvent) => void): Promise<Checkpoint> {
  const sinceMs = Date.parse(cp.since)
  const after = new Date(Math.max(sinceMs - OVERLAP_MS, now - 24 * 3600_000)).toISOString()
  const seen = new Set(cp.seen)
  const ids: string[] = []
  const main = await scan(fetchPage, after, undefined, seen, sinceMs - OVERLAP_MS)
  ids.push(...main.ids)
  const pending = [...(cp.backfill ?? [])].filter((w) => Date.parse(w.from) > now - 48 * 3600_000).sort((a, b) => Date.parse(a.from) - Date.parse(b.from))
  const backfill: { from: string; to: string }[] = []
  const older: ConnectorEvent[] = []
  for (const [i, w] of pending.entries()) {
    if (i >= BACKFILL_PER_POLL) {
      backfill.push(w)
      continue
    }
    const r = await scan(fetchPage, w.from, w.to, seen, Date.parse(w.from))
    ids.push(...r.ids)
    older.push(...r.events)
    if (r.truncatedAt !== null) {
      const to = nextTo(r.truncatedAt, Date.parse(w.to))
      if (to) backfill.push({ from: w.from, to })
    }
  }
  if (main.truncatedAt !== null) {
    const to = nextTo(main.truncatedAt, Infinity)
    if (to) backfill.push({ from: after, to })
  }
  for (const e of [...older, ...main.events]) emit(e)
  return { since: new Date(now).toISOString(), seen: [...cp.seen, ...ids].slice(-1000), ...(backfill.length ? { backfill: backfill.slice(-MAX_BACKFILL) } : {}) }
}

/** End of the next backfill pass: just after the oldest message read (seen-set dedupes); must move back. */
function nextTo(oldestMs: number, prevToMs: number): string | null {
  for (const t of [oldestMs + 1000, oldestMs]) if (t < prevToMs) return new Date(t).toISOString()
  return null
}

/** The short ids of chats (none: it has none), and how many polls in a row couldn't ask for one. */
export interface LocalIds {
  known: Map<string, string | null>
  failed: number
}
/**
 * Watches are set with the id an assistant was given, and that's mostly the short one: a page without it asks for it, once for each chat.
 * When that fails, so does the poll, and the next one reads the same messages: without the id a watch would miss them for good. But not
 * for ever, because the other watches wait, too. Exported for tests.
 */
export async function withLocalIds(page: SearchPage, ids: LocalIds, ask: (chatID: string) => Promise<{ localChatID?: string | null }>): Promise<SearchPage> {
  const all = [...new Set((page.items ?? []).map((m) => m.chatID))]
  for (const id of all) {
    const local = page.chats?.[id]?.localChatID
    if (local) ids.known.set(id, String(local))
  }
  const asked = await Promise.allSettled(all.filter((id) => !ids.known.has(id)).map(async (id) => ids.known.set(id, (await ask(id)).localChatID?.toString() ?? null)))
  const no = asked.find((r) => r.status === 'rejected')
  if (no && ids.failed < 2) {
    ids.failed++
    throw no.reason
  }
  if (!no && asked.length) ids.failed = 0
  return { ...page, chats: { ...page.chats, ...Object.fromEntries(all.map((id) => [id, { ...page.chats?.[id], localChatID: ids.known.get(id) ?? null }])) } }
}
/** another Beeper, or another account in it, counts anew */
let localIds: LocalIds & { of: string } = { of: '', known: new Map(), failed: 0 }

async function pollBeeper(emit: (e: ConnectorEvent) => void, signal: AbortSignal) {
  const token = savedToken()
  // the check before each poll found it
  const at = base
  if (!token || !at) return
  const now = Date.now()
  const cp = kvGet<Checkpoint>(CHECKPOINT_KEY)
  if (!cp) {
    kvSet(CHECKPOINT_KEY, { since: new Date(now).toISOString(), seen: [] })
    return
  }
  if (localIds.of !== token) localIds = { of: token, known: new Map(), failed: 0 }
  const fetchPage = async (q: URLSearchParams) =>
    withLocalIds(await call<SearchPage>(at, token, `/v1/messages/search?${q}`, { timeoutMs: 15_000, signal }), localIds, (id) => call(at, token, `/v1/chats/${encodeURIComponent(id)}`, { signal }))
  const next = await pollMessages(cp, now, fetchPage, emit)
  kvSet(CHECKPOINT_KEY, next)
}

/**
 * Beeper saves downloads in its own media cache; copy the file into igor's files folder so it can
 * be attached to an email, uploaded to Drive or sent to the owner. Exported for tests.
 */
export function copyDownload(r: ToolResult, dest: () => string = () => downloadDir(ID)): ToolResult {
  return {
    ...r,
    content: r.content.map((c) => {
      if (c.type !== 'text') return c
      const m = /^Saved to: (.+)$/m.exec(c.text)
      if (!m) return c
      const src = m[1].trim()
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return c
      const name = /^File name: (.+)$/m.exec(c.text)?.[1]?.trim()
      const target = path.join(dest(), safeFileName(name, path.basename(src)))
      fs.copyFileSync(src, target)
      fs.chmodSync(target, 0o600)
      return { type: 'text' as const, text: c.text.replace(m[0], `Saved to: ${target}`) }
    }),
  }
}

/** where igor asks it, with what */
function reach() {
  const token = savedToken()
  if (!token) throw new Refused()
  if (!base) throw new Error(WRONG.closed.detail!)
  return { at: base, token }
}

/** Beeper's MCP server can't do this, its API can */
const markRead: NativeTool = {
  name: 'mark_read',
  description: 'Mark a chat read, up to messageID if given. read false marks it unread.',
  inputSchema: {
    type: 'object',
    properties: { chatID: { type: 'string' }, messageID: { type: 'string' }, read: { type: 'boolean' } },
    required: ['chatID'],
    additionalProperties: false,
  },
  describe: async (a) => `Mark ${await chatName(a?.chatID)} ${a?.read === false ? 'unread' : 'read'}`,
  async run(a) {
    const { at, token } = reach()
    const how = a.read === false ? 'unread' : 'read'
    await call(at, token, `/v1/chats/${encodeURIComponent(String(a.chatID))}/${how}`, { body: a.messageID ? { messageID: String(a.messageID) } : {}, timeoutMs: 15_000 })
    return text(`Marked ${how}.`)
  },
}

export const beeper = builtin(manifest, icon, {
  health,
  connect,
  open,
  async disconnect() {
    const token = savedToken()
    if (token) await revoke(token)
    kvDelete(CHECKPOINT_KEY)
  },
  mcp: {
    launch() {
      const { at, token } = reach()
      return { transport: 'http', url: new URL('/v0/mcp', at).toString(), headers: { Authorization: `Bearer ${token}` } }
    },
    timeoutMs: 120_000,
    transform: { download_attachment: (r) => copyDownload(r) },
    descriptions: {
      search_chats: (d) => `${d} Find the chat first, then use the IDs it returns. If several chats match a name, ask which one before sending.`,
      send_message: (d) => `Before asking someone something for ${ownerName()}, create a \`watch\` (source "beeper", match {"chat":"<chat name>"}) so their answer isn't missed. ${d}`,
      list_messages: (d) => `${d} Replies carry linkedMessageID; match each reply to the message it answers.`,
      download_attachment: (d) =>
        `${d} For beeper-mcp://attachments/331/3365/0 pass chatID 331, messageID 3365, index 0. The file is saved in igor's files folder, so its path can be attached to an email or uploaded to Drive.`,
    },
    describe: {
      send_message: async (a) => `Message ${await chatName(a?.chatID)}: ${clip(String(a?.text ?? ''), 120)}`,
      start_chat: (a) => `Start a chat with ${a?.username ?? a?.phoneNumber ?? a?.email ?? a?.userID ?? 'someone'}${a?.messageText ? `: ${clip(String(a.messageText), 100)}` : ''}`,
      react: async (a) => `React ${a?.reactionKey ?? ''} to a message in ${await chatName(a?.chatID)}`,
    },
  },
  native: { tools: () => [markRead] },
  events: { intervalMs: 30_000, poll: pollBeeper },
})
