// The REST + SSE API (see src/shared/api.ts for the route table). Thin: every route delegates.
import fs from 'node:fs'
import path from 'node:path'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import type { AgentDetail, BrainLogin, MessagesPage } from '@shared/api'
import type { ThreadEvent } from '@shared/types'
import type { SignInProgress } from '../brains/types'
import type { Services, SetupService } from '../services'
import { bus } from '../bus'
import { paths, settings } from '../config'
import { MAX_UPLOAD_BYTES, getFile, saveFile, toUploaded } from '../files'
import { logger } from '../log'
import { frame, sseResponse } from './sse'
import { runStartSeq } from '../threads/threads'
import { fileResponse, PICTURE_HEADERS } from './static'
import { schedulerStore } from '../scheduler/scheduler'
import { deleteMemory, listMemory, readMemory, writeMemory } from './memory'
import { OWNER_ABOUT_MAX, OWNER_NAME_MAX, OwnerProfileError, isValidTimezone, ownerProfile, saveOwnerProfile } from '../owner'
import { BackupError } from '../backups/archive'
import { ConnectorInputError, ConnectorNotFoundError } from '../connectors/common'
import { MatrixAccountError } from '../channels/matrix/errors'
import { cameBack } from '../plugins/oauth'
import { canonicalMemoryPath } from '../agents/folder'
import { isLocalRequest } from './auth'
import { backPage } from './back-page'
import { computerPanelRoutes, withView } from './computer-api'
import { serviceRoutes } from './service-api'

const log = logger('http')

export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 413 | 500 | 502 | 503,
    message: string,
  ) {
    super(message)
  }
}

const notFound = (what: string) => new HttpError(404, `${what} not found.`)

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new HttpError(503, `${what} took too long.`)), ms)))])
  } finally {
    clearTimeout(t)
  }
}

// ── request schemas ────────────────────────────────────────────────────────
const brain = z.enum(['claude', 'chatgpt'])
const effort = z.enum(['low', 'medium', 'high', 'xhigh'])
const approvals = z.enum(['smart', 'always', 'never'])
const createAgentSchema = z.object({
  name: z.string().trim().min(1, 'The agent needs a name.').max(60),
  description: z.string().max(300).default(''),
  instructions: z.string().max(100_000).default(''),
  brain: brain.default('claude'),
  model: z.string().max(100).optional(),
  effort: effort.optional(),
  approvals: approvals.optional(),
  connectors: z.array(z.string().max(64)).max(100).optional(),
  matrixBotId: z.string().max(200).optional(),
  avatar: z
    .string()
    .max(8 * 1024 * 1024)
    .nullable()
    .optional(),
  hello: z.boolean().optional(),
})
const updateAgentSchema = createAgentSchema
  .omit({ hello: true })
  .partial()
  .extend({
    name: z.string().trim().min(1, 'The agent needs a name.').max(60).optional(),
    description: z.string().max(300).optional(),
    instructions: z.string().max(100_000).optional(),
    brain: brain.optional(),
    matrixBotId: z.string().max(200).nullable().optional(),
  })
const profileSchema = z.object({
  name: z.string({ message: 'Please enter your name.' }).trim().min(1, 'Please enter your name.').max(OWNER_NAME_MAX, `The name can be up to ${OWNER_NAME_MAX} characters.`),
  timezone: z
    .string()
    .trim()
    .max(100)
    .refine((tz) => !tz || isValidTimezone(tz), { message: 'That timezone is not known (use an IANA name like "Europe/London").' })
    .optional(),
  about: z.string().max(OWNER_ABOUT_MAX, `"About you" can be up to ${OWNER_ABOUT_MAX} characters.`).optional(),
  matrixUserId: z.string().max(300).nullable().optional(),
})
const postMessageSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9-]{8,64}$/, 'That isn’t a message id.')
    .optional(),
  text: z.string().max(100_000).default(''),
  fileIds: z.array(z.string().max(64)).max(16).optional(),
})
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
const toolPolicySchema = z.object({ policy: z.enum(['default', 'ask', 'allow', 'off'], { message: 'Choose ask, allow, off or default.' }) })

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

const MIME_INLINE = /^(image\/(png|jpe?g|gif|webp|heic)|application\/pdf|audio\/|video\/|text\/plain)/

export async function json<T extends z.ZodType>(req: { json(): Promise<unknown> }, schema: T): Promise<z.infer<T>> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw new HttpError(400, 'Expected a JSON body.')
  }
  const r = schema.safeParse(body)
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => i.message).join('; '))
  return r.data
}

async function uploadedFile(c: { req: { parseBody(): Promise<Record<string, unknown>> } }): Promise<File> {
  let body: Record<string, unknown>
  try {
    body = await c.req.parseBody()
  } catch {
    throw new HttpError(400, 'Expected a multipart upload with a "file" field.')
  }
  const f = body.file
  if (!(f instanceof File)) throw new HttpError(400, 'Expected a multipart upload with a "file" field.')
  return f
}

const uploadLimit = bodyLimit({
  maxSize: MAX_UPLOAD_BYTES + 256 * 1024, // multipart overhead
  onError: (c) => c.json({ error: 'Files can be up to 25 MB.' }, 413),
})

export function apiRoutes(s: Services, setup: SetupService): Hono {
  const api = new Hono()

  const agentOr404 = (id: string) =>
    s.agents.get(id) ??
    (() => {
      throw notFound('Agent')
    })()
  const threadOr404 = (id: string) =>
    s.threads.get(id) ??
    (() => {
      throw notFound('Thread')
    })()
  const detail = (id: string): AgentDetail => {
    const agent = agentOr404(id)
    let matrix: AgentDetail['matrix'] = null
    try {
      matrix = s.matrix.status(id)
    } catch (e) {
      log.warn('matrix status failed', e)
    }
    return { agent, instructions: s.agents.readInstructions(id), matrix }
  }

  api.get('/health', (c) => c.json({ ok: true }))
  api.get('/setup', async (c) => c.json(await setup.state()))
  serviceRoutes(api, s)

  // ── backups ──
  const backups = async <T>(what: T | Promise<T>): Promise<T> => {
    try {
      return await what
    } catch (e) {
      if (e instanceof BackupError) throw new HttpError(400, e.message)
      throw e
    }
  }
  api.get('/backups', (c) => c.json(s.backups.status()))
  api.get('/backups/places', async (c) => c.json(await s.backups.places()))
  api.put('/backups', async (c) => {
    const { folder } = await json(c.req, z.object({ folder: z.string().trim().min(1, 'Choose a folder.').max(1000) }))
    return c.json(await backups(s.backups.setUp(folder)))
  })
  api.delete('/backups', (c) => c.json(s.backups.turnOff()))
  api.post('/backups/run', (c) => {
    s.backups.run()
    return c.json(s.backups.status())
  })
  api.get('/backups/found', async (c) => c.json(await backups(s.backups.found(c.req.query('where') || undefined))))
  api.post('/backups/restore', async (c) => {
    const { file, key } = await json(c.req, z.object({ file: z.string().min(1).max(1000), key: z.string().max(200).optional() }))
    return c.json(await backups(s.backups.restore(file, key)))
  })

  // ── owner profile ──
  api.get('/profile', (c) => c.json(ownerProfile()))
  api.put('/profile', async (c) => {
    const input = await json(c.req, profileSchema)
    let profile
    try {
      profile = saveOwnerProfile(input)
    } catch (e) {
      if (e instanceof OwnerProfileError) throw new HttpError(400, e.message)
      throw e
    }
    bus.publish({ type: 'profile.changed' })
    return c.json(profile)
  })

  // ── agents ──
  api.get('/agents', (c) => c.json(s.agents.list()))
  api.post('/agents', async (c) => c.json(await s.agents.create(await json(c.req, createAgentSchema)), 201))
  api.get('/agents/:id', (c) => c.json(detail(c.req.param('id'))))
  api.patch('/agents/:id', async (c) => {
    agentOr404(c.req.param('id'))
    const patch = await json(c.req, updateAgentSchema)
    await s.agents.update(c.req.param('id'), patch, { by: 'owner' })
    return c.json(detail(c.req.param('id')))
  })
  api.get('/agents/:id/avatars', (c) => c.json(s.agents.avatars(agentOr404(c.req.param('id')).id)))
  api.delete('/agents/:id', async (c) => {
    agentOr404(c.req.param('id'))
    await s.agents.remove(c.req.param('id'))
    return c.json({ ok: true })
  })
  api.get('/agents/:id/tasks', (c) => {
    agentOr404(c.req.param('id'))
    const limit = Number(c.req.query('limit') ?? 50) || 50
    return c.json(s.threads.listTasks(c.req.param('id'), limit))
  })
  const plansChanged = (agentId: string) => {
    const a = s.agents.get(agentId)
    if (a) bus.publish({ type: 'thread.changed', threadId: a.mainThreadId, agentId })
  }
  api.get('/agents/:id/schedules', (c) => c.json(schedulerStore.listSchedules(agentOr404(c.req.param('id')).id)))
  api.get('/agents/:id/watches', (c) => c.json(schedulerStore.listWatches(agentOr404(c.req.param('id')).id)))
  api.get('/agents/:id/todos', (c) => c.json(schedulerStore.listTodos(agentOr404(c.req.param('id')).id, true)))
  api.delete('/schedules/:id', (c) => {
    const r = schedulerStore.getSchedule(c.req.param('id'))
    if (!r) throw notFound('Schedule')
    if (schedulerStore.cancelSchedule(r.id)) plansChanged(r.agentId)
    return c.json({ ok: true })
  })
  api.delete('/watches/:id', (c) => {
    const w = schedulerStore.getWatch(c.req.param('id'))
    if (!w) throw notFound('Watch')
    if (schedulerStore.cancelWatch(w.id)) plansChanged(w.agentId)
    return c.json({ ok: true })
  })
  api.patch('/todos/:id', async (c) => {
    const { done } = await json(c.req, z.object({ done: z.boolean() }))
    const todo = schedulerStore.setTodoDone(c.req.param('id'), done)
    if (!todo) throw notFound('Todo')
    plansChanged(todo.agentId)
    return c.json(todo)
  })

  // ── threads ──
  api.get('/threads/:id', (c) => c.json(threadOr404(c.req.param('id'))))
  api.get('/threads/:id/messages', (c) => {
    const id = threadOr404(c.req.param('id')).id
    const limit = Number(c.req.query('limit') ?? 50) || 50
    const before = c.req.query('before') || undefined
    // The seq first, then the messages: whatever lands in between is replayed (the client dedupes
    // by id) instead of being missed. While a run is going its turn isn't stored yet, so point just
    // before its first event and the client's stream replays the whole live turn.
    const running = s.conversation.isRunning(id)
    const start = running ? runStartSeq(id) : null
    const lastSeq = start != null ? start - 1 : s.threads.lastSeq(id)
    const page = s.threads.messages(id, { before, limit })
    const body: MessagesPage = { ...page, running, lastSeq }
    return c.json(body)
  })
  api.post('/threads/:id/messages', async (c) => {
    const id = threadOr404(c.req.param('id')).id
    const input = await json(c.req, postMessageSchema)
    if (!input.text.trim() && !input.fileIds?.length) throw new HttpError(400, 'The message is empty.')
    for (const f of input.fileIds ?? []) if (!getFile(f)) throw new HttpError(400, 'An attachment is missing; upload it again.')
    return c.json(await s.conversation.post(id, { id: input.id, text: input.text, fileIds: input.fileIds, source: 'web' }))
  })
  api.post('/threads/:id/interrupt', async (c) => {
    await s.conversation.interrupt(threadOr404(c.req.param('id')).id)
    return c.json({ ok: true })
  })
  api.get('/threads/:id/stream', (c) => {
    const id = threadOr404(c.req.param('id')).id
    const fromHeader = Number(c.req.header('last-event-id'))
    const fromQuery = Number(c.req.query('after'))
    let after = Number.isFinite(fromHeader) && c.req.header('last-event-id') ? fromHeader : Number.isFinite(fromQuery) ? fromQuery : 0
    return sseResponse(c.req.raw.signal, (sink) => {
      // ahead of the log (the db was reset), or what came next is gone: whoever this is has to read the messages again
      if (after > s.threads.lastSeq(id) || after + 1 < (s.threads.firstSeq(id) ?? 0)) {
        sink.write(frame({}, { event: 'reset' }))
        after = 0
      }
      let last = after
      let replaying = true
      const buffered: ThreadEvent[] = []
      const write = (e: ThreadEvent) => {
        if (e.seq <= last) return
        last = e.seq
        sink.write(frame(e, { id: e.seq, event: 'message' }))
      }
      const off = bus.onThread(id, (e) => (replaying ? buffered.push(e) : write(e)))
      for (let page = s.threads.eventsAfter(id, last); page.length; page = s.threads.eventsAfter(id, last)) {
        page.forEach(write)
        if (page.length < 5000) break
      }
      replaying = false
      buffered.splice(0).forEach(write)
      sink.write(frame({ lastSeq: last }, { event: 'ready' }))
      return off
    })
  })

  // ── files ──
  api.post('/files', uploadLimit, async (c) => {
    const f = await uploadedFile(c)
    if (f.size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Files can be up to 25 MB.')
    const stored = saveFile({ name: f.name || 'file', mime: f.type, data: new Uint8Array(await f.arrayBuffer()) })
    return c.json(toUploaded(stored))
  })
  api.get('/files/:id', (c) => {
    const f = getFile(c.req.param('id'))
    if (!f || !fs.existsSync(f.path)) throw notFound('File')
    const inline = MIME_INLINE.test(f.mime)
    return fileResponse(
      f.path,
      {
        'Content-Type': f.mime,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
      },
      c.req.method,
    )
  })
  api.get('/voice-notes', (c) => c.json({ isSetUp: s.transcription.available() }))
  api.put('/voice-notes', async (c) => {
    await s.transcription.setKey((await json(c.req, z.object({ key: z.string().max(500) }))).key)
    return c.json({ isSetUp: s.transcription.available() })
  })
  api.post('/transcribe', uploadLimit, async (c) => {
    if (!s.transcription.available()) throw new HttpError(503, "Voice notes aren't set up yet: they need a key, in Settings under Voice notes.")
    const f = await uploadedFile(c)
    const ext = path.extname(f.name || '') || '.webm'
    const tmp = path.join(paths.files, `.transcribe-${nanoid(10)}${ext.replace(/[^.\w]/g, '')}`)
    fs.mkdirSync(paths.files, { recursive: true })
    fs.writeFileSync(tmp, new Uint8Array(await f.arrayBuffer()), { mode: 0o600 })
    try {
      const text = await withTimeout(s.transcription.transcribe(tmp, f.type || 'audio/webm'), 120_000, 'Transcription')
      return c.json({ text })
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  })

  // ── approvals ──
  api.get('/approvals', (c) => c.json(s.approvals.pending(c.req.query('agentId') || undefined)))
  api.post('/approvals/:id', async (c) => {
    const { approved } = await json(c.req, z.object({ approved: z.boolean() }))
    const a = s.approvals.resolve(c.req.param('id'), approved, 'web')
    if (!a) throw notFound('Approval')
    return c.json(a)
  })

  // ── connectors, brains ──
  // Owner only: these routes are the one way to add or change connectors (a command connector runs
  // code on this Mac). Agent tools never reach them.
  api.get('/connectors', async (c) => c.json(await withTimeout(s.connectors.list(), 15_000, 'Listing connectors')))
  api.get('/plugins', async (c) => c.json(await withTimeout(s.connectors.plugins(), 15_000, 'Listing plugins')))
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
  api.put('/connectors/:id/tools/:tool', async (c) => {
    const { policy } = await json(c.req, toolPolicySchema)
    return c.json(await connectorCall(s.connectors.setToolPolicy(c.req.param('id'), c.req.param('tool'), policy), 20_000, 'Saving the tool choice'))
  })
  api.delete('/connectors/:id', async (c) => {
    await connectorCall(s.connectors.remove(c.req.param('id')), 20_000, 'Removing the connector')
    return c.json({ ok: true })
  })
  api.post('/connectors/:id/check', async (c) => {
    if (!(await s.connectors.get(c.req.param('id')))) throw notFound('Connector')
    return c.json(await withTimeout(s.connectors.check(c.req.param('id')), 30_000, 'Checking the connector'))
  })
  api.post('/connectors/:id/update', async (c) => c.json(await connectorCall(s.connectors.takeUpdate(c.req.param('id')), 60_000, 'Updating')))
  // connecting one: it answers at once, each step comes as connectors.changed
  const stepNumber = z.number().int().positive()
  /** the address the owner has igor open at: worked out here, because their sign-ins are sent there */
  const homeOf = (c: Context) => (isLocalRequest((n) => c.req.header(n)) ? `http://${c.req.header('host')}` : new URL(settings().publicUrl).origin)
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
  api.get('/brains', async (c) => c.json(await withTimeout(s.brains.status(), 15_000, 'Checking the providers')))
  // Signing in happens on the provider's own page. From a browser on this machine it comes back by itself;
  // from anywhere else the owner brings back what the page shows.
  const brainOf = (c: Context) => {
    const id = c.req.param('id')
    if (id !== 'claude' && id !== 'chatgpt') throw notFound('Provider')
    return s.brains.get(id)
  }
  const loginFor = (c: Context, p: SignInProgress | null): BrainLogin | null => {
    if (!p) return null
    const here = isLocalRequest((n) => c.req.header(n))
    return { url: here ? p.here : p.elsewhere, returns: here, state: p.state, error: p.error, expiresAt: p.expiresAt }
  }
  /** what a provider (or the computer) said no to is told as it is */
  const signInCall = async <T>(p: Promise<T>, ms: number, what: string, status: 400 | 502 = 502): Promise<T> => {
    try {
      return await withTimeout(p, ms, what)
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(status, (e as Error)?.message || `${what} didn't work.`)
    }
  }
  api.get('/brains/:id/login', (c) => c.json(loginFor(c, brainOf(c).signIn.current())))
  // the computer may have to start first
  api.post('/brains/:id/login', async (c) => c.json(loginFor(c, await signInCall(brainOf(c).signIn.start(), 5 * 60_000, 'Starting the sign-in'))))
  api.post('/brains/:id/login/code', async (c) => {
    const { code } = await json(c.req, z.object({ code: z.string().min(1, 'Paste what the page shows.').max(8_000) }))
    const brain = brainOf(c)
    await signInCall(brain.signIn.submit(code), 90_000, 'Checking that', 400)
    return c.json(await withTimeout(brain.status(), 30_000, 'Checking the sign-in'))
  })
  api.delete('/brains/:id/login', async (c) => {
    await signInCall(brainOf(c).signIn.cancel(), 20_000, 'Cancelling')
    return c.json({ ok: true })
  })
  api.post('/brains/:id/logout', async (c) => {
    const brain = brainOf(c)
    await signInCall(brain.signIn.signOut(), 60_000, 'Signing out')
    return c.json(await withTimeout(brain.status(), 30_000, 'Checking the sign-in'))
  })
  api.put('/brains/:id/key', async (c) => {
    const { key } = await json(c.req, z.object({ key: z.string().trim().min(1, 'Paste the key.').max(500) }))
    const brain = brainOf(c)
    if (!brain.signIn.useKey) throw new HttpError(404, "This provider doesn't take a key here.")
    await signInCall(brain.signIn.useKey(key), 30_000, 'Trying the key', 400)
    return c.json(await withTimeout(brain.status(), 30_000, 'Checking the key'))
  })

  // ── Matrix accounts ──
  const matrixCall = async <T>(what: () => Promise<T>): Promise<T> => {
    try {
      return await what()
    } catch (e) {
      if (e instanceof MatrixAccountError) throw new HttpError(e.message === 'Matrix account not found.' ? 404 : e.status, e.message)
      throw e
    }
  }
  api.get('/matrix/accounts', (c) => c.json(s.matrix.accounts()))
  // adding one: it answers at once, each step comes as agents.changed
  api.get('/matrix/setup', (c) => c.json(s.matrix.setup.current()))
  api.post('/matrix/setup', async (c) => {
    const { origin, again } = await json(c.req, z.object({ origin: z.string().max(300), again: z.string().max(200).optional() }))
    if (origin !== homeOf(c)) throw new HttpError(400, 'Open igor at its own address first.')
    return c.json(await matrixCall(async () => s.matrix.setup.start(origin, again)))
  })
  api.post('/matrix/setup/answer', async (c) => {
    const { n, values } = await json(c.req, z.object({ n: stepNumber, values: z.record(z.string().max(60), z.string().max(4_000)) }))
    return c.json(await matrixCall(async () => s.matrix.setup.answer(n, values)))
  })
  api.post('/matrix/setup/act', async (c) => {
    const { n } = await json(c.req, z.object({ n: stepNumber }))
    return c.json(await matrixCall(() => s.matrix.setup.act(n)))
  })
  api.delete('/matrix/setup', (c) => c.json(s.matrix.setup.cancel()))
  api.get('/matrix/setup/back/:key', (c) => backPage(s.matrix.setup.back(c.req.param('key'), c.req.query('loginToken') ?? '')))
  api.post('/matrix/accounts/:id/invite', async (c) => c.json(await matrixCall(() => withTimeout(s.matrix.invite(c.req.param('id')), 30_000, 'Inviting you'))))
  api.delete('/matrix/accounts/:id', async (c) => {
    await matrixCall(() => withTimeout(s.matrix.removeAccount(c.req.param('id')), 60_000, 'Removing the Matrix account'))
    return c.json({ ok: true })
  })

  // ── computer, takeovers ──
  computerPanelRoutes(api, s)
  const checkComputer = () => withTimeout(s.computer.status(), 15_000, 'Checking the computer')
  api.get('/computer', async (c) => c.json(withView(c, await checkComputer())))
  api.post('/computer/start', async (c) => {
    // starting can take minutes (first image build): wait a little, then report whatever state it's in
    // the owner asked: a failed image is retried now instead of on its back-off
    const starting = s.computer.ensureRunning({ retryImage: true })
    starting.catch((e) => log.warn('computer did not start', e))
    await Promise.race([starting.catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
    bus.publish({ type: 'computer.changed' })
    return c.json(withView(c, await checkComputer()))
  })
  api.post('/computer/rollback', async (c) => {
    try {
      return c.json(withView(c, await s.computer.rollback()))
    } catch (e) {
      throw new HttpError(409, (e as Error)?.message || "Couldn't go back to the previous computer image.")
    }
  })
  api.post('/computer/apply-vm-config', async (c) => {
    try {
      return c.json(withView(c, await s.computer.applyVmConfig()))
    } catch (e) {
      throw new HttpError(409, (e as Error)?.message || "Couldn't apply the VM settings.")
    }
  })
  api.get('/takeovers/:token', (c) => {
    const t = s.computer.takeover(c.req.param('token'))
    if (!t) throw notFound('Takeover')
    return c.json(t)
  })
  api.post('/takeovers/:token/done', async (c) => {
    const body = await json(c.req, z.object({ note: z.string().max(4000).optional(), outcome: z.enum(['done', 'cant']) }))
    const t = await s.computer.finishTakeover(c.req.param('token'), body.outcome, body.note)
    if (!t) throw notFound('Takeover')
    return c.json(t)
  })

  // ── memory ──
  /** file history credits edits from the memory editor and settings to "you" */
  const noteOwnerEdit = (rel: string) => {
    try {
      s.computer.panels?.history.note(
        [
          rel
            .split('/')
            .filter((x) => x && x !== '.')
            .join('/'),
        ],
        'you',
      )
    } catch {}
  }
  api.get('/memory', (c) => {
    const agentId = c.req.query('agentId')
    return c.json(listMemory(agentId ? agentOr404(agentId) : null))
  })
  api.get('/memory/file', (c) => {
    const p = c.req.query('path') ?? ''
    const content = readMemory(p)
    if (content === null) throw notFound('Memory file')
    return c.json({ path: p, content })
  })
  api.put('/memory/file', async (c) => {
    const body = await json(c.req, z.object({ path: z.string().max(500), content: z.string().max(600_000) }))
    // a new note named after the agent's slug goes to its folder (they differ after a rename)
    const file = writeMemory(canonicalMemoryPath(body.path), body.content)
    noteOwnerEdit(file.path)
    if (file.path === 'shared/USER.md') bus.publish({ type: 'profile.changed' }) // the profile's "about"
    return c.json(file)
  })
  api.delete('/memory/file', (c) => {
    const p = c.req.query('path') ?? ''
    if (!deleteMemory(p)) throw notFound('Memory file')
    noteOwnerEdit(p)
    if (p === 'shared/USER.md') bus.publish({ type: 'profile.changed' })
    return c.json({ ok: true })
  })

  // ── app events ──
  api.get('/events', (c) =>
    sseResponse(c.req.raw.signal, (sink) => {
      sink.write(frame({ type: 'ready' }, { event: 'ready' }))
      return bus.on((e) => sink.write(frame(e, { event: 'message' })))
    }),
  )

  api.all('*', (c) => c.json({ error: 'No such API route.' }, 404))
  return api
}
