// Beeper: chats across networks through Beeper Desktop's built-in MCP server (Streamable HTTP,
// bearer token), plus a no-model event source that polls Beeper's message search for new
// messages from others.
import fs from 'node:fs'
import path from 'node:path'
import { kvGet, kvSet } from '../db'
import type { ConnectorEvent } from '../services'
import type { ToolResult } from '../tools/types'
import { approve } from './approve'
import { broken, downloadDir, fetchWithTimeout, needsConnecting, needsSetup, readValues, ready, safeFileName, type ConnectorDef } from './common'
import { ownerName } from '../owner'

const ID = 'beeper'
const DOWN = "Beeper Desktop isn't running — open Beeper on the Mac"
const REFUSED = "Beeper doesn't let igor in any more. Connect it again."
const CHECKPOINT_KEY = 'connector.beeper.watch'
/** how far back each poll looks (bridges can deliver late); the seen-set dedupes the overlap */
const OVERLAP_MS = 15 * 60_000

function address(): URL | null {
  try {
    const base = new URL(readValues(ID)?.baseUrl || 'http://localhost:23373')
    return ['http:', 'https:'].includes(base.protocol) && !base.username && !base.password ? base : null
  } catch {
    return null
  }
}

function config(): { base: URL; token: string } | null {
  const token = readValues(ID)?.accessToken
  const base = address()
  return token && base ? { base, token } : null
}

async function api<T>(path: string, timeoutMs = 10_000, signal?: AbortSignal): Promise<T> {
  const cfg = config()
  if (!cfg) throw new Error("Beeper isn't set up (no Desktop API token).")
  const res = await fetchWithTimeout(new URL(path, cfg.base), { headers: { Authorization: `Bearer ${cfg.token}` }, timeoutMs, what: 'Beeper Desktop', signal })
  if (res.status === 401) throw new Error(REFUSED)
  if (!res.ok) throw new Error(`Beeper API request failed (HTTP ${res.status}).`)
  return (await res.json()) as T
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
  chats?: Record<string, { title?: string; type?: string; network?: string }>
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

async function pollBeeper(emit: (e: ConnectorEvent) => void, signal: AbortSignal) {
  if (!config()) return
  const now = Date.now()
  const cp = kvGet<Checkpoint>(CHECKPOINT_KEY)
  if (!cp) {
    kvSet(CHECKPOINT_KEY, { since: new Date(now).toISOString(), seen: [] })
    return
  }
  const next = await pollMessages(cp, now, (q) => api<SearchPage>(`/v1/messages/search?${q}`, 15_000, signal), emit)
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

async function health() {
  const cfg = config()
  if (!cfg) return needsConnecting("Beeper isn't connected yet.")
  try {
    const info = await api<{ server?: { mcp_enabled?: boolean } }>('/v1/info', 2500)
    if (info.server?.mcp_enabled === false) return needsSetup('Turn on MCP in Beeper Desktop, in Settings → Integrations.')
    // Beeper answers the one above to anybody; only a refusal counts here, as an older one may not have this
    await api('/oauth/userinfo', 2500).catch((e) => {
      if ((e as Error).message === REFUSED) throw e
    })
    return ready
  } catch (e) {
    const m = (e as Error).message
    if (m === REFUSED) return needsConnecting(m)
    return broken(/reach|answer/.test(m) ? DOWN : m)
  }
}

export const beeper: ConnectorDef = {
  id: ID,
  name: 'Beeper',
  description: 'Your chats on WhatsApp, Signal, Telegram, iMessage and more, through Beeper Desktop.',
  icon: 'messages-square',
  capabilities: ['Find chats and read messages', 'Send messages and react', 'Download attachments', 'Notice new messages for watches'],
  health,
  async connect(signal) {
    try {
      return { accessToken: await approve({ app: 'Beeper', base: address()!, scope: 'read write', signal }) }
    } catch (e) {
      throw /Couldn't reach/.test((e as Error).message) ? new Error(`${DOWN}, then press Connect.`) : e
    }
  },
  mcp: {
    launch() {
      const cfg = config()
      if (!cfg) throw new Error("Beeper isn't set up (no Desktop API token).")
      return { transport: 'http', url: new URL('/v0/mcp', cfg.base).toString(), headers: { Authorization: `Bearer ${cfg.token}` } }
    },
    timeoutMs: 120_000,
    effects: {
      search: 'read',
      get_accounts: 'read',
      get_chat: 'read',
      search_chats: 'read',
      list_messages: 'read',
      search_messages: 'read',
      search_contacts: 'read',
      download_attachment: 'read',
      send_message: 'external',
      edit_message: 'external',
      start_chat: 'external',
      react: 'external',
      upload_file: 'write',
      archive_chat: 'write',
      set_chat_reminder: 'write',
      clear_chat_reminder: 'write',
      delete_message: 'destructive',
    },
    hide: ['focus_app', 'search_docs'],
    transform: { download_attachment: (r) => copyDownload(r) },
    descriptions: {
      search_messages:
        'Search messages across chats. query matches literal words, not meaning: every word must appear, so use one or two words people actually type (dinner, not dinner plans). Without query, only the filters apply (chatIDs, accountIDs, sender "me"/"others", dateAfter/dateBefore ISO, mediaTypes). Pass chatIDs when you know them (search_chats finds chats). Returns messages and their chats; history can be incomplete, say so instead of claiming you searched everything.',
      search_chats: (d) => `${d} Find the chat first, then use the IDs it returns. If several chats match a name, ask which one before sending.`,
      send_message: (d) =>
        `${d} Before asking someone something for ${ownerName()}, create a \`watch\` (source "beeper", match {"chat":"<chat name>"}) so their answer isn't missed. Send ${ownerName()}'s words; extra facts go privately to ${ownerName()}.`,
      list_messages: (d) => `${d} Replies carry linkedMessageID; match each reply to the message it answers.`,
      download_attachment: (d) =>
        `${d} For beeper-mcp://attachments/331/3365/0 pass chatID 331, messageID 3365, index 0. The file is saved in igor's files folder, so its path can be attached to an email or uploaded to Drive.`,
    },
    describe: {
      send_message: (a) => `Send a message in chat ${a?.chatID ?? ''}: ${clip(String(a?.text ?? ''), 120)}`,
      start_chat: (a) => `Start a chat with ${a?.username ?? a?.phoneNumber ?? a?.email ?? a?.userID ?? 'someone'}${a?.messageText ? `: ${clip(String(a.messageText), 100)}` : ''}`,
      react: (a) => `React ${a?.reactionKey ?? ''} to a message in chat ${a?.chatID ?? ''}`,
    },
  },
  events: { intervalMs: 30_000, poll: pollBeeper },
  settings: [
    {
      key: 'baseUrl',
      label: 'Beeper Desktop address',
      kind: 'text',
      placeholder: 'http://localhost:23373',
      help: 'Leave empty unless you changed it in Beeper Desktop.',
      validate: (v) => {
        try {
          const u = new URL(v)
          return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? null : 'The address should look like http://localhost:23373.'
        } catch {
          return 'The address should look like http://localhost:23373.'
        }
      },
    },
    {
      key: 'accessToken',
      label: 'Access token',
      kind: 'secret',
      help: 'Connect gets one by itself. To make one by hand: in Beeper Desktop, Settings → Integrations, press + next to Approved connections.',
    },
  ],
}
