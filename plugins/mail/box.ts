// A mailbox over IMAP and SMTP: what assistants can do with it and how igor notices new mail. Proton Mail (index.ts) and
// Email (plugins/email) only differ in how they get in (Way).
// imapflow and nodemailer, no program beside it. Reading never marks anything read (BODY.PEEK).
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { ImapFlow, type FetchMessageObject, type ListResponse, type MessageAddressObject, type SearchObject } from 'imapflow'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import type Mail from 'nodemailer/lib/mailer/index.js'
import { checkLocalFile, downloadDir, errMsg, fail, json, ready, safeFileName, type EventSource, type Health, type NativeTool } from '@server/connectors/common'
import { kvDelete, kvGet, kvSet } from '@server/db'
import { logger } from '@server/log'
import { ownerName } from '@server/owner'
import { schedulerStore } from '@server/scheduler/scheduler'
import type { ConnectorEvent } from '@server/services'
import type { ToolContext } from '@server/tools/types'

const log = logger('mail')

export interface Door {
  host: string
  port: number
  /** TLS from the start, not after STARTTLS; never without */
  ssl: boolean
}

export interface Place {
  imap: Door
  /** null: there's no way to send */
  smtp: Door | null
  /** PEM, for one that signs its own; the same for both */
  certificate?: string
}

export interface Login {
  user: string
  password: string
}

export interface Account extends Login {
  address: string
  /** what people see beside the address */
  name?: string
}

/** How igor gets into a mailbox. */
export interface Way {
  /** the plugin: its tools start with it */
  id: string
  /** "Gmail", for texts */
  name(): string
  account(): Account | null
  /** runs it with where the servers are; what's in the way comes out as Trouble, a refused login as it is */
  enter<T>(fn: (at: Place) => Promise<T>): Promise<T>
  refused(): Health
  /** a second refusal counts for this long; none: until it's connected again */
  forgiveAfter?: number
  /** sending doesn't put a copy in Sent by itself */
  keepSent?: true
  /** Bridge's: folders go in "Folders/", labels in "Labels/"; a copy in a label's folder labels it, and taking it out of there only takes the label off */
  roots?: { folders: string; labels: string }
}

export class Trouble extends Error {
  constructor(readonly health: Health) {
    super(health.detail!)
  }
}

/** The login is wrong; not that the server is busy or has had enough for now. */
export function isRefusal(e: any): boolean {
  if (e?.code === 'EAUTH') return !(e.responseCode < 500)
  return e?.authenticationFailed === true && !['UNAVAILABLE', 'LIMIT', 'INUSE', 'THROTTLED', 'SERVERBUG'].includes(String(e.serverResponseCode).toUpperCase())
}

/** the first thing the other side says, or '' */
export const heard = (s: net.Socket, ms: number) =>
  new Promise<string>((resolve) => {
    const done = (text: string) => {
      clearTimeout(timer)
      s.off('data', data).off('close', none).off('error', none)
      resolve(text)
    }
    const data = (d: Buffer) => done(d.toString('latin1'))
    const none = () => done('')
    const timer = setTimeout(none, ms)
    s.on('data', data).on('close', none).on('error', none)
  })

const tlsFor = (at: Place, door: Door) => ({
  ...(at.certificate ? { ca: [at.certificate] } : {}),
  // a number has no name to ask for. imapflow says so with `false`, which Bun refuses; the certificate is checked either way
  servername: net.isIP(door.host) ? '' : door.host,
})

export async function imapClient(at: Place, a: Login): Promise<ImapFlow> {
  const c = new ImapFlow({
    host: at.imap.host,
    port: at.imap.port,
    ...(at.imap.ssl ? { secure: true } : { secure: false, doSTARTTLS: true }),
    auth: { user: a.user, pass: a.password },
    tls: tlsFor(at, at.imap),
    logger: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 120_000,
  })
  c.on('error', (e: Error) => log.debug(`imap error: ${e.message}`))
  try {
    await c.connect()
    return c
  } catch (e) {
    c.close()
    throw e
  }
}

export async function hangUp(c: ImapFlow) {
  await Promise.race([c.logout().catch(() => {}), new Promise((r) => setTimeout(r, 3000))])
  c.close()
}

export async function smtpClient(at: Place, a: Login) {
  const door = at.smtp!
  const t = nodemailer.createTransport({
    host: door.host,
    port: door.port,
    secure: door.ssl,
    requireTLS: !door.ssl,
    auth: { user: a.user, pass: a.password },
    tls: tlsFor(at, door),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 90_000,
  })
  try {
    await t.verify()
    return t
  } catch (e) {
    t.close()
    throw e
  }
}

// ── ids: "<folder>:<uid>" ──────────────────────────────────────────────────────────────────────
export function parseId(id: unknown): { folder: string; uid: number } {
  if (typeof id !== 'string') throw new Error('Pass the message id from search, like "INBOX:1234".')
  const i = id.lastIndexOf(':')
  const uid = Number(id.slice(i + 1))
  if (i <= 0 || !Number.isInteger(uid) || uid <= 0) throw new Error(`"${id}" isn't a message id from search (like "INBOX:1234").`)
  return { folder: id.slice(0, i), uid }
}

export function groupIds(ids: unknown): Map<string, number[]> {
  const list = Array.isArray(ids) ? ids : [ids]
  if (list.length === 0) throw new Error('Pass at least one message id.')
  const out = new Map<string, number[]>()
  for (const id of list) {
    const { folder, uid } = parseId(id)
    out.set(folder, [...(out.get(folder) ?? []), uid])
  }
  return out
}

const fmtAddr = (a: MessageAddressObject[] | undefined) => (a ?? []).map((x) => (x.name ? `${x.name} <${x.address}>` : (x.address ?? ''))).filter(Boolean)
const people = (a: AddressObject | AddressObject[] | undefined) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value).flatMap((x) => x.group ?? [x])
const parsedAddrs = (a: AddressObject | AddressObject[] | undefined) => people(a).map((x) => (x.name ? `${x.name} <${x.address}>` : (x.address ?? '')))
const plainAddrs = (a: AddressObject | AddressObject[] | undefined) =>
  people(a)
    .map((x) => x.address ?? '')
    .filter(Boolean)

function dayStart(s: unknown, name: string): Date | undefined {
  if (s === undefined || s === null || s === '') return undefined
  const day = new Date(`${String(s)}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s)) || Number.isNaN(day.getTime())) throw new Error(`${name} must be a date like 2026-12-01.`)
  return day
}

/** not cut at commas: names of people and files have some, and nodemailer knows which are between two addresses */
const asList = (v: unknown): string[] =>
  [v ?? []]
    .flat()
    .map((s) => String(s).trim())
    .filter(Boolean)

/** the addresses in it */
type Whom = Record<'from' | 'replyTo' | 'to' | 'cc', string[]>
const whom = (p: ParsedMail): Whom => ({ from: plainAddrs(p.from), replyTo: plainAddrs(p.replyTo), to: plainAddrs(p.to), cc: plainAddrs(p.cc) })

const unnamed = (index: number) => `attachment-${index}`

/** Message-IDs of what it answers, oldest first */
const references = (p: ParsedMail) => (p.references?.length ? [p.references].flat() : p.inReplyTo ? [p.inReplyTo] : [])
const answers = (p: ParsedMail) => ({ inReplyTo: p.messageId, references: [...references(p), ...(p.messageId ? [p.messageId] : [])] })
const answerSubject = (p: ParsedMail) => (/^re:/i.test(p.subject ?? '') ? p.subject! : `Re: ${p.subject ?? ''}`)

// ── folders ────────────────────────────────────────────────────────────────────────────────────
// Bridge flags them without saying that it does, and then imapflow only goes by their names
const withUse = (list: ListResponse[], use: string) => list.find((m) => m.flags.has(use)) ?? list.find((m) => m.specialUse === use)
const usable = (m: ListResponse) => !m.flags.has('\\Noselect')
const isGmail = (c: ImapFlow) => c.capabilities.has('X-GM-EXT-1')
const INBOX = /^inbox$/i

/** the one for drafts, sent mail or the trash; made when the mailbox has none yet */
async function folderFor(c: ImapFlow, use: string, name: string): Promise<string> {
  const found = withUse(await c.list(), use)
  return found?.path ?? (await c.mailboxCreate(name)).path
}

/** as an assistant calls it: its path, its name, or what it's for ("archive") */
async function folderNamed(c: ImapFlow, name: unknown): Promise<ListResponse> {
  const list = (await c.list()).filter(usable)
  const said = String(name)
  const low = said.toLowerCase()
  const found =
    list.find((m) => m.path === said) ??
    list.find((m) => m.path.toLowerCase() === low || m.name.toLowerCase() === low) ??
    withUse(list, `\\${low === 'spam' ? 'Junk' : low.charAt(0).toUpperCase() + low.slice(1)}`) ??
    // Gmail's archive is everything
    (low === 'archive' ? withUse(list, '\\All') : undefined)
  if (!found) throw new Error(`There's no folder ${JSON.stringify(said)}. See list_folders.`)
  return found
}

async function inFolder<T>(c: ImapFlow, folder: string, readOnly: boolean, fn: () => Promise<T>): Promise<T> {
  // one that was open already doesn't have what came since
  const open = c.mailbox && c.mailbox.path === folder
  const lock = await c.getMailboxLock(folder, { readOnly })
  try {
    if (open) await c.noop()
    return await fn()
  } finally {
    lock.release()
  }
}

/** with that folder open: in one that's only open for reading imapflow leaves out the flags */
const put = (c: ImapFlow, folder: string, raw: Buffer, flags: string[]) => inFolder(c, folder, false, () => c.append(folder, raw, flags))

async function find(c: ImapFlow, q: SearchObject): Promise<number[]> {
  const uids = await c.search(q, { uid: true })
  if (!uids) throw new Error('The server couldn’t search for that.')
  return uids
}

/** The last `n` of what matches, by when they were added to the folder that's open. */
async function newest(c: ImapFlow, q: SearchObject, n: number): Promise<{ total: number; rows: { uid: number; at: number }[] }> {
  const rows: { uid: number; at: number }[] = []
  let total: number
  let fetching
  if (Object.keys(q).length) {
    const uids = await find(c, q)
    total = uids.length
    if (total) fetching = c.fetch(uids.slice(-n), { uid: true, internalDate: true }, { uid: true })
  } else {
    // everything: without asking for the numbers of a hundred thousand
    total = (c.mailbox && c.mailbox.exists) || 0
    if (total) fetching = c.fetch(`${Math.max(1, total - n + 1)}:*`, { uid: true, internalDate: true })
  }
  if (fetching) for await (const m of fetching) rows.push({ uid: m.uid, at: m.internalDate ? new Date(m.internalDate).getTime() : 0 })
  return { total, rows }
}

interface Checkpoint {
  /** when it was last looked */
  at: number
  /** folder → its UIDVALIDITY and the number its next mail gets */
  next: Record<string, [validity: string, uid: number]>
  /** Message-IDs of the last news: filed elsewhere, they're no news */
  seen: string[]
}
/** clocks differ, and some mail takes a moment to show up */
const SLACK = 10 * 60_000

type Seen = Pick<FetchMessageObject, 'uid' | 'envelope' | 'internalDate' | 'headers'>

export function mailEvent(source: string, m: Seen, folder: string, own: string): ConnectorEvent | null {
  const env = m.envelope ?? {}
  const from = env.from?.[0]
  const fromAddress = (from?.address ?? '').toLowerCase()
  if (!fromAddress || fromAddress === own.toLowerCase()) return null
  const headers = (m.headers?.toString('utf8') ?? '').replace(/\r?\n[ \t]+/g, ' ')
  const refs = [...headers.matchAll(/^(?:references|in-reply-to):([^\r\n]*)/gim)].flatMap((x) => x[1].match(/<[^<>\s]+>/g) ?? [])
  if (env.inReplyTo && !refs.includes(env.inReplyTo)) refs.push(env.inReplyTo)
  const subject = String(env.subject ?? '').slice(0, 300)
  const fromName = from?.name ?? ''
  return {
    source,
    kind: 'email-received',
    summary: `Email from ${fromName || fromAddress}: ${subject || '(no subject)'}`,
    data: {
      id: `${folder}:${m.uid}`,
      messageId: env.messageId ?? null,
      from: fromName ? `${fromName} <${fromAddress}>` : fromAddress,
      fromAddress,
      fromName,
      to: fmtAddr(env.to),
      cc: fmtAddr(env.cc),
      subject,
      date: m.internalDate ? new Date(m.internalDate).toISOString() : null,
      inReplyTo: env.inReplyTo ?? null,
      references: [...new Set(refs)],
    },
  }
}

const idsSchema = { type: 'array', items: { type: 'string' }, description: 'message ids from search, e.g. ["INBOX:1234"]' }
const attachSchema = { type: 'array', items: { type: 'string' }, description: "absolute paths of files in igor's files folder or a temp folder" }
const SECOND_TRY = 2 * 60_000

export function mailbox(way: Way) {
  const ID = way.id
  const CHECKPOINT = `connector.${ID}.watch`

  // ── getting in ───────────────────────────────────────────────────────────────────────────────
  /** Some tell the owner about each wrong login, and some lock the account, so igor doesn't keep trying. */
  let refused: { at: number; final: boolean } | null = null
  /** bumped when it's connected or disconnected: what was going on is about the old account */
  let life = 0

  async function signIn<T>(enter: (at: Place, a: Account) => Promise<T>): Promise<T> {
    const a = way.account()
    const wait = refused?.final ? (way.forgiveAfter ?? Infinity) : SECOND_TRY
    if (!a || (refused && Date.now() - refused.at < wait)) throw new Trouble(way.refused())
    const mine = life
    const final = refused !== null
    try {
      const r = await way.enter((at) => enter(at, a))
      if (mine === life) refused = null
      return r
    } catch (e) {
      if (!isRefusal(e)) throw e
      if (mine === life) refused = { at: Date.now(), final }
      throw new Trouble(way.refused())
    }
  }

  // ── one shared IMAP session, closed after 5 min idle ─────────────────────────────────────────
  let session: ImapFlow | null = null
  let used = 0
  let opening: Promise<ImapFlow> | null = null
  let idleTimer: NodeJS.Timeout | null = null
  let busy = 0

  /** `again`: it only reads, so a connection that breaks on the way is no reason to give up */
  async function withImap<T>(fn: (c: ImapFlow) => Promise<T>, again = false): Promise<T> {
    busy++
    if (idleTimer) clearTimeout(idleTimer)
    let c: ImapFlow | null = null
    try {
      const now = (opening ??= open())
      c = await now
      return await fn(c)
    } catch (e) {
      if (!c || c.usable) throw e
      if (again) return await withImap(fn)
      // what imapflow says then is about sockets
      throw new Error(`The connection to ${way.name()} was lost. Try again.`)
    } finally {
      used = Date.now()
      if (--busy === 0) {
        idleTimer = setTimeout(() => void closeSession(), 5 * 60_000)
        idleTimer.unref()
      }
    }
  }

  function open(): Promise<ImapFlow> {
    const mine = life
    const going: Promise<ImapFlow> = (async () => {
      if (session?.usable && (busy > 1 || Date.now() - used < 20_000 || (await alive(session)))) return session
      session?.close()
      const c = await signIn(imapClient)
      if (mine !== life) {
        c.close()
        throw new Error(`${way.name()} was just changed. Try again.`)
      }
      c.on('close', () => {
        if (session === c) session = null
      })
      return (session = c)
    })().finally(() => {
      if (opening === going) opening = null
    })
    return going
  }

  /** After the Mac slept or changed networks a connection looks fine, and nobody answers. */
  async function alive(c: ImapFlow): Promise<boolean> {
    const late = setTimeout(() => c.close(), 5_000)
    await c.noop().catch(() => {})
    clearTimeout(late)
    return c.usable
  }

  async function closeSession() {
    if (idleTimer) clearTimeout(idleTimer)
    const c = session
    session = null
    if (c) await hangUp(c)
  }

  /** whom an answer to an email goes to and what it's about, of those an assistant saw: what the owner is asked says it */
  const shown = new Map<string, { to: string[]; cc: string[]; subject: string }>()
  function show(id: string, who: Whom, subject = '') {
    if (shown.size > 5000) shown.clear()
    shown.set(id, { ...answerTo(who, true), subject })
  }
  function showListed(id: string, e: Seen['envelope']) {
    const by = (list: MessageAddressObject[] = []) => list.flatMap((x) => x.address ?? [])
    show(id, { from: by(e?.from), replyTo: by(e?.replyTo), to: by(e?.to), cc: by(e?.cc) }, e?.subject)
  }

  // ── reading ──────────────────────────────────────────────────────────────────────────────────
  /** Where to look when nobody says where: the folder with everything in it, or each that has something, but spam and trash. */
  async function everywhere(c: ImapFlow): Promise<string[]> {
    // asking for the counts is only quick where one command gets them all
    const statusQuery = c.capabilities.has('LIST-STATUS') ? { messages: true } : undefined
    const list = (await c.list(statusQuery && { statusQuery })).filter(usable)
    const all = withUse(list, '\\All')
    if (all) return [all.path]
    const not = ['\\Junk', '\\Trash'].map((use) => withUse(list, use))
    return list.filter((m) => !not.includes(m) && m.status?.messages !== 0).map((m) => m.path)
  }

  /** all of a conversation: what the email answers, and what answers either */
  async function conversation(c: ImapFlow, id: unknown): Promise<SearchObject> {
    const { folder, uid } = parseId(id)
    const m = await inFolder(c, folder, true, () => c.fetchOne(String(uid), { envelope: true, threadId: true, headers: ['references', 'in-reply-to'] }, { uid: true }))
    if (!m) throw new Error(`Message ${String(id)} not found (it may have moved; search again).`)
    if (m.threadId) return { threadId: m.threadId }
    const refs: string[] = [...(m.headers?.toString().match(/<[^<>\s]+>/g) ?? []), m.envelope?.messageId].filter((x) => x !== undefined)
    if (!refs.length) return { uid: String(uid) }
    // the first one is in what everybody sent, the last ones for programs that cut the list
    const keys = [...new Set([refs[0], ...refs.slice(-4)])]
    return { or: keys.flatMap((key) => ['message-id', 'references', 'in-reply-to'].map((name) => ({ header: { [name]: key } }))) }
  }

  async function search(a: any, ctx: ToolContext) {
    const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 50)
    const offset = Math.max(Number(a.cursor) || 0, 0)
    const q: SearchObject = {}
    if (a.from) q.from = String(a.from)
    if (a.to) q.to = String(a.to)
    if (a.subject) q.subject = String(a.subject)
    if (a.text) q.body = String(a.text)
    const since = dayStart(a.since, 'since')
    const before = dayStart(a.before, 'before')
    if (since) q.since = since
    if (before) q.before = before
    if (a.unread === true) q.seen = false
    if (a.unread === false) q.seen = true
    if (a.flagged === true) q.flagged = true
    return withImap(async (c) => {
      if (a.thread) Object.assign(q, await conversation(c, a.thread))
      const folders = a.folder ? [(await folderNamed(c, a.folder)).path] : await everywhere(c)
      const most = folders.length > 1 ? 100 : 500
      const found: { folder: string; uid: number; at: number }[] = []
      let total = 0
      let more = false
      for (const folder of folders) {
        ctx.signal?.throwIfAborted()
        const r = await inFolder(c, folder, true, () => newest(c, q, most))
        total += r.total
        more ||= r.total > most
        found.push(...r.rows.map((row) => ({ folder, ...row })))
      }
      found.sort((x, y) => y.at - x.at || y.uid - x.uid)
      const page = found.slice(offset, offset + limit)
      const items = new Map<string, object>()
      for (const folder of new Set(page.map((m) => m.folder))) {
        const uids = page.filter((m) => m.folder === folder).map((m) => m.uid)
        await inFolder(c, folder, true, async () => {
          for await (const m of c.fetch(uids, { uid: true, envelope: true, flags: true, internalDate: true }, { uid: true })) {
            showListed(`${folder}:${m.uid}`, m.envelope)
            items.set(`${folder}:${m.uid}`, {
              id: `${folder}:${m.uid}`,
              date: m.internalDate ? new Date(m.internalDate).toISOString() : null,
              from: fmtAddr(m.envelope?.from).join(', '),
              to: fmtAddr(m.envelope?.to).join(', '),
              subject: m.envelope?.subject ?? '',
              unread: !m.flags?.has('\\Seen'),
              ...(m.flags?.has('\\Flagged') ? { flagged: true } : {}),
              messageId: m.envelope?.messageId,
            })
          }
        })
      }
      return {
        ...(folders.length === 1 ? { folder: folders[0] } : {}),
        total,
        items: page.flatMap((m) => items.get(`${m.folder}:${m.uid}`) ?? []),
        nextCursor: offset + limit < found.length ? String(offset + limit) : null,
        ...(more ? { note: `Only the newest ${most}${folders.length > 1 ? ' of each folder' : ''} can be paged through. Narrow with since/before/from.` } : {}),
      }
    }, true)
  }

  async function fetchParsed(id: unknown): Promise<{ parsed: ParsedMail; unread: boolean; came?: Date | string }> {
    const { folder, uid } = parseId(id)
    const m = await withImap((c) => inFolder(c, folder, true, () => c.fetchOne(String(uid), { uid: true, source: true, flags: true, internalDate: true }, { uid: true })), true)
    if (!m || !m.source) throw new Error(`Message ${String(id)} not found (it may have moved; search again).`)
    const parsed = await simpleParser(m.source)
    // mailparser only turns HTML into text when there's nothing beside it, not when it comes with an attachment or a picture
    if (parsed.html && !parsed.text?.trim()) parsed.text = (await simpleParser(`Content-Type: text/html; charset=utf-8\r\n\r\n${parsed.html}`)).text
    show(String(id), whom(parsed), parsed.subject)
    return { parsed, unread: !m.flags?.has('\\Seen'), came: m.internalDate }
  }

  async function read(a: any) {
    const max = Math.min(Math.max(Number(a.maxChars) || 20_000, 1000), 100_000)
    const { parsed, unread, came } = await fetchParsed(a.id)
    const body = parsed.text ?? ''
    return {
      id: a.id,
      messageId: parsed.messageId,
      date: parsed.date?.toISOString() ?? (came && new Date(came).toISOString()),
      from: parsedAddrs(parsed.from).join(', '),
      to: parsedAddrs(parsed.to).join(', '),
      cc: parsedAddrs(parsed.cc).join(', ') || undefined,
      replyTo: parsedAddrs(parsed.replyTo).join(', ') || undefined,
      subject: parsed.subject ?? '',
      unread,
      body: body.length > max ? `${body.slice(0, max)}\n… [cut; ${body.length - max} more characters, pass a larger maxChars]` : body,
      attachments: parsed.attachments.map((x, index) => ({ index, filename: x.filename ?? unnamed(index), mime: x.contentType, size: x.size })),
    }
  }

  async function getAttachment(a: any) {
    const { parsed } = await fetchParsed(a.id)
    const att = typeof a.filename === 'string' && a.filename ? parsed.attachments.find((x, i) => (x.filename ?? unnamed(i)) === a.filename) : parsed.attachments[Number(a.index ?? 0)]
    if (!att) throw new Error(`No such attachment. This message has: ${parsed.attachments.map((x, i) => `${i}: ${x.filename ?? unnamed(i)}`).join(', ') || 'no attachments'}.`)
    const file = path.join(downloadDir(ID), safeFileName(att.filename, 'attachment'))
    fs.writeFileSync(file, att.content, { mode: 0o600 })
    const info = { path: file, filename: path.basename(file), mime: att.contentType, size: att.size }
    const content: any[] = [{ type: 'text', text: JSON.stringify(info) }]
    if (/^image\/(png|jpeg|gif|webp)$/.test(att.contentType) && att.size <= 3_500_000) {
      content.push({ type: 'image', data: att.content.toString('base64'), mimeType: att.contentType })
    } else if (/^text\/|json|csv|xml/.test(att.contentType) && att.size <= 200_000) {
      content.push({ type: 'text', text: att.content.toString('utf8').slice(0, 50_000) })
    }
    return { content }
  }

  const listFolders = () =>
    withImap(
      async (c) =>
        (await c.list({ statusQuery: { messages: true, unseen: true } }))
          .filter(usable)
          .map((m) => ({ path: m.path, ...(m.specialUse ? { role: m.specialUse.replace('\\', '').toLowerCase() } : {}), messages: m.status?.messages, unread: m.status?.unseen })),
      true,
    )

  // ── writing ──────────────────────────────────────────────────────────────────────────────────
  const own = () => {
    const a = way.account()
    return a ? { address: a.address, name: a.name ?? '' } : undefined
  }

  function attachmentsFrom(list: unknown): Mail.Attachment[] {
    let total = 0
    return asList(list).map((p) => {
      const real = checkLocalFile(p)
      total += fs.statSync(real).size
      if (total > 25_000_000) throw new Error(`Attachments add up to more than 25 MB; ${way.name()} would refuse them.`)
      return { path: real, filename: path.basename(p) }
    })
  }

  /** as it goes into a folder: with everybody it went to */
  const written = async (msg: Mail.Options) => {
    const mail = new MailComposer(msg).compile()
    mail.keepBcc = true
    return mail.build()
  }

  async function sendMail(options: Mail.Options): Promise<string> {
    // signed in first: what goes wrong up to here never sent anything
    const t = await signIn(async (at, a) => {
      if (!at.smtp) throw new Error(`${way.name()} takes no mail to send right now.`)
      return smtpClient(at, a)
    }).catch((e) => {
      throw new Error(`Not sent: ${errMsg(e)}`)
    })
    const msg: Mail.Options = { from: own(), date: new Date(), ...options }
    try {
      const { messageId, rejected = [] } = await t.sendMail(msg)
      const kept = way.keepSent ? await keepCopy({ ...msg, messageId }) : ''
      if (rejected.length) return `Sent, but these addresses were rejected: ${rejected.map(String).join(', ')}.${kept}\nMessage-ID ${messageId}`
      return `Sent.${kept}\nMessage-ID ${messageId}`
    } catch (e) {
      const err = e as { responseCode?: number; code?: string; message: string }
      if (err.responseCode || err.code === 'EAUTH' || err.code === 'EENVELOPE' || err.code === 'EMESSAGE') throw new Error(`Not sent: ${err.message}`)
      // connection dropped mid-send: we can't know if it went out
      throw new Error(`The send may or may not have gone through (${err.message}). Check Sent with ${ID}_search {"folder":"sent","since":"<today>"} before trying again — never resend blindly.`)
    } finally {
      t.close()
    }
  }

  /** It was sent: what goes wrong with the copy is only said. */
  async function keepCopy(msg: Mail.Options): Promise<string> {
    try {
      const raw = await written(msg)
      await withImap(async (c) => {
        if (isGmail(c)) return
        const sent = await folderFor(c, '\\Sent', 'Sent')
        // some do it themselves
        const there = await inFolder(c, sent, true, () => c.search({ header: { 'message-id': String(msg.messageId) } }, { uid: true }))
        if (!there || !there.length) await put(c, sent, raw, ['\\Seen'])
      })
      return ''
    } catch (e) {
      log.warn(`${ID}: no copy of a sent email: ${errMsg(e)}`)
      return ' (there’s no copy of it in Sent)'
    }
  }

  async function send(a: any) {
    const to = asList(a.to)
    if (!to.length) throw new Error('Who should it go to? Pass `to`.')
    return sendMail({
      ...(a.from ? { from: String(a.from) } : {}),
      to,
      cc: asList(a.cc),
      bcc: asList(a.bcc),
      subject: String(a.subject ?? ''),
      text: String(a.body ?? ''),
      attachments: attachmentsFrom(a.attachments),
    })
  }

  /** whom an answer goes to; one to an email of one's own goes to the same people again */
  function answerTo(p: Whom, all: boolean) {
    const me = way.account()!.address.toLowerCase()
    const others = (list: string[], not: string[] = []) => list.filter((x, i) => ![me, ...not].includes(x.toLowerCase()) && list.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i)
    const mine = p.from.some((x) => x.toLowerCase() === me)
    const first = mine ? p.to : p.replyTo.length ? p.replyTo : p.from
    const to = others(first).length ? others(first) : first
    const cc = all
      ? others(
          [...p.to, ...p.cc],
          to.map((x) => x.toLowerCase()),
        )
      : []
    return { to, cc }
  }

  async function reply(a: any) {
    const { parsed } = await fetchParsed(a.id)
    const said = await sendMail({
      ...answerTo(whom(parsed), !!a.replyAll),
      ...answers(parsed),
      subject: answerSubject(parsed),
      text: String(a.body ?? ''),
      attachments: attachmentsFrom(a.attachments),
    })
    // as other mail apps show it
    const { folder, uid } = parseId(a.id)
    await withImap((c) => inFolder(c, folder, false, () => c.messageFlagsAdd([uid], ['\\Answered'], { uid: true }))).catch(() => {})
    return said
  }

  async function forward(a: any) {
    const to = asList(a.to)
    if (!to.length) throw new Error('Who should it go to? Pass `to`.')
    const { parsed: p } = await fetchParsed(a.id)
    const header = [
      '---------- Forwarded message ----------',
      `From: ${parsedAddrs(p.from).join(', ')}`,
      `Date: ${p.date?.toUTCString() ?? ''}`,
      `Subject: ${p.subject ?? ''}`,
      `To: ${parsedAddrs(p.to).join(', ')}`,
    ].join('\n')
    const keep = a.includeAttachments !== false
    return sendMail({
      to,
      cc: asList(a.cc),
      subject: /^fwd?:/i.test(p.subject ?? '') ? p.subject : `Fwd: ${p.subject ?? ''}`,
      text: `${a.body ? `${a.body}\n\n` : ''}${header}\n\n${p.text ?? ''}`,
      attachments: [...(keep ? p.attachments.map((x) => ({ filename: x.filename, content: x.content, contentType: x.contentType })) : []), ...attachmentsFrom(a.attachments)],
    })
  }

  async function draft(a: any) {
    const p = a.replyToId ? (await fetchParsed(a.replyToId)).parsed : null
    const raw = await written({
      from: own(),
      ...(p ? { ...answerTo(whom(p), false), ...answers(p) } : {}),
      ...(a.to || !p ? { to: asList(a.to) } : {}),
      cc: asList(a.cc),
      subject: a.subject || !p ? String(a.subject ?? '') : answerSubject(p),
      text: String(a.body ?? ''),
      attachments: attachmentsFrom(a.attachments),
    })
    return withImap(async (c) => {
      const drafts = await folderFor(c, '\\Drafts', 'Drafts')
      const res = await put(c, drafts, raw, ['\\Draft', '\\Seen'])
      return `Draft saved in ${drafts}${res && res.uid ? ` (id ${drafts}:${res.uid})` : ''}. ${ownerName()} can review and send it from ${way.name()}.`
    })
  }

  /** an email's id is another one in another folder, and servers say OK to those that are gone */
  const stillThere = (c: ImapFlow, uids: number[]) => find(c, { uid: uids.join(',') })
  const missing = (n: number) => (n ? ` ${n} ${n === 1 ? 'is' : 'are'} not there any more: moved emails have new ids, so search again.` : '')

  // ── filing ───────────────────────────────────────────────────────────────────────────────────
  async function move(a: any) {
    if (!a.folder) throw new Error(`Pass the target folder (see ${ID}_list_folders).`)
    return withImap(async (c) => moveTo(c, a.ids, await folderNamed(c, a.folder)))
  }

  async function moveTo(c: ImapFlow, ids: unknown, target: { path: string; specialUse?: string }) {
    let moved = 0
    let gone = 0
    for (const [folder, asked] of groupIds(ids)) {
      const here = withUse(isGmail(c) ? await c.list() : [], '\\All')?.path === folder
      if (folder === target.path && !here) continue
      let uids = asked
      const ok = await inFolder(c, folder, false, async () => {
        uids = await stillThere(c, asked)
        if (!uids.length) return true
        // in Gmail's "All Mail" folders are labels, and being in the inbox is one, too
        if (here && !['\\Trash', '\\Junk'].includes(target.specialUse ?? '')) {
          const labels = (how: 'messageFlagsAdd' | 'messageFlagsRemove', label: string) => c[how](uids, [label], { uid: true, useLabels: true })
          if (INBOX.test(target.path)) return labels('messageFlagsAdd', '\\Inbox')
          return (folder === target.path || (await labels('messageFlagsAdd', target.path))) && labels('messageFlagsRemove', '\\Inbox')
        }
        if (c.capabilities.has('MOVE')) return c.messageMove(uids, target.path, { uid: true })
        // imapflow would do the second also after the first failed
        return (await c.messageCopy(uids, target.path, { uid: true })) && c.messageDelete(uids, { uid: true })
      })
      if (!ok) throw new Error(`${moved ? `${moved} moved, but ` : ''}${way.name()} didn't move ${asked.length === 1 ? 'that' : 'those'} from ${folder} to ${target.path}.`)
      moved += uids.length
      gone += asked.length - uids.length
    }
    return `Moved ${moved} message${moved === 1 ? '' : 's'} to ${target.path}.${missing(gone)}`
  }

  async function createFolder(a: any) {
    if (!a.path) throw new Error('Pass the path of the new folder.')
    const r = await withImap((c) => c.mailboxCreate(String(a.path)))
    return r?.created === false ? `There's a ${r.path} already.` : `Made ${r?.path ?? a.path}.`
  }

  /** Gmail's labels are its own; elsewhere a label is a folder the email is copied to */
  const label = (a: any) =>
    withImap(async (c) => {
      const target = await folderNamed(c, a.label)
      const gmail = isGmail(c)
      if (target.specialUse || (way.roots && !target.path.startsWith(way.roots.labels))) throw new Error(`${target.path} isn't a label${way.roots ? `: those are in ${way.roots.labels}` : ''}.`)
      if (a.remove && !gmail && !way.roots) throw new Error(`${way.name()} has no labels to take off.`)
      let n = 0
      let gone = 0
      /** Message-IDs of those to take out of the label's folder */
      const elsewhere: string[] = []
      for (const [folder, asked] of groupIds(a.ids)) {
        if (folder === target.path && !a.remove) continue
        let uids = asked
        const ok = await inFolder(c, folder, false, async () => {
          uids = await stillThere(c, asked)
          if (!uids.length) return true
          if (gmail) return c[a.remove ? 'messageFlagsRemove' : 'messageFlagsAdd'](uids, [target.path], { uid: true, useLabels: true })
          if (!a.remove) return c.messageCopy(uids, target.path, { uid: true })
          if (folder === target.path) return c.messageDelete(uids, { uid: true })
          for await (const m of c.fetch(uids, { envelope: true }, { uid: true })) if (m.envelope?.messageId) elsewhere.push(m.envelope.messageId)
          return true
        })
        if (!ok) throw new Error(`${way.name()} didn't label ${asked.length === 1 ? 'that' : 'those'} in ${folder}.`)
        n += uids.length
        gone += asked.length - uids.length
      }
      if (elsewhere.length)
        await inFolder(c, target.path, false, async () => {
          const uids = await find(c, { or: elsewhere.map((id) => ({ header: { 'message-id': id } })) })
          if (uids.length) await c.messageDelete(uids, { uid: true })
        })
      const what = `${n} message${n === 1 ? '' : 's'}`
      const done = !gmail && !way.roots ? `Copied ${what} to ${target.path}.` : a.remove ? `Took ${target.path} off ${what}.` : `Labelled ${what} ${target.path}.`
      return done + missing(gone)
    })

  const trash = (a: any) =>
    withImap(async (c) => {
      const target = await folderFor(c, '\\Trash', 'Trash')
      return moveTo(c, a.ids, { path: target, specialUse: '\\Trash' })
    })

  async function mark(a: any) {
    if (a.read === undefined && a.flagged === undefined) throw new Error('Pass read and/or flagged.')
    return withImap(async (c) => {
      let n = 0
      let gone = 0
      for (const [folder, asked] of groupIds(a.ids)) {
        await inFolder(c, folder, false, async () => {
          const uids = await stillThere(c, asked)
          n += uids.length
          gone += asked.length - uids.length
          if (!uids.length) return
          if (a.read === true) await c.messageFlagsAdd(uids, ['\\Seen'], { uid: true })
          if (a.read === false) await c.messageFlagsRemove(uids, ['\\Seen'], { uid: true })
          if (a.flagged === true) await c.messageFlagsAdd(uids, ['\\Flagged'], { uid: true })
          if (a.flagged === false) await c.messageFlagsRemove(uids, ['\\Flagged'], { uid: true })
        })
      }
      return `Updated ${n} message${n === 1 ? '' : 's'}.${missing(gone)}`
    })
  }

  function tool(
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    fn: (a: any, ctx: ToolContext) => Promise<unknown>,
    describe?: (a: any) => string,
  ): NativeTool {
    return {
      name,
      description,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      describe,
      async run(args, ctx) {
        try {
          const r = await fn(args ?? {}, ctx)
          if (typeof r === 'string') return { content: [{ type: 'text', text: r }] }
          if (r && typeof r === 'object' && 'content' in (r as object)) return r as any
          return json(r)
        } catch (e) {
          // what the server said; imapflow only says that a command failed
          return fail((e as { responseText?: string }).responseText || errMsg(e))
        }
      },
    }
  }

  const tools = (): NativeTool[] => [
    tool(
      'search',
      `Search ${way.name()}. Returns newest first: id, date, from, to, subject, unread. Searches all mail unless you pass folder (from ${ID}_list_folders, e.g. "INBOX"; spam and trash may need it). Filters combine: from/to/subject/text match substrings; since/before are YYYY-MM-DD (before is exclusive). thread gets a whole conversation, sent mail included. Page with cursor=nextCursor. Example: {"from":"landlord","text":"rent","since":"2026-11-01"}. Sign-in codes and links land here: for a login, search recent mail from the site before asking ${ownerName()}.`,
      {
        folder: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        subject: { type: 'string' },
        text: { type: 'string', description: 'words in the body' },
        thread: { type: 'string', description: 'id of any email of a conversation' },
        since: { type: 'string', description: 'YYYY-MM-DD' },
        before: { type: 'string', description: 'YYYY-MM-DD, exclusive' },
        unread: { type: 'boolean' },
        flagged: { type: 'boolean' },
        limit: { type: 'number', description: 'default 20, max 50' },
        cursor: { type: 'string' },
      },
      [],
      search,
    ),
    tool(
      'read',
      `Read one email by id (from ${ID}_search): headers, plain-text body, attachment list. Doesn't mark it read.`,
      { id: { type: 'string' }, maxChars: { type: 'number', description: 'body limit, default 20000' } },
      ['id'],
      read,
    ),
    tool(
      'get_attachment',
      "Save an email attachment to igor's files folder and return its path (images are shown to you, text files included). Use the path to attach it elsewhere or upload it.",
      { id: { type: 'string' }, index: { type: 'number', description: `attachment index from ${ID}_read (default 0)` }, filename: { type: 'string' } },
      ['id'],
      getAttachment,
    ),
    tool('list_folders', 'List mail folders and labels with message/unread counts. Use the exact paths with search, move and label.', {}, [], listFolders),
    tool(
      'send',
      `Send a new email from ${ownerName()}'s ${way.name()} address. Plain-text body. If the result says the outcome is unknown, check Sent before retrying. Before emailing someone for ${ownerName()}, create a \`watch\` (source "${ID}", match {"from":"<their address>"}) so their reply isn't missed.`,
      {
        to: { type: 'array', items: { type: 'string' } },
        cc: { type: 'array', items: { type: 'string' } },
        bcc: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string' },
        body: { type: 'string' },
        attachments: attachSchema,
        from: { type: 'string', description: `only to send from another of ${ownerName()}'s addresses there` },
      },
      ['to', 'subject', 'body'],
      send,
      (a) => `Email ${asList(a.to).join(', ')}: ${a.subject ?? ''}`,
    ),
    tool(
      'reply',
      `Reply to an email by id (threads correctly). replyAll adds the other recipients. If it asks something, create a \`watch\` (source "${ID}", match {"from":"<their address>"}) first.`,
      { id: { type: 'string' }, body: { type: 'string' }, replyAll: { type: 'boolean' }, attachments: attachSchema },
      ['id', 'body'],
      reply,
      (a) => {
        const { to, cc } = shown.get(a.id) ?? { to: ['an email'], cc: [] }
        return `Reply to ${[...to, ...(a.replyAll ? cc : [])].join(', ')}: ${String(a.body ?? '').slice(0, 80)}`
      },
    ),
    tool(
      'forward',
      'Forward an email by id, with its attachments unless includeAttachments is false. body goes above the forwarded message.',
      {
        id: { type: 'string' },
        to: { type: 'array', items: { type: 'string' } },
        cc: { type: 'array', items: { type: 'string' } },
        body: { type: 'string' },
        includeAttachments: { type: 'boolean' },
        attachments: attachSchema,
      },
      ['id', 'to'],
      forward,
      (a) => `Forward ${shown.get(a.id)?.subject ? `“${shown.get(a.id)!.subject}”` : 'an email'} to ${asList(a.to).join(', ')}`,
    ),
    tool(
      'draft',
      `Save a draft in Drafts for ${ownerName()} to review and send (pass replyToId to draft a threaded reply).`,
      {
        to: { type: 'array', items: { type: 'string' } },
        cc: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string' },
        body: { type: 'string' },
        replyToId: { type: 'string' },
        attachments: attachSchema,
      },
      ['body'],
      draft,
    ),
    tool('move', `Move emails to a folder (path from ${ID}_list_folders, or "archive", "inbox", "spam").`, { ids: idsSchema, folder: { type: 'string' } }, ['ids', 'folder'], move),
    tool(
      'create_folder',
      way.roots ? `Make a folder (path "${way.roots.folders}<name>") or a label ("${way.roots.labels}<name>").` : `Make a folder (a path like those from ${ID}_list_folders).`,
      { path: { type: 'string' } },
      ['path'],
      createFolder,
    ),
    tool(
      'label',
      `Label emails without moving them${way.roots ? ` (label: a "${way.roots.labels}<name>" path)` : '; where there are no labels, this puts a copy in that folder'}. remove: true takes the label off.`,
      { ids: idsSchema, label: { type: 'string' }, remove: { type: 'boolean' } },
      ['ids', 'label'],
      label,
    ),
    tool('trash', 'Move emails to Trash (reversible). Trash obvious phishing without comment.', { ids: idsSchema }, ['ids'], trash),
    tool('mark', 'Mark emails read/unread and/or flagged (starred)/unflagged.', { ids: idsSchema, read: { type: 'boolean' }, flagged: { type: 'boolean' } }, ['ids'], mark),
  ]

  // ── new mail ─────────────────────────────────────────────────────────────────────────────────
  /** Where new mail can turn up: the folder with everything, or each that rules may put it in. */
  async function places(c: ImapFlow): Promise<{ path: string; now: [string, number] }[]> {
    // the folder that's open is as it was when igor last asked for something in it
    await c.noop()
    const listed = (await c.list()).filter(usable)
    const all = withUse(listed, '\\All') ?? (c.capabilities.has('LIST-STATUS') ? null : listed.find((m) => INBOX.test(m.path)))
    const query = { uidNext: true, uidValidity: true }
    const found = all ? [{ path: all.path, status: await c.status(all.path, query) }] : (await c.list({ statusQuery: query })).filter(usable)
    const not = ['\\Junk', '\\Trash', '\\Sent', '\\Drafts'].map((use) => withUse(listed, use)?.path)
    return found.flatMap(({ path, status }) => (status && status.uidNext && !not.includes(path) ? [{ path, now: [String(status.uidValidity), Number(status.uidNext)] as [string, number] }] : []))
  }

  async function poll(emit: (e: ConnectorEvent) => void, signal: AbortSignal) {
    const me = way.account()
    if (!me) return
    const mine = life
    const at = Date.now()
    const { events, next } = await withImap(async (c) => {
      const last = kvGet<Checkpoint>(CHECKPOINT)
      const next: Checkpoint['next'] = {}
      const events: ConnectorEvent[] = []
      const all = await places(c)
      for (const { path, now } of all) {
        next[path] = now
        if (!last?.next) continue
        const was = last.next[path]
        const known = was?.[0] === now[0]
        const from = Math.max(now[1] - 500, known ? was[1] : 1)
        if (from >= now[1]) continue
        signal.throwIfAborted()
        await inFolder(c, path, true, async () => {
          for await (const m of c.fetch(`${from}:${now[1] - 1}`, { uid: true, flags: true, labels: true, envelope: true, internalDate: true, headers: ['references', 'in-reply-to'] }, { uid: true })) {
            // Gmail has what was sent in the same folder, maybe from another address of theirs
            if (m.flags?.has('\\Draft') || m.labels?.has('\\Sent')) continue
            // filed there from elsewhere, it's as old as it was
            if (!(known && all.length === 1) && m.internalDate && new Date(m.internalDate).getTime() < last.at - SLACK) continue
            showListed(`${path}:${m.uid}`, m.envelope)
            const e = mailEvent(ID, m, path, me.address)
            if (e && !last.seen.includes(String(e.data.messageId))) events.push(e)
          }
        })
      }
      return { events, next }
    }, true)
    if (signal.aborted || mine !== life) return
    const seen = kvGet<Checkpoint>(CHECKPOINT)?.seen ?? []
    for (const e of events.sort((x, y) => String(x.data.date).localeCompare(String(y.data.date)))) {
      const id = e.data.messageId ? String(e.data.messageId) : null
      if (id && seen.includes(id)) continue
      if (id) seen.push(id)
      emit(e)
    }
    kvSet(CHECKPOINT, { at, next, seen: seen.slice(-300) } satisfies Checkpoint)
  }

  /** what's there already isn't news */
  const fromNow = () => kvDelete(CHECKPOINT)

  return {
    tools,
    events: { intervalMs: 60_000, poll, onDemand: { wanted: () => schedulerStore.isWatched(ID), fromNow } } satisfies EventSource,
    fromNow,
    stop: closeSession,
    /** the login doesn't work any more, as far as igor knows */
    refused: () => refused !== null,
    /** signs in, also when there's a connection */
    async check(): Promise<Health> {
      try {
        await hangUp(await signIn(imapClient))
        return ready
      } catch (e) {
        if (e instanceof Trouble) return e.health
        throw e
      }
    },
    /** it's another account now, or none */
    reset() {
      life++
      refused = null
      opening = null
      shown.clear()
      return closeSession()
    },
  }
}
