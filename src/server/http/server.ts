// HTTP server: Hono app (auth, API, SSE, /mcp, avatars, the web app) on 127.0.0.1, plus the live view
// on its own host (settings().computer.viewHost): the same tunnel and Access app, but only the
// computer's web client is served there and the computer's web client is not served on igor's host.
import fs from 'node:fs'
import type { Server } from 'node:http'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { getRequestListener, type HttpBindings } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { createServer } from 'node:http'
import type { Services } from '../services'
import { avatarFile } from '../agents/agents'
import { MatrixAccountError } from '../channels/matrix/errors'
import { createSetup } from '../setup'
import { logger } from '../log'
import { IS_DEV } from '../config'
import {
  type AccessVerifier,
  authenticate,
  createAccessVerifier,
  hasAccessToken,
  isLocalKey,
  isLocalRequest,
  isLoopback,
  isViewHost,
  LOCAL_KEY_COOKIE,
  localKey,
  presentedKey,
  sameOrigin,
} from './auth'
import { HttpError, apiRoutes } from './routes'
import { MemoryPathError } from './memory'
import { fileResponse, serveWeb } from './static'
import { TERMINAL_PATH } from '@shared/api'

const log = logger('http')

export interface AppOptions {
  verifier?: AccessVerifier
  /**
   * Also serve the live view at /computer/ on igor's own host, for local requests with the local key
   * (development only: there the computer's pages run as igor's origin). Default: IGOR_DEV=1.
   */
  localComputerView?: boolean
}

type HeaderGetter = (name: string) => string | undefined

/** /computer/… on igor's host is the live view; exact /computer is the web app's Computer page. */
const isViewSubpath = (p: string) => p.startsWith('/computer/')

/** May this request use the live view on igor's own host? (dev only: local + the local key) */
const localViewAllowed = (get: HeaderGetter, enabled: boolean) => enabled && isLocalRequest(get) && isLocalKey(presentedKey(get))

export function createApp(s: Services, opts: AppOptions = {}) {
  const verifier = opts.verifier ?? createAccessVerifier()
  const localComputerView = opts.localComputerView ?? IS_DEV
  const app = new Hono<{ Bindings: HttpBindings }>()

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    let status = 500
    if (err instanceof HttpError) status = err.status
    else if (err instanceof MatrixAccountError) status = err.status
    else if (err instanceof MemoryPathError) status = 400
    else if (/not found\.?$/i.test(err.message)) status = 404
    else if (c.req.method !== 'GET') status = 400 // service validation ("The agent needs a name.")
    if (status === 500) log.error(`${c.req.method} ${c.req.path} failed`, err)
    return c.json({ error: err.message || 'Something went wrong.' }, status as 400)
  })

  // The live view's host: Access sign-in, then only the computer's web client (paths kept: the image
  // runs Selkies with SUBFOLDER=/computer/). Nothing of igor (no /api, no web app) is served there.
  const view = new Hono<{ Bindings: HttpBindings }>()
  view.use('*', async (c, next) => {
    const get = (n: string) => c.req.header(n)
    if (!(await hasAccessToken(get, verifier))) return c.text('Unauthorized', 401)
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(get)) return c.text('Cross-site request refused.', 403)
    await next()
  })
  view.get('/', (c) => c.redirect('/computer/'))
  view.all('/computer', (c) => c.redirect('/computer/'))
  view.route('/', s.computer.proxyRoutes())
  view.all('*', (c) => c.text('Not found', 404))
  app.use('*', async (c, next) => {
    if (isViewHost(c.req.header('host'))) return view.fetch(c.req.raw, c.env)
    await next()
  })

  // the brains' tool endpoint: only from this machine, never through the tunnel (the per-run token
  // is what really guards it: the computer container also reaches 127.0.0.1 with any Host header)
  app.use('/mcp/*', async (c, next) => {
    const addr = getConnInfo(c).remote.address
    if (!isLoopback(addr) || !isLocalRequest((n) => c.req.header(n))) return c.json({ error: 'Forbidden' }, 403)
    await next()
  })
  app.route('/', s.tools.mcpRoutes())

  // On this Mac: http://localhost:7420/?key=<~/.igor/secrets/local-key> stores the key in a cookie.
  app.use('/', async (c, next) => {
    const key = c.req.query('key')
    const get = (n: string) => c.req.header(n)
    if (c.req.method !== 'GET' || key === undefined || !isLocalRequest(get)) return next()
    if (!isLocalKey(key)) return c.text('Unauthorized', 401)
    return new Response(null, {
      status: 302,
      headers: {
        location: '/',
        'set-cookie': `${LOCAL_KEY_COOKIE}=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  })

  // everything else: the local key, or signed in through Cloudflare Access
  app.use('*', async (c, next) => {
    const get = (n: string) => c.req.header(n)
    if (!(await authenticate(get, verifier))) {
      return c.req.path.startsWith('/api/') ? c.json({ error: 'Sign in through Cloudflare Access.' }, 401) : c.text('Unauthorized', 401)
    }
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(get)) return c.json({ error: 'Cross-site request refused.' }, 403)
    await next()
  })

  app.route('/api', apiRoutes(s, createSetup(s)))

  // the live view is not served on igor's host (only in development, locally with the key)
  app.use('/computer/*', async (c, next) => {
    if (isViewSubpath(c.req.path) && !localViewAllowed((n) => c.req.header(n), localComputerView)) return c.text('Not found', 404)
    await next()
  })
  app.route('/', s.computer.proxyRoutes())

  // /avatars/<folder>/<file> (and the older /avatars/<slug>.<ext>). SVGs are sanitized when saved; the
  // CSP keeps one opened on its own from loading or running anything anyway.
  app.get('/avatars/*', (c) => {
    const a = avatarFile(c.req.path.slice('/avatars/'.length))
    if (!a || !fs.existsSync(a.path)) return c.text('Not found', 404)
    return fileResponse(
      a.path,
      {
        'Content-Type': a.mime,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      },
      c.req.method,
    )
  })

  app.all('*', (c) => serveWeb(c.req.path, c.req.method) ?? c.text('Not found', 404))
  return app
}

/** Start listening on 127.0.0.1:<port>. WebSocket upgrades for /computer go to the computer service. */
export async function startHttp(s: Services, port: number, opts: AppOptions = {}): Promise<Server> {
  const verifier = opts.verifier ?? createAccessVerifier()
  const localComputerView = opts.localComputerView ?? IS_DEV
  localKey() // create ~/.igor/secrets/local-key (0600) on first start
  const app = createApp(s, { verifier, localComputerView })
  const server = createServer(getRequestListener(app.fetch))
  server.headersTimeout = 30_000
  server.requestTimeout = 0 // SSE streams are long-lived
  server.keepAliveTimeout = 65_000

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const url = req.url ?? '/'
    const get = (n: string) => {
      const v = req.headers[n]
      return Array.isArray(v) ? v[0] : v
    }
    // the Computer page's terminal: igor's own host, the owner's auth (local key or Access) and a
    // same-origin Origin (a page elsewhere can't open it with the owner's cookies)
    if (url.split('?')[0] === TERMINAL_PATH) {
      if (isViewHost(get('host'))) return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      authenticate(get, verifier)
        .then((how) => {
          if (!how) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          if (!sameOrigin(get)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          s.computer.panels.terminalUpgrade(req, socket, head)
        })
        .catch((e) => {
          log.warn('terminal upgrade failed', e)
          socket.destroy()
        })
      return
    }
    if (!url.startsWith('/computer')) return socket.destroy()
    // same rule as HTTP: the view host with Access; igor's host only in development, locally with the key
    const viewHost = isViewHost(get('host'))
    if (!viewHost && !localViewAllowed(get, localComputerView)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    ;(viewHost ? hasAccessToken(get, verifier) : Promise.resolve(true))
      .then((ok) => {
        if (!ok) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          return
        }
        if (!s.computer.handleUpgrade(req, socket, head)) socket.destroy()
      })
      .catch((e) => {
        log.warn('websocket upgrade failed', e)
        socket.destroy()
      })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (e: Error) => reject(e)
    server.once('error', onError)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError)
      resolve()
    })
  })
  server.on('error', (e) => log.error('http server error', e))
  return server
}
