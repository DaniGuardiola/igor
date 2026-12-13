// Connectors, and the plugins there are.
// Owner only: these routes are the one way to add or change connectors (a command connector runs code on this Mac). Agent tools never reach them.
import type { Hono } from 'hono'
import { etag } from 'hono/etag'
import { z } from 'zod'
import { ConnectorInputError, ConnectorNotFoundError } from '../../connectors/common'
import { cameBack } from '../../plugins/oauth'
import type { Services } from '../../services'
import { backPage } from '../back-page'
import { PICTURE_HEADERS } from '../static'
import { homeOf, HttpError, json, notFound, stepNumber, withTimeout } from './common'

// Connectors: shapes and generous size caps here; the connectors service checks the details and
// answers with messages the owner can act on (ConnectorInputError → 400).
const envValues = (nullable: boolean) => z.record(z.string().max(200), nullable ? z.string().max(10_000).nullable() : z.string({ message: 'Each value has to be filled in.' }).max(10_000))
const transportSchema = (nullable: boolean) =>
  z.discriminatedUnion(
    'kind',
    [
      z.object({ kind: z.literal('command'), command: z.string().max(1000), args: z.array(z.string().max(4000)).max(100).default([]), env: envValues(nullable).default({}) }),
      z.object({ kind: z.literal('npm'), package: z.string().max(1000), args: z.array(z.string().max(4000)).max(100).default([]), env: envValues(nullable).default({}) }),
      z.object({ kind: z.literal('url'), url: z.string().max(4000), headers: envValues(nullable).default({}) }),
    ],
    { message: 'Choose how the connector runs: an npm package, a command or an address.' },
  )
const newConnectorSchema = z.object({
  name: z.string({ message: 'Give the connector a name.' }).max(200),
  description: z.string().max(1000).optional(),
  transport: transportSchema(false),
})
const testConnectorSchema = z.union([
  z.object({ id: z.string().max(64), transport: transportSchema(true) }),
  z.object({ name: z.string().max(200).optional(), description: z.string().max(1000).optional(), transport: transportSchema(false) }),
])
const patchConnectorSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().max(200).optional(),
  description: z.string().max(1000).optional(),
  transport: transportSchema(true).optional(),
})
const toolPolicySchema = z.object({
  tools: z.array(z.string().min(1).max(200)).min(1).max(500),
  policy: z.enum(['default', 'ask', 'allow', 'off'], { message: 'Choose ask, allow, off or default.' }),
})

/** connector service errors → HTTP answers */
async function connectorCall<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  try {
    return await withTimeout(p, ms, what)
  } catch (e) {
    if (e instanceof ConnectorInputError) throw new HttpError(400, e.message)
    if (e instanceof ConnectorNotFoundError) throw new HttpError(404, e.message)
    throw e
  }
}

export function connectorRoutes(api: Hono, s: Services) {
  api.get('/connectors', async (c) => c.json(await withTimeout(s.connectors.list(), 15_000, 'Listing connectors')))
  // it's asked for again whenever a connector changes, and mostly nothing in it did
  api.get('/plugins', etag(), async (c) => c.json(await withTimeout(s.connectors.plugins(), 15_000, 'Listing plugins')))
  api.post('/connectors/test', async (c) => {
    const input = await json(c.req, testConnectorSchema)
    return c.json(await connectorCall(s.connectors.test(input), 95_000, 'Testing the connector'))
  })
  api.post('/connectors', async (c) => {
    const input = await json(c.req, newConnectorSchema)
    return c.json(await connectorCall(s.connectors.create(input), 45_000, 'Adding the connector'), 201)
  })
  api.get('/connectors/:id', async (c) => {
    const d = await withTimeout(s.connectors.detail(c.req.param('id')), 20_000, 'Loading the connector')
    if (!d) throw notFound('Connector')
    return c.json(d)
  })
  api.get('/connectors/:id/icon', (c) => {
    const svg = s.connectors.icon(c.req.param('id'))
    if (!svg) throw notFound('Logo')
    return c.body(svg, 200, { ...PICTURE_HEADERS, 'Content-Type': 'image/svg+xml', 'X-Content-Type-Options': 'nosniff' })
  })
  api.patch('/connectors/:id', async (c) => {
    const id = c.req.param('id')
    const { enabled, ...edit } = await json(c.req, patchConnectorSchema)
    const current = await s.connectors.get(id)
    if (!current) throw notFound('Connector')
    const editing = edit.name !== undefined || edit.description !== undefined || edit.transport !== undefined
    if (editing && !current.custom) throw new HttpError(400, `${current.name} is built in: its name, description and how it runs can't be changed.`)
    if (editing) await connectorCall(s.connectors.update(id, edit), 30_000, 'Saving the connector')
    if (enabled !== undefined) await connectorCall(s.connectors.setEnabled(id, enabled), 30_000, 'Changing the connector')
    const d = await withTimeout(s.connectors.detail(id), 20_000, 'Loading the connector')
    if (!d) throw notFound('Connector')
    return c.json(d)
  })
  api.put('/connectors/:id/tools', async (c) => {
    const { tools, policy } = await json(c.req, toolPolicySchema)
    return c.json(await connectorCall(s.connectors.setToolPolicy(c.req.param('id'), tools, policy), 20_000, 'Saving the tool choice'))
  })
  api.delete('/connectors/:id', async (c) => {
    await connectorCall(s.connectors.remove(c.req.param('id')), 20_000, 'Removing the connector')
    return c.json({ ok: true })
  })
  api.post('/connectors/:id/check', async (c) => {
    if (!(await s.connectors.get(c.req.param('id')))) throw notFound('Connector')
    return c.json(await withTimeout(s.connectors.check(c.req.param('id')), 30_000, 'Checking the connector'))
  })
  api.post('/connectors/:id/update', async (c) => {
    const id = c.req.param('id')
    const { update } = await json(c.req, z.object({ update: z.array(z.string().max(1000)).max(500) }))
    const current = await s.connectors.get(id)
    if (!current) throw notFound('Connector')
    // a yes is for what was on the screen
    if (current.update && JSON.stringify(current.update) !== JSON.stringify(update)) throw new HttpError(400, 'There’s a newer one now. Look at what it can do.')
    return c.json(await connectorCall(s.connectors.takeUpdate(id), 60_000, 'Updating'))
  })
  // connecting one: it answers at once, each step comes as connectors.changed
  api.post('/connectors/:id/connect', async (c) => c.json(await connectorCall(s.connectors.connect(c.req.param('id'), homeOf(c)), 20_000, 'Connecting')))
  api.post('/connectors/:id/connect/answer', async (c) => {
    // a file's text is one of them
    const { n, values } = await json(c.req, z.object({ n: stepNumber, values: z.record(z.string().max(60), z.string().max(20_000)) }))
    return c.json(await connectorCall(s.connectors.answerConnect(c.req.param('id'), n, values), 20_000, 'Going on'))
  })
  api.post('/connectors/:id/connect/act', async (c) => {
    const { n } = await json(c.req, z.object({ n: stepNumber }))
    return c.json(await connectorCall(s.connectors.actConnect(c.req.param('id'), n), 30_000, 'Doing that'))
  })
  api.delete('/connectors/:id/connect', async (c) => c.json(await connectorCall(s.connectors.cancelConnect(c.req.param('id')), 20_000, 'Cancelling')))
  // back from the page of a service: its random state says who waits for it
  api.get('/connect/back', (c) => backPage(cameBack(new URL(c.req.url).searchParams)))
  api.post('/connectors/:id/open', async (c) => {
    await connectorCall(s.connectors.openApp(c.req.param('id')), 20_000, 'Opening the app')
    return c.json({ ok: true })
  })
  api.post('/connectors/:id/disconnect', async (c) => c.json(await connectorCall(s.connectors.disconnect(c.req.param('id')), 60_000, 'Disconnecting')))
}
