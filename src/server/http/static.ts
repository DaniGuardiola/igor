// The built web app (dist/web): hashed assets cached forever, index.html for every client route.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { paths } from '../config'

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.m4a': 'audio/mp4',
}

export const webRoot = () => path.join(paths.repo, 'dist', 'web')

/** For a picture that never changes at its address. An SVG opened on its own loads and runs nothing. */
export const PICTURE_HEADERS = {
  'Cache-Control': 'public, max-age=31536000, immutable',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
}

/**
 * Nobody frames igor: not even the live view, which is another port of the same host on this Mac. And no picture comes from
 * elsewhere: its address could carry away what an assistant was tricked into putting there. Scripts are igor's own files, and the
 * one in the page that sets the theme.
 */
function pagePolicy(html: string) {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => ` 'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`)
  return `frame-ancestors 'none'; img-src 'self' data: blob:; script-src 'self'${inline.join('')}; object-src 'none'; base-uri 'none'; form-action 'self'`
}

/** Stream a file from disk as a Response. `range`: the request's header; Safari plays nothing that can't be asked for in parts. */
export function fileResponse(file: string, headers: Record<string, string> = {}, method = 'GET', range?: string): Response {
  const { size } = fs.statSync(file)
  const h = new Headers({ 'Content-Length': String(size), 'X-Content-Type-Options': 'nosniff', ...headers })
  if (method === 'HEAD') return new Response(null, { headers: h })
  const [, from = '', to = ''] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? []
  const start = from ? Number(from) : to ? Math.max(0, size - Number(to)) : 0
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1
  const isPart = !!(from || to) && start <= end
  if (isPart) {
    h.set('Content-Range', `bytes ${start}-${end}/${size}`)
    h.set('Content-Length', String(end - start + 1))
  }
  const body = Readable.toWeb(fs.createReadStream(file, isPart ? { start, end } : {})) as unknown as ReadableStream
  return new Response(body, { status: isPart ? 206 : 200, headers: h })
}

const NOT_BUILT = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>igor</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#faf9f7;color:#333}
@media(prefers-color-scheme:dark){body{background:#1c1b1a;color:#ddd}}main{max-width:28rem;padding:1rem}</style></head>
<body><main><h1>igor is running</h1><p>The web app hasn’t been built yet. Run <code>bun run build</code>, then reload.</p></main></body></html>`

/** Serve a static file or the SPA shell for `urlPath`; null when it isn't ours to serve. */
export function serveWeb(urlPath: string, method: string): Response | null {
  if (method !== 'GET' && method !== 'HEAD') return null
  const root = webRoot()
  let rel: string
  try {
    rel = decodeURIComponent(urlPath)
  } catch {
    return new Response('Bad path', { status: 400 })
  }
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel))
  const ext = path.extname(file).toLowerCase()
  // index.html is the only page (below): welcome.html is the Mac app's, for before there is a server
  if (ext !== '.html' && file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    const immutable = rel.startsWith('/assets/')
    return fileResponse(
      file,
      {
        'Content-Type': TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
      },
      method,
    )
  }
  // a missing hashed asset is a real 404, not the app shell
  if (rel.startsWith('/assets/') || /\.(js|css|map|png|svg|ico|woff2?)$/.test(rel)) return new Response('Not found', { status: 404 })
  const index = path.join(root, 'index.html')
  if (!fs.existsSync(index)) return new Response(NOT_BUILT, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } })
  return fileResponse(index, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Security-Policy': pagePolicy(fs.readFileSync(index, 'utf8')) }, method)
}
