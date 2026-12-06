// Dev/test server for the live-view proxy alone: http://127.0.0.1:7499/computer/
// Run: bun src/server/computer/dev-proxy.ts   (needs the computer container running)
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Server } from 'node:http'
import { settings } from '../config'
import { STREAM_ORIGIN, streamAuthorization } from './docker'
import { createProxy } from './proxy'

const port = Number(process.env.PORT ?? 7499)
const proxy = createProxy({ stream: () => ({ port: settings().computer.streamPort, authorization: streamAuthorization(), origin: STREAM_ORIGIN }) })
const app = new Hono()
app.get('/', (c) => c.redirect('/computer/'))
app.route('/', proxy.routes())

const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }) as unknown as Server
server.on('upgrade', (req, socket, head) => {
  if (!proxy.handleUpgrade(req, socket, head)) socket.destroy()
})
console.log(`live view proxy on http://127.0.0.1:${port}/computer/ → 127.0.0.1:${settings().computer.streamPort}`)

const stop = () => {
  proxy.stop()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2_000).unref()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
