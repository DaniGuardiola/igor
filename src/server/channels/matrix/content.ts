// Pure mapping between Matrix events/content and igor concepts. No I/O here (unit-tested).
import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'
import { actionPath, type ActionPart, type Approval, type MessagePart } from '@shared/types'
import { bareEmoji, NO_EMOJI, YES_EMOJI } from '@shared/emoji'
import type { EncryptedFile } from './media'

// ── outbound formatting ─────────────────────────────────────────────────────

/** Markdown → Matrix `body` + HTML `formatted_body` (raw HTML and dangerous links are escaped). */
export function formattedMessage(text: string) {
  return {
    body: text,
    format: 'org.matrix.custom.html' as const,
    formatted_body: micromark(text, {
      extensions: [gfm()],
      htmlExtensions: [gfmHtml()],
      allowDangerousHtml: false,
      allowDangerousProtocol: false,
    }).trim(),
  }
}

/** The texts that should go out for a message, and their places in it. Thinking/tool parts and private notes never leave. */
export function outboundTexts(parts: MessagePart[]): { text: string; part: number }[] {
  return parts.flatMap((p, part) => (p.type === 'text' && !p.private && p.text.trim() ? [{ text: p.text.trim(), part }] : []))
}

/** All a message says, as one text */
export const outboundText = (parts: MessagePart[]): string =>
  outboundTexts(parts)
    .map((t) => t.text)
    .join('\n\n')

/**
 * The message's action cards as lines of text with a link into the web app ("Connect your calendar
 * (a note): https://…/plugins/calendar"). Cards only open a page; Matrix can't show buttons.
 */
export function actionLines(parts: MessagePart[], publicUrl: string, agentSlug: string): string {
  return parts
    .filter((p): p is ActionPart => p.type === 'action')
    .map((p) => {
      const link = joinUrl(publicUrl, actionPath(p, agentSlug))
      if (p.action === 'take_over') return `${p.title}: ${p.note}\n${link}`
      return `${p.title}${p.note ? ` (${p.note})` : ''}: ${link}`
    })
    .join('\n')
}

export function outboundFiles(parts: MessagePart[]) {
  return parts.filter((p): p is Extract<MessagePart, { type: 'file' }> => p.type === 'file')
}

const DETAIL_MAX = 1500

export function approvalText(a: Pick<Approval, 'title' | 'detail' | 'status'>): string {
  const lines = [`✋ **Needs your OK:** ${a.title.trim()}`]
  let detail = (a.detail || '').trim()
  if (detail && detail !== a.title.trim()) {
    if (detail.length > DETAIL_MAX) detail = detail.slice(0, DETAIL_MAX).trimEnd() + ' …'
    lines.push(
      detail
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n'),
    )
  }
  lines.push(a.status === 'pending' ? '✅ yes · ❌ no' : a.status === 'approved' ? '✅ You said yes' : a.status === 'denied' ? '❌ You said no' : '⌛ No answer, so it didn’t')
  return lines.join('\n\n')
}

export function joinUrl(base: string, rel: string): string {
  if (/^https?:\/\//.test(rel)) return rel
  return base.replace(/\/+$/, '') + '/' + rel.replace(/^\/+/, '')
}

// ── approval answers ────────────────────────────────────────────────────────

const YES = new Set(['yes', 'y', 'yeah', 'yep', 'yup', 'ok', 'okay', 'k', 'sure', 'go', 'go ahead', 'do it', 'approve', 'approved', 'allow', 'si', 'sí', 'vale', 'dale', ...YES_EMOJI])
const NO = new Set(['no', 'n', 'nope', 'nah', 'deny', 'denied', "don't", 'don’t', 'dont', 'stop', 'cancel', 'reject', ...NO_EMOJI])

function normalizeAnswer(text: string) {
  return bareEmoji(text)
    .trim()
    .toLowerCase()
    .replace(/[.!\s]+$/u, '')
    .replace(/\s+/g, ' ')
}

/** "yes"/"ok"/"✅" → true, "no"/"❌" → false, anything else → null (a normal message). */
export function parseApprovalAnswer(text: string): boolean | null {
  const t = normalizeAnswer(text)
  if (YES.has(t)) return true
  if (NO.has(t)) return false
  return null
}

// ── inbound mapping ─────────────────────────────────────────────────────────

/** A decrypted event, as plain data (type + content after decryption). */
export interface RawEvent {
  event_id?: string
  type?: string
  sender?: string
  origin_server_ts?: number
  /** what a redaction takes away (newer rooms have it in the content) */
  redacts?: string
  content?: Record<string, any>
}

export type MediaKind = 'image' | 'file' | 'audio'

/** The event a message answers, and its words when the app put them in front (older ones do) */
export interface Answers {
  replyTo?: string
  quoted?: string
}

export type Inbound =
  | { kind: 'ignore' }
  | ({ kind: 'text'; text: string } & Answers)
  | ({
      kind: 'media'
      media: MediaKind
      /** caption written with the attachment, or '' */
      caption: string
      name: string
      mime: string
      size?: number
      url?: string
      file?: EncryptedFile
    } & Answers)
  | { kind: 'video' }
  | { kind: 'reaction'; target: string; key: string }
  | { kind: 'redaction'; target: string }

/** Split the legacy reply fallback ("> <@user> quoted\n> more\n\nreply") from the reply. Apps stopped sending it with Matrix 1.13. */
export function stripReplyFallback(body: string): { text: string; quoted: string | null } {
  const m = /^((?:>[^\n]*\n)+)\n/.exec(body)
  if (!m) return { text: body, quoted: null }
  const quoted = m[1]
    .split('\n')
    .map((l) => l.replace(/^> ?/, ''))
    .join('\n')
    .replace(/^\* ?/, '')
    .replace(/^<[^>]+> /, '')
    .trim()
  return { text: body.slice(m[0].length), quoted: quoted || null }
}

const DEFAULT_MIME: Record<MediaKind, string> = { image: 'image/jpeg', audio: 'audio/ogg', file: 'application/octet-stream' }

export function mapInbound(ev: RawEvent, owner: string): Inbound {
  if (ev.sender !== owner) return { kind: 'ignore' }
  const content = ev.content ?? {}
  const rel = content['m.relates_to'] ?? {}
  if (ev.type === 'm.reaction') {
    if (rel.rel_type === 'm.annotation' && typeof rel.event_id === 'string' && typeof rel.key === 'string') return { kind: 'reaction', target: rel.event_id, key: rel.key }
    return { kind: 'ignore' }
  }
  if (ev.type === 'm.room.redaction') {
    const target = ev.redacts ?? content.redacts
    return typeof target === 'string' ? { kind: 'redaction', target } : { kind: 'ignore' }
  }
  if (ev.type !== 'm.room.message') return { kind: 'ignore' }
  if (rel.rel_type === 'm.replace') return { kind: 'ignore' } // edits: the original already went in
  // in a thread every message names the one before it, for apps that don't know threads
  const replyTo = !rel.is_falling_back && typeof rel['m.in_reply_to']?.event_id === 'string' ? (rel['m.in_reply_to'].event_id as string) : undefined
  const msgtype = content.msgtype
  const body = typeof content.body === 'string' ? content.body : ''
  if (msgtype === 'm.text' || msgtype === 'm.emote' || msgtype === 'm.notice') {
    const { text, quoted } = replyTo ? stripReplyFallback(body) : { text: body, quoted: null }
    const said = text.trim()
    if (!said) return { kind: 'ignore' }
    return { kind: 'text', text: msgtype === 'm.emote' ? `* ${said}` : said, ...(replyTo ? { replyTo } : {}), ...(quoted ? { quoted } : {}) }
  }
  if (msgtype === 'm.video') return { kind: 'video' }
  if (msgtype === 'm.image' || msgtype === 'm.file' || msgtype === 'm.audio') {
    const media: MediaKind = msgtype === 'm.image' ? 'image' : msgtype === 'm.audio' ? 'audio' : 'file'
    const filename = typeof content.filename === 'string' ? content.filename : undefined
    const name = sanitizeName(filename || body || defaultName(media))
    // Newer clients put the caption in body and the name in filename; older ones only send body = name.
    const caption = media !== 'audio' && filename && body && body !== filename ? body.trim() : ''
    const mime = typeof content.info?.mimetype === 'string' && content.info.mimetype ? content.info.mimetype : DEFAULT_MIME[media]
    const size = typeof content.info?.size === 'number' ? content.info.size : undefined
    const url = typeof content.url === 'string' ? content.url : undefined
    const file = content.file && typeof content.file.url === 'string' ? (content.file as EncryptedFile) : undefined
    if (!url && !file) return { kind: 'ignore' }
    return { kind: 'media', media, caption, name, mime, size, url, file, ...(replyTo ? { replyTo } : {}) }
  }
  return { kind: 'ignore' }
}

function defaultName(media: MediaKind) {
  return media === 'image' ? 'image.jpg' : media === 'audio' ? 'voice.ogg' : 'attachment'
}

export function sanitizeName(name: string) {
  const clean = name
    .replace(/[/\\\0]/g, '_')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .slice(0, 120)
  return clean && clean !== '.' && clean !== '..' ? clean : 'attachment'
}

export function oneLine(s: string, max: number) {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}
