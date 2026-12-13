// The Computer page's panels (Files, Health) and "What it sees": see src/shared/api.ts for the table.
// The terminal is a WebSocket, upgraded in server.ts. Thin: every route delegates to s.computer.panels.
import os from 'node:os'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { FILE_TEXT_MAX_BYTES, FILE_UPLOAD_MAX_BYTES, type BakeResult } from '@shared/api'
import type { AgentSees, ComputerStatus } from '@shared/types'
import { settings } from '../config'
import { kvGet } from '../db'
import { seenTools, seesKey, type StoredSees } from '../agents/sees'
import type { Services } from '../services'
import { FileOpError, looksLikeText, parseTreePath } from '../computer/files'
import { HttpError } from './routes/common'
import { viewFor } from './view'

/** a panel failure → an HTTP error (FileOpError and errors with a `status` keep theirs; others are 409) */
function asHttp(e: unknown, fallback: 400 | 404 | 409 | 503 = 409): never {
  if (e instanceof HttpError) throw e
  if (e instanceof FileOpError) throw new HttpError(e.status === 415 ? 400 : (e.status as 400), e.message)
  const status = (e as { status?: number })?.status
  const msg = e instanceof Error ? e.message : String(e)
  if (status === 403 || status === 404 || status === 400) throw new HttpError(status, msg)
  if (/no computer in this build/i.test(msg)) throw new HttpError(503, msg)
  throw new HttpError(fallback, msg || 'Something went wrong.')
}
const guard = async <T>(fn: () => Promise<T> | T, fallback: 400 | 404 | 409 | 503 = 409): Promise<T> => {
  try {
    return await fn()
  } catch (e) {
    asHttp(e, fallback)
  }
}

const json = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    throw new HttpError(400, 'Expected a JSON body.')
  }
  const r = schema.safeParse(body)
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => i.message).join('; '))
  return r.data
}

const treePath = z.string().min(1, 'Path is missing.').max(4096)
const writeSchema = z.object({ path: treePath, content: z.string().max(FILE_TEXT_MAX_BYTES), expectedModifiedAt: z.string().max(64).nullable().optional() })
const createSchema = z.object({ path: treePath, kind: z.enum(['file', 'dir']) })
const renameSchema = z.object({ from: treePath, to: treePath })
const restoreSchema = z.object({ path: treePath })
const emptyTrashSchema = z.object({ root: z.enum(['agents', 'shared', 'files', 'workspace', 'home']) })
const revertSchema = z.object({ path: treePath, commit: z.string().regex(/^[0-9a-f]{7,40}$/, 'Not a version.') })
const bakeSchema = z.object({ kind: z.enum(['apt', 'uv', 'npm', 'pipx', 'bin']), name: z.string().min(1).max(200) })

const uploadLimit = bodyLimit({
  // several files per request, 25 MB each; 100 MB per request at most
  maxSize: 100 * 1024 * 1024,
  onError: (c) => c.json({ error: 'That upload is too big (25 MB per file, 100 MB at once).' }, 413),
})

/** RFC 5987 Content-Disposition for any file name */
export function disposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/** history paths are relative to igor's home: "agents/…" and "shared/…" tree paths are already that */
const historyRel = (raw: string) => {
  const t = parseTreePath(raw)
  if (t.root !== 'agents' && t.root !== 'shared') throw new HttpError(400, "History is kept for the assistants' and shared files only.")
  if (!t.parts.length || t.inTrash) throw new HttpError(400, 'Pick a file.')
  return t.path
}

/** the computer's status, with the live view's address for the browser that asks, or why there's none */
export function withView(c: Context, st: ComputerStatus): ComputerStatus {
  const view = viewFor((n) => c.req.header(n))
  const detail = st.detail ?? (view.noView === 'port' && st.state === 'running' ? `Port ${settings().computer.viewPort} is in use` : null)
  return { ...st, ...view, detail }
}

export function computerPanelRoutes(api: Hono, s: Services) {
  const panels = () => s.computer.panels
  const files = () => s.computer.panels.files

  // ── health ──
  api.get('/computer/health', async (c) => c.json(await guard(() => panels().health(), 503)))
  api.post('/computer/update', async (c) => c.json(withView(c, await guard(() => panels().updateNow()))))
  api.post('/computer/sessions/:session/stop', async (c) => {
    await guard(() => panels().stopSession(c.req.param('session')))
    return c.json({ ok: true as const })
  })
  api.post('/computer/processes/:pid/stop', async (c) => {
    const pid = Number(c.req.param('pid'))
    if (!Number.isInteger(pid) || pid < 2) throw new HttpError(400, 'Not a process.')
    await guard(async () => {
      try {
        await panels().stopProcess(pid)
      } catch (e) {
        if (/not found/i.test((e as Error).message)) throw Object.assign(e as Error, { status: 404 })
        throw e
      }
    })
    return c.json({ ok: true as const })
  })
  api.post('/computer/caches/clear', async (c) => c.json(await guard(() => panels().clearCaches())))
  api.post('/computer/extras/bake', async (c) => {
    const body = await json(c, bakeSchema)
    return c.json((await guard(() => panels().bake(body.kind, body.name))) satisfies BakeResult)
  })

  // ── files ──
  api.get('/computer/files/roots', async (c) => c.json(await guard(() => files().roots())))
  api.get('/computer/files', async (c) => c.json(await guard(() => files().list(c.req.query('path') || undefined), 400)))
  api.get('/computer/files/content', async (c) => c.json(await guard(() => files().readText(c.req.query('path') ?? ''), 400)))
  api.put(
    '/computer/files/content',
    bodyLimit({ maxSize: FILE_TEXT_MAX_BYTES * 2 + 64 * 1024, onError: (c) => c.json({ error: 'That is too long to save here (2 MB at most).' }, 413) }),
    async (c) => {
      const body = await json(c, writeSchema)
      return c.json(await guard(() => files().writeText(body.path, body.content, body.expectedModifiedAt), 400))
    },
  )
  api.get('/computer/files/raw', async (c) => {
    const raw = c.req.query('path') ?? ''
    const download = c.req.query('download') === '1'
    const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
    const entry = await guard(() => files().stat(raw), 400)
    if (entry.kind === 'dir') {
      if (!download) throw new HttpError(400, 'That’s a folder.')
      const t = await guard(() => files().openTar(raw), 400)
      return new Response(t.body, { headers: { ...headers, 'Content-Type': 'application/gzip', 'Content-Disposition': disposition('attachment', t.name) } })
    }
    const f = await guard(() => files().openRead(raw), 400)
    const inline = !download && (f.entry.preview === 'image' || f.entry.preview === 'pdf')
    headers['Content-Type'] = inline || download ? f.mime : 'application/octet-stream'
    headers['Content-Length'] = String(f.entry.size)
    headers['Content-Disposition'] = disposition(inline ? 'inline' : 'attachment', f.entry.name)
    // an SVG (or anything but a PDF) opened on its own must not run as igor's origin
    if (f.mime !== 'application/pdf') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
    return new Response(f.body, { headers })
  })
  api.post('/computer/files/upload', uploadLimit, async (c) => {
    const dir = c.req.query('path') ?? ''
    let body: Record<string, unknown>
    try {
      body = await c.req.parseBody({ all: true })
    } catch {
      throw new HttpError(400, 'Expected a multipart upload with "file" fields.')
    }
    const list = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File)
    if (!list.length) throw new HttpError(400, 'Expected a multipart upload with "file" fields.')
    if (list.some((f) => f.size > FILE_UPLOAD_MAX_BYTES)) throw new HttpError(413, 'Files can be up to 25 MB.')
    const items = await Promise.all(list.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })))
    return c.json(await guard(() => files().upload(dir, items), 400))
  })
  api.post('/computer/files', async (c) => {
    const body = await json(c, createSchema)
    return c.json(await guard(() => files().create(body.path, body.kind), 400), 201)
  })
  api.post('/computer/files/rename', async (c) => {
    const body = await json(c, renameSchema)
    return c.json(await guard(() => files().rename(body.from, body.to), 400))
  })
  api.delete('/computer/files', async (c) => {
    const trashedTo = await guard(() => files().trash(c.req.query('path') ?? ''), 400)
    return c.json({ ok: true as const, trashedTo })
  })

  api.post('/computer/files/restore', async (c) => {
    const body = await json(c, restoreSchema)
    return c.json(await guard(() => files().restore(body.path), 400))
  })
  api.post('/computer/files/trash/empty', async (c) => {
    const body = await json(c, emptyTrashSchema)
    await guard(() => files().emptyTrash(body.root), 400)
    return c.json({ ok: true as const })
  })

  // ── history ──
  api.get('/computer/files/history', async (c) => {
    const h = panels().history
    const rel = historyRel(c.req.query('path') ?? '')
    if (!h.available()) return c.json({ available: false, versions: [] })
    return c.json({ available: true, versions: await guard(() => h.versions(rel), 400) })
  })
  api.get('/computer/files/diff', async (c) => {
    const rel = historyRel(c.req.query('path') ?? '')
    const commit = c.req.query('commit') ?? ''
    if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new HttpError(400, 'Not a version.')
    const h = panels().history
    if (!h.available()) throw new HttpError(404, 'History is off (git is not installed).')
    return c.json({ patch: await guard(() => h.diff(rel, commit), 404) })
  })
  api.post('/computer/files/revert', async (c) => {
    const body = await json(c, revertSchema)
    const rel = historyRel(body.path)
    const h = panels().history
    if (!h.available()) throw new HttpError(404, 'History is off (git is not installed).')
    const content = await h.contentAt(rel, body.commit)
    if (content == null) throw new HttpError(404, 'That version was not found.')
    if (!looksLikeText(content)) throw new HttpError(400, 'Only text files can be put back here.')
    const entry = await guard(async () => {
      await h.flush()
      const e = await files().writeText(rel, content.toString('utf8'))
      await h.commitNow([rel], 'you', `you: ${rel} (back to the version of ${body.commit.slice(0, 7)})`)
      return e
    }, 400)
    return c.json(entry)
  })

  // ── what it sees ──
  api.get('/agents/:id/sees', (c) => {
    const agent = s.agents.get(c.req.param('id'))
    if (!agent) throw new HttpError(404, 'Agent not found.')
    const st = kvGet<StoredSees>(seesKey(agent.id))
    let memoryIndex = ''
    try {
      memoryIndex = s.agents.memoryIndex?.(agent) ?? ''
    } catch {}
    const short = (text: string) => text.replaceAll(os.homedir(), '~')
    const out: AgentSees = {
      systemPrompt: st ? short(st.systemPrompt) : null,
      openedAt: st?.openedAt ?? null,
      brain: st?.brain ?? null,
      model: st?.model ?? null,
      tools: st ? seenTools(st) : [],
      memoryIndex: short(memoryIndex),
    }
    return c.json(out)
  })
}
