// The live view of the computer, always on an origin of its own: what the container serves is under
// the agents' control, so its pages must never run as igor's origin (the one with the API).
//   on this Mac          http://localhost:7430/computer/  a second server on 127.0.0.1 (settings computer.viewPort),
//                        with the local key (the browser sends igor's cookie to every port of the host)
//   through the tunnel   <computer.viewOrigin>/computer/   igor's own server by Host (server.ts), behind Access
import { createServer, type Server } from 'node:http'
import { getRequestListener, type HttpBindings } from '@hono/node-server'
import { Hono } from 'hono'
import { z } from 'zod'
import type { ComputerStatus } from '../../shared/types'
import { settings } from '../config'
import { VIEW_PREFIX } from '../computer/proxy'
import { logger } from '../log'
import type { Services } from '../services'
import { noteScreenReads } from '../web-access'
import { hasLocalKey, hostName, isLocalRequest, sameOrigin } from './auth'
import { json } from './routes/common'

const log = logger('http')

type HeaderGetter = (name: string) => string | undefined

/** the local live view's port, once it listens */
let localPort: number | null = null

/** Where the browser that sent this request finds the live view; null when there's nowhere to show it. */
export function viewUrlFor(get: HeaderGetter, port = localPort): string | null {
  if (port && isLocalRequest(get)) return `http://${hostName(get('host'))}:${port}${VIEW_PREFIX}`
  const origin = settings().computer.viewOrigin.replace(/\/+$/, '')
  return origin ? `${origin}${VIEW_PREFIX}` : null
}

/** The live view for the browser that sent this request, or why there's none. */
export function viewFor(get: HeaderGetter): Pick<ComputerStatus, 'viewUrl' | 'noView'> {
  const viewUrl = viewUrlFor(get)
  return { viewUrl, noView: viewUrl ? null : isLocalRequest(get) ? 'port' : 'address' }
}

/** Only the computer's web client, for requests `authorized` lets in. Nothing of igor (no /api, no web app). */
export function viewApp(s: Services, authorized: (get: HeaderGetter) => boolean | Promise<boolean>) {
  const view = new Hono<{ Bindings: HttpBindings }>()
  view.use('*', async (c, next) => {
    const get = (n: string) => c.req.header(n)
    if (!(await authorized(get))) return c.text('Unauthorized', 401)
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(get)) return c.text('Cross-site request refused.', 403)
    await next()
  })
  // the page from outside says whether a script in it can read the sign-in (computer/view-extras.ts)
  view.post('/sign-in', async (c) => {
    noteScreenReads((await json(c.req, z.object({ readable: z.boolean() }))).readable)
    return c.body(null, 204)
  })
  // paths are kept: the image runs Selkies with SUBFOLDER=/computer/
  view.get('/', (c) => c.redirect(VIEW_PREFIX))
  view.all('/computer', (c) => c.redirect(VIEW_PREFIX))
  view.route('/', s.computer.proxyRoutes())
  view.all('*', (c) => c.text('Not found', 404))
  return view
}

/**
 * Serve the live view on this Mac, on 127.0.0.1:<port>. igor works without it, so a port that's taken
 * only means no Screen tab here (the app says so): resolves to null then.
 */
export async function startLocalView(s: Services, port: number): Promise<Server | null> {
  const allowed = (get: HeaderGetter) => isLocalRequest(get) && hasLocalKey(get)
  const server = createServer(getRequestListener(viewApp(s, allowed).fetch))
  server.requestTimeout = 0
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const get = (n: string) => {
      const v = req.headers[n]
      return Array.isArray(v) ? v[0] : v
    }
    if (!allowed(get)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    if (!s.computer.handleUpgrade(req, socket, head)) socket.destroy()
  })
  const error = await new Promise<Error | null>((resolve) => {
    server.once('error', resolve)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', resolve)
      resolve(null)
    })
  })
  if (error) {
    const why = (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `port ${port} is in use by something else (set computer.viewPort in settings.json to another one)` : error.message
    log.warn(`the computer's screen can't be shown in the app on this Mac: ${why}`)
    return null
  }
  server.on('error', (e) => log.error('live view server error', e))
  localPort = (server.address() as { port: number }).port
  server.on('close', () => (localPort = null))
  return server
}
