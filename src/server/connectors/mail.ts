// Proton Mail through Proton Mail Bridge (IMAP 1143 / SMTP 1025, STARTTLS with Bridge's own CA).
// Direct imapflow + nodemailer: no subprocess, tool shapes made for agents. Reads never set the \Seen flag (BODY.PEEK). Bridge stores sent copies.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { ImapFlow, type FetchMessageObject, type MessageAddressObject } from 'imapflow'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import type Mail from 'nodemailer/lib/mailer/index.js'
import { kvGet, kvSet } from '../db'
import { logger } from '../log'
import type { ToolContext } from '../tools/types'
import { broken, checkLocalFile, downloadDir, errMsg, fail, json, needsSetup, portOpen, readValues, ready, safeFileName, type ConnectorDef, type Health, type NativeTool } from './common'
import { ownerName } from '../owner'

const log = logger('mail')
const ID = 'mail'
const NAME = 'Proton Mail'
const BRIDGE_DOWN = "Proton Mail Bridge isn't running — open the Bridge app on the Mac"
const WATCH_MAILBOX = 'All Mail'
const CHECKPOINT_KEY = 'connector.mail.watch'

interface MailConfig {
  host: string
  port: number
  smtpPort: number
  user: string
  password: string
  certificate: string
}

function config(): MailConfig | null {
  const v = readValues(ID)
  if (!v?.user || !v.password || !v.host) return null
  return { host: v.host, port: Number(v.port || 1143), smtpPort: Number(v.smtpPort || 1025), user: v.user, password: v.password, certificate: v.certificate ?? '' }
}

export function imapClient(c: MailConfig) {
  const client = new ImapFlow({
    host: c.host,
    port: c.port,
    secure: false,
    doSTARTTLS: true,
    auth: { user: c.user, pass: c.password },
    tls: {
      ...(c.certificate ? { ca: [c.certificate] } : {}),
      // an address has no name to ask for. imapflow says so with `false`, which Bun refuses; the certificate is
      // checked against the address either way
      ...(net.isIP(c.host) ? { servername: '' } : {}),
    },
    logger: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 120_000,
  })
  client.on('error', (e: Error) => log.debug(`imap error: ${e.message}`))
  return client
}

// ── one shared IMAP session for tools, closed after 5 min idle ─────────────────────────────────
let session: ImapFlow | null = null
let connecting: Promise<ImapFlow> | null = null
let idleTimer: NodeJS.Timeout | null = null
let busy = 0

async function withImap<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const cfg = config()
  if (!cfg) throw new Error(`${NAME} isn't set up.`)
  busy++
  if (idleTimer) clearTimeout(idleTimer)
  try {
    if (!session?.usable) {
      session = null
      connecting ??= (async () => {
        const c = imapClient(cfg)
        try {
          await c.connect()
        } catch (e) {
          c.close()
          throw new Error(humanImapError(e))
        }
        c.on('close', () => {
          if (session === c) session = null
        })
        session = c
        return c
      })().finally(() => (connecting = null))
      await connecting
    }
    return await fn(session!)
  } finally {
    busy--
    if (busy === 0) {
      idleTimer = setTimeout(() => void closeSession(), 5 * 60_000)
      idleTimer.unref()
    }
  }
}

async function closeSession() {
  if (idleTimer) clearTimeout(idleTimer)
  const c = session
  session = null
  if (c) await Promise.race([c.logout().catch(() => c.close()), new Promise((r) => setTimeout(r, 3000))]).finally(() => c.close())
}

function humanImapError(e: unknown): string {
  const m = errMsg(e)
  if (/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/.test(m)) return BRIDGE_DOWN
  if (/auth|login|credentials/i.test(m)) return 'Proton Mail Bridge refused the login. The Bridge password may have changed; reconnect Proton Mail in igor.'
  if (/certificate|self.signed|CERT/i.test(m)) return "Proton Mail Bridge's certificate changed; reconnect Proton Mail in igor."
  return `Mail error: ${m}`
}

// ── ids: "<folder>:<uid>" ──────────────────────────────────────────────────────────────────────
export function parseId(id: unknown): { folder: string; uid: number } {
  if (typeof id !== 'string') throw new Error('Pass the message id from mail_search, like "INBOX:1234".')
  const i = id.lastIndexOf(':')
  const uid = Number(id.slice(i + 1))
  if (i <= 0 || !Number.isInteger(uid) || uid <= 0) throw new Error(`"${id}" isn't a message id from mail_search (like "INBOX:1234").`)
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
const parsedAddrs = (a: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value).map((x) => (x.name ? `${x.name} <${x.address}>` : (x.address ?? '')))
const plainAddrs = (a: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(a) ? a : a ? [a] : [])
    .flatMap((x) => x.value)
    .map((x) => x.address ?? '')
    .filter(Boolean)

function dayStart(s: unknown, name: string): Date | undefined {
  if (s === undefined || s === null || s === '') return undefined
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${name} must be a date like 2026-12-01.`)
  return new Date(`${s}T00:00:00Z`)
}

function asList(v: unknown): string[] {
  if (v === undefined || v === null || v === '') return []
  return (Array.isArray(v) ? v : [v])
    .map(String)
    .flatMap((s) => s.split(','))
    .map((s) => s.trim())
    .filter(Boolean)
}

async function specialFolder(c: ImapFlow, use: string, fallback: string) {
  const list = await c.list()
  return list.find((m) => m.specialUse === use)?.path ?? fallback
}

// ── tools ──────────────────────────────────────────────────────────────────────────────────────
async function search(a: any) {
  const folder = typeof a.folder === 'string' && a.folder ? a.folder : WATCH_MAILBOX
  const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 50)
  const offset = Math.max(Number(a.cursor) || 0, 0)
  const q: Record<string, unknown> = {}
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
  if (Object.keys(q).length === 0) q.all = true
  return withImap(async (c) => {
    const lock = await c.getMailboxLock(folder, { readOnly: true })
    try {
      const uids = (await c.search(q as any, { uid: true })) || []
      // newest first by date; consider at most the 500 highest uids
      const recent = uids.slice(-500)
      const dates: { uid: number; at: number }[] = []
      if (recent.length) {
        for await (const m of c.fetch(recent, { uid: true, internalDate: true }, { uid: true })) {
          dates.push({ uid: m.uid, at: m.internalDate ? new Date(m.internalDate).getTime() : 0 })
        }
      }
      dates.sort((x, y) => y.at - x.at)
      const page = dates.slice(offset, offset + limit).map((d) => d.uid)
      const items: unknown[] = []
      if (page.length) {
        const rows: FetchMessageObject[] = []
        for await (const m of c.fetch(page, { uid: true, envelope: true, flags: true, internalDate: true, size: true }, { uid: true })) rows.push(m)
        const byUid = new Map(rows.map((r) => [r.uid, r]))
        for (const uid of page) {
          const m = byUid.get(uid)
          if (!m) continue
          items.push({
            id: `${folder}:${uid}`,
            date: m.internalDate ? new Date(m.internalDate).toISOString() : null,
            from: fmtAddr(m.envelope?.from).join(', '),
            to: fmtAddr(m.envelope?.to).join(', '),
            subject: m.envelope?.subject ?? '',
            unread: !m.flags?.has('\\Seen'),
            ...(m.flags?.has('\\Flagged') ? { flagged: true } : {}),
            messageId: m.envelope?.messageId,
          })
        }
      }
      const next = offset + limit < dates.length ? String(offset + limit) : null
      return {
        folder,
        total: uids.length,
        items,
        nextCursor: next,
        ...(uids.length > 500 ? { note: 'More than 500 matches; only the newest 500 by uid are sorted. Narrow with since/before/from.' } : {}),
      }
    } finally {
      lock.release()
    }
  })
}

async function fetchParsed(c: ImapFlow, id: string): Promise<{ parsed: ParsedMail; flags: Set<string> | undefined; folder: string; uid: number }> {
  const { folder, uid } = parseId(id)
  const lock = await c.getMailboxLock(folder, { readOnly: true })
  try {
    const m = await c.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true })
    if (!m || !m.source) throw new Error(`Message ${id} not found (it may have moved; search again).`)
    return { parsed: await simpleParser(m.source), flags: m.flags, folder, uid }
  } finally {
    lock.release()
  }
}

async function read(a: any) {
  const max = Math.min(Math.max(Number(a.maxChars) || 20_000, 1000), 100_000)
  return withImap(async (c) => {
    const { parsed, flags } = await fetchParsed(c, a.id)
    let body = parsed.text ?? ''
    if (!body.trim() && typeof parsed.html === 'string')
      body = parsed.html
        .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
    return {
      id: a.id,
      messageId: parsed.messageId,
      date: parsed.date?.toISOString(),
      from: parsedAddrs(parsed.from).join(', '),
      to: parsedAddrs(parsed.to).join(', '),
      cc: parsedAddrs(parsed.cc).join(', ') || undefined,
      replyTo: parsedAddrs(parsed.replyTo).join(', ') || undefined,
      subject: parsed.subject ?? '',
      unread: !flags?.has('\\Seen'),
      body: body.length > max ? `${body.slice(0, max)}\n… [cut; ${body.length - max} more characters, pass a larger maxChars]` : body,
      attachments: parsed.attachments.map((x, index) => ({ index, filename: x.filename ?? `attachment-${index}`, mime: x.contentType, size: x.size })),
    }
  })
}

async function getAttachment(a: any) {
  return withImap(async (c) => {
    const { parsed } = await fetchParsed(c, a.id)
    const att = typeof a.filename === 'string' && a.filename ? parsed.attachments.find((x) => x.filename === a.filename) : parsed.attachments[Number(a.index ?? 0)]
    if (!att) throw new Error(`No such attachment. This message has: ${parsed.attachments.map((x, i) => `${i}: ${x.filename}`).join(', ') || 'no attachments'}.`)
    const file = path.join(downloadDir(ID), safeFileName(att.filename, 'attachment'))
    fs.writeFileSync(file, att.content, { mode: 0o600 })
    const info = { path: file, filename: att.filename, mime: att.contentType, size: att.size }
    const content: any[] = [{ type: 'text', text: JSON.stringify(info) }]
    if (/^image\/(png|jpeg|gif|webp)$/.test(att.contentType) && att.size <= 3_500_000) {
      content.push({ type: 'image', data: att.content.toString('base64'), mimeType: att.contentType })
    } else if (/^text\/|json|csv|xml/.test(att.contentType) && att.size <= 200_000) {
      content.push({ type: 'text', text: att.content.toString('utf8').slice(0, 50_000) })
    }
    return { content }
  })
}

async function listFolders() {
  return withImap(async (c) => {
    const list = await c.list({ statusQuery: { messages: true, unseen: true } })
    return list
      .filter((m) => !m.flags?.has('\\Noselect'))
      .map((m) => ({ path: m.path, ...(m.specialUse ? { role: m.specialUse.replace('\\', '').toLowerCase() } : {}), messages: m.status?.messages, unread: m.status?.unseen }))
  })
}

function smtp(c: MailConfig) {
  return nodemailer.createTransport({
    host: c.host,
    port: c.smtpPort,
    secure: false,
    requireTLS: true,
    auth: { user: c.user, pass: c.password },
    tls: c.certificate ? { ca: [c.certificate] } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 90_000,
  })
}

function attachmentsFrom(list: unknown): Mail.Attachment[] {
  const paths = asList(list)
  let total = 0
  return paths.map((p) => {
    const real = checkLocalFile(p)
    total += fs.statSync(real).size
    if (total > 25_000_000) throw new Error('Attachments add up to more than 25 MB; Proton Mail would refuse them.')
    return { path: real, filename: path.basename(p) }
  })
}

async function sendMail(msg: Mail.Options): Promise<string> {
  const cfg = config()
  if (!cfg) throw new Error(`${NAME} isn't set up.`)
  const t = smtp(cfg)
  try {
    const info = await t.sendMail({ from: cfg.user, ...msg })
    const rejected = (info.rejected ?? []).map(String)
    if (rejected.length) return `Sent, but these addresses were rejected: ${rejected.join(', ')}. Message-ID ${info.messageId}`
    return `Sent. Message-ID ${info.messageId}`
  } catch (e) {
    const err = e as { responseCode?: number; code?: string; message: string }
    if (err.code === 'ECONNREFUSED') throw new Error(`Not sent: ${BRIDGE_DOWN}.`)
    if (err.responseCode || err.code === 'EAUTH' || err.code === 'EENVELOPE' || err.code === 'EMESSAGE') throw new Error(`Not sent: ${err.message}`)
    // connection dropped mid-send: we can't know if it went out
    throw new Error(`The send may or may not have gone through (${err.message}). Check Sent with mail_search {"folder":"Sent","since":"<today>"} before trying again — never resend blindly.`)
  } finally {
    t.close()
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

async function reply(a: any) {
  const cfg = config()!
  const original = await withImap((c) => fetchParsed(c, a.id))
  const p = original.parsed
  const me = cfg.user.toLowerCase()
  const replyTo = plainAddrs(p.replyTo).length ? plainAddrs(p.replyTo) : plainAddrs(p.from)
  const to = replyTo.filter((x) => x.toLowerCase() !== me)
  const cc = a.replyAll ? [...plainAddrs(p.to), ...plainAddrs(p.cc)].filter((x) => x.toLowerCase() !== me && !to.includes(x)) : []
  const refs = [...(Array.isArray(p.references) ? p.references : p.references ? [p.references] : []), ...(p.messageId ? [p.messageId] : [])]
  const subject = /^re:/i.test(p.subject ?? '') ? (p.subject ?? '') : `Re: ${p.subject ?? ''}`
  return sendMail({
    to: to.length ? to : replyTo,
    cc,
    subject,
    text: String(a.body ?? ''),
    inReplyTo: p.messageId,
    references: refs,
    attachments: attachmentsFrom(a.attachments),
  })
}

async function forward(a: any) {
  const to = asList(a.to)
  if (!to.length) throw new Error('Who should it go to? Pass `to`.')
  const p = (await withImap((c) => fetchParsed(c, a.id))).parsed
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
  const cfg = config()!
  let extra: Partial<Mail.Options> = {}
  if (a.replyToId) {
    const p = (await withImap((c) => fetchParsed(c, a.replyToId))).parsed
    extra = {
      inReplyTo: p.messageId,
      references: [...(Array.isArray(p.references) ? p.references : p.references ? [p.references] : []), ...(p.messageId ? [p.messageId] : [])],
    }
    if (!a.to) extra.to = plainAddrs(p.replyTo).length ? plainAddrs(p.replyTo) : plainAddrs(p.from)
    if (!a.subject) extra.subject = /^re:/i.test(p.subject ?? '') ? p.subject : `Re: ${p.subject ?? ''}`
  }
  const raw = await new MailComposer({
    from: cfg.user,
    to: asList(a.to),
    cc: asList(a.cc),
    subject: String(a.subject ?? ''),
    text: String(a.body ?? ''),
    attachments: attachmentsFrom(a.attachments),
    ...extra,
  })
    .compile()
    .build()
  return withImap(async (c) => {
    const drafts = await specialFolder(c, '\\Drafts', 'Drafts')
    const res = await c.append(drafts, raw, ['\\Draft', '\\Seen'])
    return `Draft saved in ${drafts}${res && res.uid ? ` (id ${drafts}:${res.uid})` : ''}. ${ownerName()} can review and send it from Proton Mail.`
  })
}

async function move(a: any) {
  const target = String(a.folder ?? '')
  if (!target) throw new Error('Pass the target folder path (see mail_list_folders).')
  return withImap(async (c) => moveTo(c, a.ids, target))
}

async function moveTo(c: ImapFlow, ids: unknown, target: string) {
  let moved = 0
  for (const [folder, uids] of groupIds(ids)) {
    if (folder === target) continue
    const lock = await c.getMailboxLock(folder)
    try {
      const res = await c.messageMove(uids, target, { uid: true })
      if (res) moved += uids.length
    } finally {
      lock.release()
    }
  }
  return `Moved ${moved} message${moved === 1 ? '' : 's'} to ${target}.`
}

async function trash(a: any) {
  return withImap(async (c) => {
    const target = await specialFolder(c, '\\Trash', 'Trash')
    return `${await moveTo(c, a.ids, target)} (can be restored from Trash)`
  })
}

async function mark(a: any) {
  if (a.read === undefined && a.flagged === undefined) throw new Error('Pass read and/or flagged.')
  return withImap(async (c) => {
    let n = 0
    for (const [folder, uids] of groupIds(a.ids)) {
      const lock = await c.getMailboxLock(folder)
      try {
        if (a.read === true) await c.messageFlagsAdd(uids, ['\\Seen'], { uid: true })
        if (a.read === false) await c.messageFlagsRemove(uids, ['\\Seen'], { uid: true })
        if (a.flagged === true) await c.messageFlagsAdd(uids, ['\\Flagged'], { uid: true })
        if (a.flagged === false) await c.messageFlagsRemove(uids, ['\\Flagged'], { uid: true })
        n += uids.length
      } finally {
        lock.release()
      }
    }
    return `Updated ${n} message${n === 1 ? '' : 's'}.`
  })
}

const idsSchema = { type: 'array', items: { type: 'string' }, description: 'message ids from mail_search, e.g. ["INBOX:1234"]' }
const attachSchema = { type: 'array', items: { type: 'string' }, description: "absolute paths of files in igor's files folder or a temp folder" }

function tool(
  name: string,
  description: string,
  effect: NativeTool['effect'],
  properties: Record<string, unknown>,
  required: string[],
  fn: (a: any, ctx: ToolContext) => Promise<unknown>,
  describe?: (a: any) => string,
): NativeTool {
  return {
    name,
    description,
    effect,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    describe,
    async run(args, ctx) {
      try {
        const r = await fn(args ?? {}, ctx)
        if (typeof r === 'string') return { content: [{ type: 'text', text: r }] }
        if (r && typeof r === 'object' && 'content' in (r as object)) return r as any
        return json(r)
      } catch (e) {
        return fail(errMsg(e))
      }
    },
  }
}

const mailTools = (): NativeTool[] => [
  tool(
    'search',
    'Search Proton Mail. Returns newest first: id, date, from, to, subject, unread. Searches "All Mail" unless you pass folder (exact path from mail_list_folders, e.g. "INBOX", "Folders/money"). Filters combine: from/to/subject/text match substrings; since/before are YYYY-MM-DD (before is exclusive). Page with cursor=nextCursor. Example: {"from":"landlord","text":"rent","since":"2026-11-01"}.',
    'read',
    {
      folder: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      subject: { type: 'string' },
      text: { type: 'string', description: 'words in the body' },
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
    "Read one email by id (from mail_search): headers, plain-text body, attachment list. Doesn't mark it read.",
    'read',
    { id: { type: 'string' }, maxChars: { type: 'number', description: 'body limit, default 20000' } },
    ['id'],
    read,
  ),
  tool(
    'get_attachment',
    "Save an email attachment to igor's files folder and return its path (images are shown to you, text files included). Use the path to attach it elsewhere or upload it to Drive.",
    'read',
    { id: { type: 'string' }, index: { type: 'number', description: 'attachment index from mail_read (default 0)' }, filename: { type: 'string' } },
    ['id'],
    getAttachment,
  ),
  tool('list_folders', 'List mail folders and labels with message/unread counts. Use the exact paths with search and move.', 'read', {}, [], listFolders),
  tool(
    'send',
    `Send a new email from ${ownerName()}'s Proton address. Plain-text body. If the result says the outcome is unknown, check Sent before retrying. Before messaging someone for ${ownerName()}, set up a \`watch\` for their reply.`,
    'external',
    {
      to: { type: 'array', items: { type: 'string' } },
      cc: { type: 'array', items: { type: 'string' } },
      bcc: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' },
      body: { type: 'string' },
      attachments: attachSchema,
      from: { type: 'string', description: `only to send from another of ${ownerName()}'s Proton addresses` },
    },
    ['to', 'subject', 'body'],
    send,
    (a) => `Email ${asList(a.to).join(', ')}: ${a.subject ?? ''}`,
  ),
  tool(
    'reply',
    'Reply to an email by id (threads correctly). replyAll adds the other recipients.',
    'external',
    { id: { type: 'string' }, body: { type: 'string' }, replyAll: { type: 'boolean' }, attachments: attachSchema },
    ['id', 'body'],
    reply,
    (a) => `Reply${a.replyAll ? ' to all' : ''} to email ${a.id}: ${String(a.body ?? '').slice(0, 80)}`,
  ),
  tool(
    'forward',
    'Forward an email by id, with its attachments unless includeAttachments is false. body goes above the forwarded message.',
    'external',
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
    (a) => `Forward email ${a.id} to ${asList(a.to).join(', ')}`,
  ),
  tool(
    'draft',
    `Save a draft in Drafts for ${ownerName()} to review and send (pass replyToId to draft a threaded reply).`,
    'write',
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
  tool(
    'move',
    'Move emails to a folder (exact path from mail_list_folders, e.g. "Archive", "Folders/money"). Filing rules: statements and paid orders = money; appointments, travel and shipping notices are not receipts.',
    'write',
    { ids: idsSchema, folder: { type: 'string' } },
    ['ids', 'folder'],
    move,
  ),
  tool('trash', 'Move emails to Trash (reversible). Trash obvious phishing without comment.', 'write', { ids: idsSchema }, ['ids'], trash),
  tool('mark', 'Mark emails read/unread and/or flagged (starred)/unflagged.', 'write', { ids: idsSchema, read: { type: 'boolean' }, flagged: { type: 'boolean' } }, ['ids'], mark),
]

// ── event source: new mail in All Mail (UID checkpoint in kv; own address ignored) ─────────────
interface Checkpoint {
  uidValidity: string
  lastUid: number
}

export function mailEvent(m: { uid: number; envelope?: FetchMessageObject['envelope']; internalDate?: Date | string; headers?: Buffer }, mailbox: string, own: string) {
  const env = m.envelope ?? {}
  const from = env.from?.[0]
  const fromAddress = (from?.address ?? '').toLowerCase()
  if (!fromAddress || fromAddress === own.toLowerCase()) return null
  const headers = (m.headers?.toString('utf8') ?? '').replace(/\r?\n[ \t]+/g, ' ')
  const references = [...headers.matchAll(/^(?:references|in-reply-to):([^\r\n]*)/gim)].flatMap((x) => x[1].match(/<[^<>\s]+>/g) ?? [])
  if (env.inReplyTo && !references.includes(env.inReplyTo)) references.push(env.inReplyTo)
  const subject = String(env.subject ?? '').slice(0, 300)
  const fromName = from?.name ?? ''
  return {
    source: ID,
    kind: 'email-received',
    summary: `Email from ${fromName || fromAddress}: ${subject || '(no subject)'}`,
    data: {
      id: `${mailbox}:${m.uid}`,
      messageId: env.messageId ?? null,
      from: fromName ? `${fromName} <${fromAddress}>` : fromAddress,
      fromAddress,
      fromName,
      to: fmtAddr(env.to),
      cc: fmtAddr(env.cc),
      subject,
      date: m.internalDate ? new Date(m.internalDate).toISOString() : null,
      inReplyTo: env.inReplyTo ?? null,
      references: [...new Set(references)],
    },
  }
}

async function pollMail(emit: (e: any) => void, signal: AbortSignal) {
  const cfg = config()
  if (!cfg) return
  if (!(await portOpen(cfg.host, cfg.port))) throw new Error(BRIDGE_DOWN)
  const c = imapClient(cfg)
  const abort = () => c.close()
  signal.addEventListener('abort', abort, { once: true })
  try {
    await c.connect()
    const lock = await c.getMailboxLock(WATCH_MAILBOX, { readOnly: true })
    try {
      const mb = c.mailbox as { uidValidity: bigint; uidNext: number }
      const validity = String(mb.uidValidity)
      const next = Number(mb.uidNext)
      const cp = kvGet<Checkpoint>(CHECKPOINT_KEY)
      if (!cp || cp.uidValidity !== validity || cp.lastUid >= next) {
        if (cp) log.info('mail watch: mailbox identity changed, starting from now')
        kvSet(CHECKPOINT_KEY, { uidValidity: validity, lastUid: next - 1 })
        return
      }
      const end = Math.min(next - 1, cp.lastUid + 100)
      if (end <= cp.lastUid) return
      for await (const m of c.fetch(`${cp.lastUid + 1}:${end}`, { uid: true, envelope: true, internalDate: true, headers: ['references', 'in-reply-to'] }, { uid: true })) {
        const ev = mailEvent(m, WATCH_MAILBOX, cfg.user)
        if (ev) emit(ev)
      }
      kvSet(CHECKPOINT_KEY, { uidValidity: validity, lastUid: end })
    } finally {
      lock.release()
    }
  } catch (e) {
    throw new Error(humanImapError(e))
  } finally {
    signal.removeEventListener('abort', abort)
    await Promise.race([c.logout().catch(() => {}), new Promise((r) => setTimeout(r, 3000))])
    c.close()
  }
}

async function health(): Promise<Health> {
  const cfg = config()
  if (!cfg) return needsSetup("Proton Mail isn't connected yet: add the login and certificate from the Proton Mail Bridge app in this connector's settings.")
  if (!cfg.certificate) return needsSetup("Proton Mail still needs Bridge's certificate: paste it in this connector's settings.")
  if (!(await portOpen(cfg.host, cfg.port))) return broken(BRIDGE_DOWN)
  return ready
}

export const mail: ConnectorDef = {
  id: ID,
  name: NAME,
  description: 'Your Proton Mail through Proton Mail Bridge.',
  icon: 'mail',
  capabilities: ['Search and read email', 'Save attachments', 'Send, reply and forward', 'Draft, file, trash and flag', 'Notice new mail for watches'],
  health,
  async deepCheck() {
    const h = await health()
    if (h.state !== 'ready') return h
    try {
      await withImap(async (c) => c.status('INBOX', { messages: true }))
      return ready
    } catch (e) {
      return broken(errMsg(e))
    }
  },
  native: { tools: mailTools, stop: closeSession },
  events: { intervalMs: 60_000, poll: pollMail },
  settings: [
    { key: 'host', label: 'Bridge address', kind: 'text', placeholder: '127.0.0.1', required: true, help: 'Where Proton Mail Bridge runs. On this Mac it is 127.0.0.1.' },
    { key: 'port', label: 'IMAP port', kind: 'number', placeholder: '1143', help: 'Shown in the Bridge app under your account. Leave empty for 1143.' },
    { key: 'smtpPort', label: 'SMTP port', kind: 'number', placeholder: '1025', help: 'Shown in the Bridge app under your account. Leave empty for 1025.' },
    { key: 'user', label: 'Bridge username', kind: 'text', placeholder: 'you@proton.me', required: true, help: 'Your address as the Bridge app shows it.' },
    { key: 'password', label: 'Bridge password', kind: 'secret', required: true, help: 'From the Bridge app, not your Proton password.' },
    {
      key: 'certificate',
      label: 'Bridge certificate',
      kind: 'multiline', // a public certificate, not a secret: shown back so the owner can see and clear it
      placeholder: '-----BEGIN CERTIFICATE-----',
      required: true,
      help: 'Bridge signs its own certificate, so igor needs to know it. Export it from the Bridge app (Settings → Advanced → Export TLS certificates) and paste the cert.pem text here.',
    },
  ],
  reset: closeSession,
}
