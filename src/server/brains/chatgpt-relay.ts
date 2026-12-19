// Codex's way to OpenAI. It runs in igor's computer, where assistants can read everything, so the sign-in isn't there:
// Codex talks to this relay on the Mac with a secret that is good for one turn, and only here is that swapped for the
// real token (renewed when it's time, however long the turn). What OpenAI says no with is also kept here: Codex drops it.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { logger } from '../log'
import { listen, OPENAI_API, SignedOut, type ChatgptAuth } from './chatgpt-auth'

const log = logger('chatgpt')

const SEARCH = 'POST /v1/alpha/search'
/** all that a turn needs; the last is Codex's web search, which OpenAI's docs don't name for this kind of sign-in */
const ROUTES = new Set(['POST /v1/responses', 'GET /v1/models', SEARCH])
/** about the connection, or not Codex's to say */
const NOT_SENT = ['host', 'connection', 'content-length', 'transfer-encoding', 'authorization', 'accept-encoding', 'cookie']
const NOT_RETURNED = ['connection', 'content-length', 'content-encoding', 'transfer-encoding', 'keep-alive', 'set-cookie']

/** What OpenAI (or igor, on the way there) said no to a model call with. */
export interface ModelFailure {
  status: number
  code: string | null
  message: string
}

/** A turn's permission to use the relay. */
export interface Grant {
  key: string
  /** why its last model call didn't work */
  failure: ModelFailure | null
  end(): void
}

const failed = (status: number, code: string, message: string) => Response.json({ error: { message, type: 'igor', code } }, { status })

export function readFailure(status: number, body: string): ModelFailure {
  let message = ''
  let code: string | null = null
  try {
    const j = JSON.parse(body)
    const e = j.error ?? j
    code = typeof e.code === 'string' ? e.code : typeof e === 'string' ? e : null
    message = [e.message, e.detail, j.detail].find((x) => typeof x === 'string') ?? ''
  } catch {}
  return { status, code, message }
}

/** GPT-6.3 Astra for 'GPT-6.3-Astra': OpenAI's names for people have a hyphen there, or a space */
const readable = (name: string) => name.replace(/(?<=-.*)-/g, ' ')

/** The models this account has (Codex's catalog, which only this kind of sign-in gets), in OpenAI's order. */
export async function listModels(token: string, api = OPENAI_API): Promise<{ models: { id: string; name: string }[] } | { failure: ModelFailure }> {
  const res = await fetch(`${api}/models`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) })
  const body = await res.text()
  if (!res.ok) return { failure: readFailure(res.status, body) }
  const all = (JSON.parse(body) as { models?: { slug?: string; display_name?: string; visibility?: string }[] }).models ?? []
  return { models: all.filter((m) => m.slug && m.visibility === 'list').map((m) => ({ id: m.slug!, name: readable(m.display_name || m.slug!) })) }
}

/** The same stream, except that one that breaks off just ends: Codex sees that it isn't complete and asks again. */
function cutOff(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const from = body.getReader()
  return new ReadableStream({
    async pull(to) {
      const r = await from.read().catch(() => null)
      if (r?.value) to.enqueue(r.value)
      else to.close()
    },
    cancel: (why) => from.cancel(why),
  })
}

export class ChatgptRelay {
  private server: ReturnType<typeof listen> | null = null
  private grants = new Map<Grant, AbortController>()
  /** false once OpenAI refused Codex's web search: it isn't offered any more, and the assistant has the browser */
  search = true

  constructor(
    private auth: Pick<ChatgptAuth, 'access' | 'refuse' | 'works'>,
    private api = OPENAI_API,
  ) {}

  /** the same for as long as igor runs, on this Mac's loopback only (which the computer reaches, too) */
  async port(): Promise<number> {
    this.server ??= listen((req) => this.handle(req))
    return (await this.server).port
  }

  grant(): Grant {
    const ac = new AbortController()
    const g: Grant = {
      key: randomBytes(32).toString('base64url'),
      failure: null,
      end: () => {
        this.grants.delete(g)
        ac.abort()
      },
    }
    this.grants.set(g, ac)
    return g
  }

  /** the account is another one now, or none: what runs with the old one ends */
  endAll() {
    for (const g of this.grants.keys()) {
      g.failure = { status: 400, code: 'igor_turn_over', message: 'another account is in use now.' }
      g.end()
    }
  }

  async stop() {
    this.endAll()
    ;(await this.server)?.close(true)
  }

  private async handle(req: Request): Promise<Response> {
    const sent = Buffer.from(req.headers.get('authorization')?.replace(/^Bearer /i, '') ?? '')
    const found = [...this.grants].find(([g]) => sent.length === g.key.length && timingSafeEqual(sent, Buffer.from(g.key)))
    // (a 400, here and below: Codex asks again and again about a 401 or a 403)
    if (!found) return failed(400, 'igor_turn_over', 'This turn is over.')
    const [grant, { signal }] = found
    const url = new URL(req.url)
    const route = `${req.method} ${url.pathname}`
    if (!ROUTES.has(route)) return failed(404, 'igor_no_route', 'igor doesn’t pass this on.')
    const model = route === 'POST /v1/responses'

    const headers = new Headers(req.headers)
    for (const h of NOT_SENT) headers.delete(h)
    const body = req.method === 'POST' ? await req.arrayBuffer() : undefined
    const ask = (token: string) => {
      headers.set('authorization', `Bearer ${token}`)
      return fetch(`${this.api}${url.pathname.slice('/v1'.length)}${url.search}`, {
        method: req.method,
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.any([req.signal, signal]),
        // Bun's own limit of five minutes
        timeout: false,
      } as RequestInit)
    }

    let res: Response
    let token = ''
    try {
      token = await this.auth.access()
      res = await ask(token)
      if (res.status === 401) {
        await res.body?.cancel()
        token = await this.auth.access(token)
        res = await ask(token)
      }
    } catch (e) {
      if (signal.aborted) return failed(400, 'igor_turn_over', 'This turn is over.')
      const f = e instanceof SignedOut ? { status: 401, code: 'igor_signed_out', message: e.message } : { status: 503, code: 'igor_unreachable', message: 'ChatGPT can’t be reached.' }
      if (model) {
        grant.failure = f
        if (f.status === 401) this.auth.refuse(token)
      }
      return failed(f.status === 401 ? 400 : f.status, f.code, f.message)
    }

    const back = new Headers(res.headers)
    for (const h of NOT_RETURNED) back.delete(h)
    if (res.ok) {
      if (model) {
        grant.failure = null
        this.auth.works()
      }
      return new Response(res.body && cutOff(res.body), { status: res.status, headers: back })
    }

    const said = await res.text().catch(() => '')
    const f = readFailure(res.status, said)
    log.warn(`OpenAI said ${f.status}${f.code ? ` ${f.code}` : ''} to ${route}`)
    if (model) {
      grant.failure = f
      if (f.status === 401) this.auth.refuse(token)
    }
    if (route === SEARCH && ([401, 403, 404, 405].includes(f.status) || f.code === 'subscription_sharing_unsupported_capability')) this.search = false
    return new Response(said, { status: f.status === 401 || f.status === 403 ? 400 : f.status, headers: back })
  }
}
