// Live view proxy: igor serves the computer's Selkies web client at /computer/ on an origin of its own
// (http://localhost:7430 on this Mac, https://igor-computer.example.org through the tunnel; see
// http/view.ts), never on igor's: the agents control what the container serves, so its pages must not
// run as the API's origin. The web app embeds it in an iframe; responses may only be framed by igor (CSP
// frame-ancestors). HTTP goes through node:http with streaming; WebSocket upgrades are piped raw over
// TCP (protocol-agnostic, nothing buffered). Selkies runs with SUBFOLDER=/computer/, so paths are
// forwarded unchanged. Access credentials and igor's local key never reach the container. The container answers
// only this proxy: it has the password (docker.ts), and an origin of its own for pages it let in.
import http from 'node:http'
import net from 'node:net'
import { Readable } from 'node:stream'
import type { Duplex } from 'node:stream'
import { Hono } from 'hono'
import { IS_DEV, settings } from '../config'
import { LOCAL_KEY_COOKIE, LOCAL_KEY_HEADER } from '../http/auth'
import { logger } from '../log'
import { withViewExtras } from './view-extras'

const log = logger('computer-proxy')

export const VIEW_PREFIX = '/computer/'

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade', 'host', 'proxy-connection'])

/** Headers never forwarded to the computer: Access credentials and igor's local key must not reach a machine the agents control. */
const PRIVATE = new Set(['cf-access-jwt-assertion', 'cf-access-client-id', 'cf-access-client-secret', 'authorization', LOCAL_KEY_HEADER])

/** Cookies that are igor's, not the computer's: Cloudflare Access (CF_Authorization, CF_AppSession, …) and the local key. */
const privateCookie = (name: string) => /^CF_/i.test(name) || name === LOCAL_KEY_COOKIE

/** Drop igor's own cookies (Cloudflare Access, the local key) from a Cookie header. */
export function stripAccessCookies(cookie: string | undefined): string | null {
  if (!cookie) return null
  const kept = cookie
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c && !privateCookie(c.split('=')[0].trim()))
  return kept.length ? kept.join('; ') : null
}

/**
 * An upstream Set-Cookie made safe: host-only (no Domain attribute, so the computer can't toss cookies
 * onto igor.example.org from igor-computer.example.org) and never one of igor's own cookie names. null = drop it.
 */
export function safeSetCookie(value: string): string | null {
  const [pair, ...attrs] = value.split(';')
  const name = pair.split('=')[0].trim()
  if (!name || privateCookie(name)) return null
  return [pair, ...attrs.filter((a) => !/^\s*domain\s*=/i.test(a))].join(';')
}

/** Who may frame the live view: igor's public origin, and igor opened on this Mac. */
export function frameAncestors(): string {
  const { publicUrl, port } = settings()
  const list: string[] = []
  try {
    list.push(new URL(publicUrl).origin)
  } catch {}
  list.push(`http://localhost:${port}`, `http://127.0.0.1:${port}`)
  if (IS_DEV) list.push('http://localhost:5173') // vite
  return `frame-ancestors ${list.join(' ')}`
}

/** Response headers set on everything the live view serves (replacing whatever the container sent). */
function viewHeaders(headers: Headers): Headers {
  headers.delete('x-frame-options')
  headers.delete('content-security-policy')
  headers.delete('content-security-policy-report-only')
  headers.delete('clear-site-data') // it would take igor's cookies along: they know no ports, and this header no subdomains
  headers.set('content-security-policy', frameAncestors())
  headers.set('x-content-type-options', 'nosniff')
  return headers
}

/**
 * Cross-site WebSocket hijacking guard. Browsers always send Origin on WebSockets; it must be the
 * page's own origin (the request's Host: igor-computer.example.org, or localhost in dev) or the live view's
 * origin. No Origin = not a browser (allowed; auth is igor's).
 */
export function originAllowed(origin: string | undefined, host: string | undefined, viewOrigin: string): boolean {
  if (!origin) return true
  let o: URL
  try {
    o = new URL(origin)
  } catch {
    return false
  }
  if (host && o.host === host.toLowerCase()) return true
  try {
    return o.origin === new URL(viewOrigin).origin
  } catch {
    return false
  }
}

export function isViewPath(url: string | undefined): boolean {
  if (!url) return false
  return url === '/computer' || url.startsWith(VIEW_PREFIX) || url.startsWith('/computer?')
}

const startingPage = (detail: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5"><title>The computer</title>
<style>
:root{color-scheme:light dark;--bg:#faf9f7;--fg:#2b2a28;--muted:#8a867f}
@media (prefers-color-scheme:dark){:root{--bg:#1c1b1a;--fg:#ecebe8;--muted:#9a968f}}
html,body{height:100%;margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,sans-serif}
main{height:100%;display:grid;place-items:center;text-align:center;padding:0 16px}
.dot{width:10px;height:10px;border-radius:50%;background:var(--muted);display:inline-block;animation:p 1.6s ease-in-out infinite}
@keyframes p{50%{opacity:.25}} p{color:var(--muted);margin:.4em 0 0}
</style></head><body><main><div><span class="dot"></span><h1 style="font-size:17px;font-weight:600;margin:.8em 0 0">The computer is starting</h1>
<p>${detail}</p><p>This page reloads by itself.</p></div></main></body></html>`

/** answer a refused upgrade and make sure the socket goes away even if the client never closes */
function refuse(socket: Duplex, status: string) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  setTimeout(() => socket.destroy(), 1_000).unref()
}

/** The container's own server for the screen, as the proxy reaches it. */
export interface Stream {
  port: number
  authorization: string
  origin: string
}

/** Is the one that answers there the computer, and nobody else's? `none`: nothing answers. */
export async function whoAnswers(s: Stream): Promise<'ours' | 'other' | 'none'> {
  const status = (headers: http.OutgoingHttpHeaders) =>
    new Promise<number | null>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: s.port, path: VIEW_PREFIX, headers, agent: false, timeout: 5_000 }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('timeout', () => req.destroy(new Error('timeout')))
      req.on('error', () => resolve(null))
    })
  const stranger = await status({})
  if (stranger === null) return 'none'
  // another igor's computer (another account's) says 401 as well, to this password, too
  if (stranger !== 401) return stranger >= 502 ? 'none' : 'other'
  const us = await status({ authorization: s.authorization })
  return us === 200 ? 'ours' : us === null || us >= 502 ? 'none' : 'other'
}

/** `stream` is asked for each request; null = there is nothing to show (yet). */
export function createProxy(opts: { stream: () => Stream | null; statusLine?: () => string }) {
  const upstreamHost = '127.0.0.1'
  const agent = new http.Agent({ keepAlive: true, maxSockets: 128, keepAliveMsecs: 10_000 })
  /** upgraded (WebSocket) connections, both ends, destroyed on stop() */
  const sockets = new Set<Duplex>()

  function forwardHeaders(src: Headers, remote: string | undefined, stream: Stream): http.OutgoingHttpHeaders {
    const out: http.OutgoingHttpHeaders = {}
    src.forEach((v, k) => {
      if (HOP_BY_HOP.has(k) || PRIVATE.has(k) || k.startsWith('x-forwarded-')) return
      if (k === 'cookie') {
        const c = stripAccessCookies(v)
        if (c) out.cookie = c
        return
      }
      out[k] = v
    })
    const host = src.get('host')
    if (host) out.host = host // keep the public Host: Selkies builds absolute URLs and checks origins with it
    out['x-forwarded-host'] = src.get('x-forwarded-host') ?? host ?? ''
    out['x-forwarded-proto'] = src.get('x-forwarded-proto') ?? 'http'
    if (remote) out['x-forwarded-for'] = remote
    if (out.origin) out.origin = stream.origin
    out.authorization = stream.authorization
    return out
  }

  function unavailable(req: Request): Response {
    const wantsHtml = (req.headers.get('accept') ?? '').includes('text/html')
    const detail = opts.statusLine?.() ?? 'Give it a moment.'
    return wantsHtml
      ? new Response(startingPage(detail), {
          status: 503,
          headers: viewHeaders(new Headers({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '5' })),
        })
      : new Response('computer unavailable', { status: 503, headers: viewHeaders(new Headers({ 'cache-control': 'no-store' })) })
  }

  async function forward(req: Request, remote: string | undefined): Promise<Response> {
    const stream = opts.stream()
    if (!stream) return unavailable(req)
    const url = new URL(req.url)
    const method = req.method.toUpperCase()
    const headers = forwardHeaders(req.headers, remote, stream)
    // the client's page itself gets igor's touch buttons: ask for it whole and as plain text
    const page = method === 'GET' && url.pathname === VIEW_PREFIX
    if (page) for (const h of ['accept-encoding', 'if-none-match', 'if-modified-since', 'range']) delete headers[h]
    return new Promise<Response>((resolve) => {
      let done = false
      const settle = (r: Response) => {
        if (!done) {
          done = true
          resolve(r)
        }
      }
      const preq = http.request({
        host: upstreamHost,
        port: stream.port,
        method,
        path: url.pathname + url.search,
        headers,
        agent,
        timeout: 30_000, // idle socket timeout (not total): long downloads keep flowing
      })
      const onAbort = () => preq.destroy()
      req.signal?.addEventListener('abort', onAbort, { once: true })
      preq.on('timeout', () => preq.destroy(new Error('upstream timeout')))
      preq.on('error', (e) => {
        req.signal?.removeEventListener('abort', onAbort)
        if (!done) log.debug(`live view upstream error: ${e.message}`)
        settle(unavailable(req))
      })
      preq.on('response', (pres) => {
        // not a question for the person: it only means this isn't the container igor knows
        if (pres.statusCode === 401) {
          pres.resume()
          return settle(unavailable(req))
        }
        const headers = new Headers()
        for (let i = 0; i < pres.rawHeaders.length; i += 2) {
          const k = pres.rawHeaders[i].toLowerCase()
          if (HOP_BY_HOP.has(k) || (k === 'content-length' && pres.headers['transfer-encoding'])) continue
          if (k === 'set-cookie') {
            const v = safeSetCookie(pres.rawHeaders[i + 1])
            if (v) headers.append('set-cookie', v)
            continue
          }
          headers.append(pres.rawHeaders[i], pres.rawHeaders[i + 1])
        }
        viewHeaders(headers)
        const status = pres.statusCode ?? 502
        const noBody = method === 'HEAD' || status === 204 || status === 304
        pres.on('close', () => req.signal?.removeEventListener('abort', onAbort))
        if (page && status === 200 && (headers.get('content-type') ?? '').includes('text/html') && !headers.has('content-encoding')) {
          const chunks: Buffer[] = []
          pres.on('data', (c: Buffer) => chunks.push(c))
          pres.on('error', () => settle(unavailable(req)))
          pres.on('end', () => {
            for (const h of ['content-length', 'etag', 'last-modified', 'accept-ranges']) headers.delete(h)
            headers.set('cache-control', 'no-store')
            settle(new Response(withViewExtras(Buffer.concat(chunks).toString('utf8')), { status, headers }))
          })
          return
        }
        if (noBody) pres.resume()
        settle(new Response(noBody ? null : (Readable.toWeb(pres) as ReadableStream), { status, headers }))
      })
      if (req.body && method !== 'GET' && method !== 'HEAD') {
        const body = Readable.fromWeb(req.body as any)
        body.on('error', (e) => preq.destroy(e))
        body.pipe(preq)
      } else preq.end()
    })
  }

  return {
    /** Hono sub-app handling /computer and /computer/* (mount at the root: app.route('/', routes())) */
    routes(): Hono {
      const app = new Hono()
      // exact /computer is the web app's own page; only /computer/… is the live view
      app.all('/computer/*', async (c, next) => {
        if (new URL(c.req.url).pathname === '/computer') return next()
        const remote = (c.env as any)?.incoming?.socket?.remoteAddress as string | undefined
        return forward(c.req.raw, remote)
      })
      return app
    },

    /** Pipe a WebSocket upgrade under /computer/ to the container. Returns false for other paths. */
    handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
      if (!isViewPath(req.url)) return false
      const host = req.headers.host
      if (!originAllowed(req.headers.origin, host, settings().computer.viewOrigin)) {
        log.warn(`refused live view websocket from origin ${req.headers.origin}`)
        refuse(socket, '403 Forbidden')
        return true
      }

      const stream = opts.stream()
      if (!stream) {
        refuse(socket, '503 Service Unavailable')
        return true
      }
      const upstream = net.connect({ host: upstreamHost, port: stream.port })
      sockets.add(socket)
      sockets.add(upstream)
      let connected = false
      const cleanup = () => {
        sockets.delete(socket)
        sockets.delete(upstream)
        socket.destroy()
        upstream.destroy()
      }
      upstream.setTimeout(10_000, () => {
        if (!connected) {
          refuse(socket, '504 Gateway Timeout')
          upstream.destroy()
        }
      })
      upstream.on('connect', () => {
        connected = true
        upstream.setTimeout(0)
        upstream.setNoDelay(true)
        upstream.setKeepAlive(true, 30_000)
        if (socket instanceof net.Socket) {
          socket.setNoDelay(true)
          socket.setKeepAlive(true, 30_000)
        }
        let headText = `${req.method ?? 'GET'} ${req.url} HTTP/1.1\r\n`
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i].toLowerCase()
          if (PRIVATE.has(k) || k.startsWith('x-forwarded-')) continue
          let v = k === 'origin' ? stream.origin : req.rawHeaders[i + 1]
          if (k === 'cookie') {
            const c = stripAccessCookies(v)
            if (!c) continue
            v = c
          }
          headText += `${req.rawHeaders[i]}: ${v.replace(/[\r\n]/g, '')}\r\n`
        }
        headText += `Authorization: ${stream.authorization}\r\n`
        const xf = (name: string) => req.headers[name] as string | undefined
        headText += `X-Forwarded-Host: ${xf('x-forwarded-host') ?? host ?? ''}\r\n`
        headText += `X-Forwarded-Proto: ${xf('x-forwarded-proto') ?? 'http'}\r\n`
        if (req.socket.remoteAddress) headText += `X-Forwarded-For: ${req.socket.remoteAddress}\r\n`
        upstream.write(headText + '\r\n')
        if (head?.length) upstream.write(head)
        socket.pipe(upstream)
        upstream.pipe(socket)
      })
      upstream.on('error', (e) => {
        if (!connected) {
          log.debug(`live view websocket upstream unavailable: ${e.message}`)
          refuse(socket, '503 Service Unavailable')
        } else cleanup()
      })
      upstream.on('close', () => (connected ? cleanup() : sockets.delete(upstream)))
      socket.on('error', cleanup)
      socket.on('close', cleanup)
      return true
    },

    /** number of open upgraded connections (both ends counted) */
    openSockets: () => sockets.size,

    stop() {
      for (const s of sockets) s.destroy()
      sockets.clear()
      agent.destroy()
    },
  }
}
