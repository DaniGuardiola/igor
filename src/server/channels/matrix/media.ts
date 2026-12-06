// Encrypted attachments (Matrix spec "v2", AES-256-CTR + sha256), and SVG → PNG for bot avatars.
import { execFile } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** A 512 px PNG of an SVG file, drawn by macOS Quick Look; null where that isn't available. */
export async function svgToPng(file: string): Promise<Buffer | null> {
  if (process.platform !== 'darwin') return null
  const dir = await mkdtemp(path.join(tmpdir(), 'igor-svg-'))
  try {
    const src = path.join(dir, 'avatar.svg')
    await copyFile(file, src)
    await new Promise<void>((resolve, reject) =>
      execFile('/usr/bin/qlmanage', ['-t', '-s', '512', '-o', dir, src], { timeout: 20_000 }, (err) => (err ? reject(err) : resolve())),
    )
    const png = await readFile(path.join(dir, 'avatar.svg.png'))
    return png.subarray(1, 4).toString('latin1') === 'PNG' ? png : null
  } catch {
    return null
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export const MAX_INBOUND_BYTES = 10 * 1024 * 1024
export const MAX_OUTBOUND_BYTES = 50 * 1024 * 1024

export type EncryptedFile = {
  url: string
  v: string
  key: { k: string; kty: string; alg: string }
  iv: string
  hashes: { sha256: string }
}

export function decryptAttachment(bytes: Buffer, file: EncryptedFile): Buffer {
  if (file.v !== 'v2' || file.key?.kty !== 'oct' || file.key.alg !== 'A256CTR') throw new Error('Unsupported attachment encryption')
  const key = Buffer.from(file.key.k, 'base64url')
  const iv = Buffer.from(file.iv, 'base64')
  const hash = Buffer.from(file.hashes.sha256, 'base64')
  const actual = createHash('sha256').update(bytes).digest()
  if (key.length !== 32 || iv.length !== 16 || hash.length !== actual.length || !timingSafeEqual(hash, actual))
    throw new Error('Attachment integrity check failed')
  const cipher = createDecipheriv('aes-256-ctr', key, iv)
  return Buffer.concat([cipher.update(bytes), cipher.final()])
}

export function encryptAttachment(bytes: Buffer) {
  const key = randomBytes(32)
  const iv = Buffer.concat([randomBytes(8), Buffer.alloc(8)])
  const cipher = createCipheriv('aes-256-ctr', key, iv)
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()])
  return {
    ciphertext,
    file: {
      v: 'v2',
      key: { kty: 'oct', alg: 'A256CTR', ext: true, key_ops: ['encrypt', 'decrypt'], k: key.toString('base64url') },
      iv: iv.toString('base64').replace(/=+$/, ''),
      hashes: { sha256: createHash('sha256').update(ciphertext).digest('base64').replace(/=+$/, '') },
    },
  }
}

/** Authenticated media download URL for an mxc:// URI. */
export function mediaUrl(homeserver: string, mxc: string) {
  const match = /^mxc:\/\/([^/?#]+)\/([^/?#]+)$/.exec(mxc)
  if (!match) throw new Error('Invalid Matrix attachment URL')
  const url = new URL(homeserver)
  url.pathname = '/_matrix/client/v1/media/download/' + encodeURIComponent(match[1]) + '/' + encodeURIComponent(match[2])
  url.search = ''
  url.hash = ''
  return url
}

export class TooLargeError extends Error {}

/** Read a response body, refusing more than `limit` bytes. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, limit = MAX_INBOUND_BYTES): Promise<Buffer> {
  if (!body) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let size = 0
  const reader = body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new TooLargeError('Attachment is too large')
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks)
}

/** Download (and decrypt, if encrypted) an attachment. 30 s deadline, 10 MB cap. */
export async function downloadAttachment(homeserver: string, token: string, src: { url?: string; file?: EncryptedFile }): Promise<Buffer> {
  const res = await fetch(mediaUrl(homeserver, src.file?.url || src.url || ''), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
  })
  if (!res.ok) throw new Error(`Attachment download failed (${res.status})`)
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared > MAX_INBOUND_BYTES) {
    res.body?.cancel().catch(() => {})
    throw new TooLargeError('Attachment is too large')
  }
  const bytes = await readLimited(res.body)
  return src.file ? decryptAttachment(bytes, src.file) : bytes
}
