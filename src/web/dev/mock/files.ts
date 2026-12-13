// Files in a chat, and a voice note's words.
import fs from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import { nid } from './state'

interface MockFile {
  name: string
  mime: string
  bytes: Uint8Array
}
export let files = new Map<string, MockFile>()

const bytes = (s: string) => new TextEncoder().encode(s)
const read = (file: string) => new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, file)))

/** two pages with a few words */
function pdf(): Uint8Array {
  const page = (words: string) => {
    const stream = `BT /F1 22 Tf 72 720 Td (${words}) Tj ET`
    return `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    page('Northwind M: terms and conditions'),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    page('You can leave any month.'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const at = objects.map((o, i) => {
    const offset = out.length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return offset
  })
  const xref = out.length
  out += `xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  return bytes(`${out}trailer\n<< /Size ${at.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`)
}

/** two seconds of a quiet tone */
function wav(): Uint8Array {
  const rate = 8000
  const n = rate * 2
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n * 2, 4)
  b.write('WAVEfmt ', 8)
  for (const [v, at] of [
    [16, 16],
    [rate, 24],
    [rate * 2, 28],
    [n * 2, 40],
  ] as const)
    b.writeUInt32LE(v, at)
  for (const [v, at] of [
    [1, 20],
    [1, 22],
    [2, 32],
    [16, 34],
  ] as const)
    b.writeUInt16LE(v, at)
  b.write('data', 36)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / rate) * 440 * 2 * Math.PI) * 3000), 44 + i * 2)
  return new Uint8Array(b)
}

/** the ones in Wren's chat (talk.ts); 'f-gone' isn't here any more */
const seed = (): [string, MockFile][] => [
  ['f-contract', { name: 'contract.pdf', mime: 'application/pdf', bytes: pdf() }],
  ['f-esim', { name: 'esim.webm', mime: 'video/webm', bytes: read('clip.webm') }],
  ['f-map', { name: 'coverage.webp', mime: 'image/webp', bytes: read('../../../../docs/images/chat-light.webp') }],
  ['f-shop', { name: 'shop.webp', mime: 'image/webp', bytes: read('../../../../docs/images/computer-light.webp') }],
  [
    'f-usage',
    {
      name: 'usage.csv',
      mime: 'text/csv',
      bytes: bytes(`month,data_gb,calls_min,note\n${['Jul', 'Aug', 'Sep', 'Oct', 'Nov'].map((m, i) => `${m},${14 + i * 2},${80 - i * 7},"${i === 1 ? 'on holiday, abroad' : ''}"`).join('\n')}\n`),
    },
  ],
  [
    'f-notes',
    {
      name: 'notes.md',
      mime: 'text/markdown',
      bytes: bytes('# Moving a number\n\n- It takes one working day\n- The old card stops **by itself**\n\n| Day | What |\n|---|---|\n| 1 | Ask |\n| 2 | Done |\n'),
    },
  ],
  [
    'f-offer',
    { name: 'offer.html', mime: 'text/html', bytes: bytes('<!doctype html><h1>Northwind M</h1><p>25 GB for <b>$14</b> a month.</p><script>document.body.style.background = "red"</script>') },
  ],
  ['f-call', { name: 'hotline.wav', mime: 'audio/wav', bytes: wav() }],
]

export function resetFiles() {
  files = new Map(seed())
}

export function fileRoutes(app: Hono) {
  app.post('/api/files', async (c) => {
    const body = await c.req.parseBody()
    const file = body.file
    if (!(file instanceof File)) return c.json({ error: 'No file.' }, 400)
    const id = nid('f')
    const name = typeof body.name === 'string' ? body.name : file.name
    files.set(id, { name, mime: file.type || 'application/octet-stream', bytes: new Uint8Array(await file.arrayBuffer()) })
    return c.json({ id, name, mime: file.type, size: file.size })
  })
  app.get('/api/files/:id', (c) => {
    const f = files.get(c.req.param('id'))
    if (!f) return c.json({ error: 'No such file.' }, 404)
    // like the real one: what's in a file does nothing by itself (a PDF's viewer doesn't work in a sandbox)
    const csp: Record<string, string> =
      f.mime === 'application/pdf' ? {} : { 'content-security-policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'" }
    const type = /^text\/(?!html)/.test(f.mime) ? 'text/plain; charset=utf-8' : f.mime
    return new Response(f.bytes as BodyInit, { headers: { 'content-type': type, 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`, ...csp } })
  })
  app.post('/api/transcribe', async (c) => {
    await new Promise((r) => setTimeout(r, 800))
    return c.json({ text: 'remind me to water the plants tomorrow at nine' })
  })
}
