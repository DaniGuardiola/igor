// HTTP server: Hono app (auth, API, SSE, avatars, the web app) on 127.0.0.1, plus the live view
// on its own host (settings().computer.viewOrigin): the same tunnel, behind Access, too, but only the
// computer's web client is served there, and it is never served on igor's host. On this Mac the live
// view has its own port (view.ts).
import fs from 'node:fs'
import { BACK_PATH as MATRIX_BACK_PATH } from '../channels/matrix/setup'
import { BACK_PATH } from '../plugins/oauth'
import type { Server } from 'node:http'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { getRequestListener, type HttpBindings } from '@hono/node-server'
import { createServer } from 'node:http'
import { DISK_FULL, diskFull } from '../db'
import type { Services } from '../services'
import { avatarFile } from '../agents/agents'
import { MatrixAccountError } from '../channels/matrix/errors'
import { logger } from '../log'
import { TimeoutError } from '../timeout'
import { noteVisit } from '../web-access'
import { type AccessVerifier, authenticate, createAccessVerifier, hasAccessToken, fromElsewhere, isLocalRequest, isViewHost, LOCAL_KEY_COOKIE, localKey, sameOrigin } from './auth'
import { apiRoutes } from './routes'
import { HttpError } from './routes/common'
import { seePhone } from './routes/phones'
import { MemoryPathError } from '../memory'
import { fileResponse, PICTURE_HEADERS, serveWeb } from './static'
import { takeCode } from './sign-in-link'
import { noKeyError, unauthorizedPage } from './unauthorized'
import { viewApp } from './view'
import { PHONE_HEADER, TERMINAL_PATH } from '@shared/api'
import { VOICE_PATH } from '@shared/voice'

const log = logger('http')

export interface AppOptions {
  verifier?: AccessVerifier
}

export function createApp(s: Services, opts: AppOptions = {}) {
  const verifier = opts.verifier ?? createAccessVerifier()
  const app = new Hono<{ Bindings: HttpBindings }>()

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    if (diskFull(err)) {
      log.error(`${c.req.method} ${c.req.path} failed`, err)
      return c.json({ error: DISK_FULL }, 507)
    }
    let status = 500
    if (err instanceof HttpError) status = err.status
    else if (err instanceof TimeoutError) status = 503
    else if (err instanceof MatrixAccountError) status = err.status
    else if (err instanceof MemoryPathError) status = 400
    else if (/not found\.?$/i.test(err.message)) status = 404
    else if (c.req.method !== 'GET') status = 400 // service validation ("The agent needs a name.")
    if (status === 500) log.error(`${c.req.method} ${c.req.path} failed`, err)
    return c.json({ error: err.message || 'Something went wrong.' }, status as 400)
  })

  // the live view's host: an Access sign-in, then only the computer's web client
  const view = viewApp(s, (get) => hasAccessToken(get, verifier, 'view'))
  app.use('*', async (c, next) => {
    if (isViewHost(c.req.header('host'))) return view.fetch(c.req.raw, c.env)
    await next()
  })

  // a browser on this machine, sent here with a link that works once (sign-in-link.ts): the key goes into a cookie
  app.use('/', async (c, next) => {
    const code = c.req.query('code')
    if (c.req.method !== 'GET' || code === undefined || !isLocalRequest((n) => c.req.header(n))) return next()
    // used before (the back button, a restored tab): a browser that has its cookie goes on as usual
    if (!takeCode(code)) return (await authenticate((n) => c.req.header(n), verifier)) ? c.redirect('/') : unauthorizedPage(true)
    return new Response(null, {
      status: 302,
      headers: {
        location: '/',
        'set-cookie': `${LOCAL_KEY_COOKIE}=${encodeURIComponent(localKey())}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  })

  // everything else: the local key, or signed in through Cloudflare Access
  app.use('*', async (c, next) => {
    const get = (n: string) => c.req.header(n)
    const how = await authenticate(get, verifier)
    if (how === 'access') noteVisit()
    // back from a service's sign-in page: the browser doesn't bring the cookie along, and what's random in the address works once
    const back = c.req.method === 'GET' && (c.req.path === BACK_PATH || c.req.path.startsWith(`${MATRIX_BACK_PATH}/`))
    if (!how && !back) {
      if (c.req.path.startsWith('/api/')) return c.json({ error: isLocalRequest(get) ? noKeyError() : 'Sign in through Cloudflare Access.', code: 'sign-in' }, 401)
      if (c.req.method !== 'GET' || !get('accept')?.includes('text/html')) return c.text('Unauthorized', 401)
      // the cookie is for localhost; 127.0.0.1 is another host to the browser
      const url = new URL(c.req.url)
      if (isLocalRequest(get) && url.hostname === '127.0.0.1') return c.redirect(`http://localhost${url.port ? `:${url.port}` : ''}${url.pathname}${url.search}`)
      return unauthorizedPage(isLocalRequest(get))
    }
    const phone = get(PHONE_HEADER)
    if (how && phone && !seePhone(phone)) return c.json({ error: 'This phone was removed from igor.', code: 'removed' }, 401)
    if (c.req.path.startsWith('/api/') && fromElsewhere(get)) return c.json({ error: 'Cross-site request refused.' }, 403)
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(get)) return c.json({ error: 'Cross-site request refused.' }, 403)
    await next()
  })

  app.route('/api', apiRoutes(s))

  // the live view is never served on igor's host; exact /computer is the web app's Computer page
  app.use('/computer/*', async (c, next) => {
    if (c.req.path.startsWith('/computer/')) return c.text('Not found', 404)
    await next()
  })

  // /avatars/<folder>/<file> (and the older /avatars/<slug>.<ext>). The CSP keeps an
  // SVG opened on its own from loading or running anything.
  app.get('/avatars/*', (c) => {
    const a = avatarFile(c.req.path.slice('/avatars/'.length))
    if (!a || !fs.existsSync(a.path)) return c.text('Not found', 404)
    return fileResponse(a.path, { ...PICTURE_HEADERS, 'Content-Type': a.mime }, c.req.method)
  })

  app.all('*', (c) => serveWeb(c.req.path, c.req.method) ?? c.text('Not found', 404))
  return app
}

/** Start listening on 127.0.0.1:<port>. Live view WebSockets (on its host) go to the computer service. */
export async function startHttp(s: Services, port: number, opts: AppOptions = {}): Promise<Server> {
  const verifier = opts.verifier ?? createAccessVerifier()
  localKey() // create ~/.igor/secrets/local-key (0600) on first start
  const app = createApp(s, { verifier })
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
    // the Computer page's terminal, and calls: igor's own host, the owner's auth (local key or Access) and a
    // same-origin Origin (a page elsewhere can't open it with the owner's cookies)
    const path = url.split('?')[0]
    if (path === TERMINAL_PATH || path === VOICE_PATH) {
      if (isViewHost(get('host'))) return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      authenticate(get, verifier)
        .then((how) => {
          if (!how) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          if (!sameOrigin(get)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          const phone = get(PHONE_HEADER)
          if (phone && !seePhone(phone)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          if (how === 'access') noteVisit()
          if (path === VOICE_PATH) s.voice.upgrade(req, socket, head, phone ?? null)
          else s.computer.panels.terminalUpgrade(req, socket, head)
        })
        .catch((e) => {
          log.warn(`the socket for ${path} failed`, e)
          socket.destroy()
        })
      return
    }
    if (!url.startsWith('/computer')) return socket.destroy()
    // same rule as HTTP: only on the view host, with Access
    if (!isViewHost(get('host'))) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    hasAccessToken(get, verifier, 'view')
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
