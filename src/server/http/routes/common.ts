// What the routes share: errors with a status, reading a request, waiting only so long.
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Agent, Thread } from '@shared/types'
import { settings } from '../../config'
import { MAX_UPLOAD_BYTES } from '../../files'
import type { Services } from '../../services'
import { isLocalRequest } from '../auth'

export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 413 | 500 | 502 | 503,
    message: string,
  ) {
    super(message)
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found.`)

export async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new HttpError(503, `${what} took too long.`)), ms)))])
  } finally {
    clearTimeout(t)
  }
}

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

export async function uploadedFile(c: { req: { parseBody(): Promise<Record<string, unknown>> } }): Promise<File> {
  let body: Record<string, unknown>
  try {
    body = await c.req.parseBody()
  } catch {
    throw new HttpError(400, 'Expected a multipart upload with a "file" field.')
  }
  const f = body.file
  if (!(f instanceof File)) throw new HttpError(400, 'Expected a multipart upload with a "file" field.')
  return typeof body.name === 'string' ? new File([f], body.name, { type: f.type }) : f
}

export const uploadLimit = bodyLimit({
  maxSize: MAX_UPLOAD_BYTES + 256 * 1024, // multipart overhead
  onError: (c) => c.json({ error: 'Files can be up to 25 MB.' }, 413),
})

export function agentOr404(s: Services, id: string): Agent {
  const agent = s.agents.get(id)
  if (!agent) throw notFound('Agent')
  return agent
}

export function threadOr404(s: Services, id: string): Thread {
  const thread = s.threads.get(id)
  if (!thread) throw notFound('Thread')
  return thread
}

/** an id an app made for what it sends, so that sent twice it's there once */
export const madeId = z.string().regex(/^[a-z0-9-]{8,64}$/, 'That isn’t an id.')

/** the number of the step an answer is for (connecting something) */
export const stepNumber = z.number().int().positive()

/** the address the owner has igor open at: worked out here, because their sign-ins are sent there */
export const homeOf = (c: Context) => (isLocalRequest((n) => c.req.header(n)) ? `http://${c.req.header('host')}` : new URL(settings().publicUrl).origin)
