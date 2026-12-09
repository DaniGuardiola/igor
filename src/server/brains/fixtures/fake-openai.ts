// Tests: auth.openai.com and api.openai.com/v1 as one server on this Mac, with what igor uses of them. Codes and refresh
// tokens work once, access tokens until they're taken back.
import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export interface Person {
  sub: string
  email?: string
  name?: string
}

export const MODELS = [
  { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list' },
  { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' },
  { slug: 'gpt-7-luna', display_name: 'GPT-7-Luna', visibility: 'list' },
]

/** a model's answer as Codex reads it */
export const says = (text: string, id = randomBytes(4).toString('hex')) =>
  sse([
    { type: 'response.created', response: { id: `resp_${id}` } },
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message', role: 'assistant', id: `msg_${id}`, content: [] } },
    { type: 'response.output_text.delta', item_id: `msg_${id}`, output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item: { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text }] } },
    { type: 'response.completed', response: { id: `resp_${id}`, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } },
  ])

export const sse = (events: { type: string; [k: string]: unknown }[]) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')

export interface Call {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: string
}

export async function fakeOpenai() {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
  const codes = new Map<string, { q: URLSearchParams; person: Person; clientId: string; scope: string; nonce: string }>()
  const refreshes = new Map<string, { clientId: string; scope: string }>()
  const good = new Set<string>()
  let n = 0

  const f = {
    url: '',
    api: '',
    /** every call, in order */
    calls: [] as Call[],
    /** access tokens it handed out, newest last */
    tokens: [] as string[],
    revoked: [] as string[],
    expiresIn: 3600,
    earliestRefreshAt: undefined as number | string | undefined,
    models: { models: MODELS } as unknown,
    /** answers the next token or API call(s) instead of what it would say */
    token: [] as { status: number; body: unknown }[],
    /** what a model call gets, when the token is good */
    respond: (_call: Call, res: http.ServerResponse): void => void res.writeHead(200, { 'content-type': 'text/event-stream' }).end(says('hello')),
    search: (_call: Call, res: http.ServerResponse): void => void res.writeHead(404).end('{}'),
    /** the person says yes on the page `url` opens: where their browser is sent */
    approve(url: string, person: Person, o: { scope?: string; clientId?: string; nonce?: string } = {}): string {
      const q = new URL(url).searchParams
      const known = q.get('client_id')!
      const clientId = o.clientId ?? (known === 'dynamic_agent_client' ? `oaiapp_${++n}` : known)
      const code = `code_${randomBytes(6).toString('hex')}`
      const scope = o.scope ?? q.get('scope')!
      codes.set(code, { q, person, clientId, scope, nonce: o.nonce ?? q.get('nonce')! })
      const back = new URL(q.get('redirect_uri')!)
      back.search = String(new URLSearchParams({ code, scope, state: q.get('state')!, ...(known === clientId ? {} : { client_id: clientId }) }))
      return String(back)
    },
    /** the person disconnected igor in ChatGPT */
    disconnect() {
      good.clear()
      refreshes.clear()
    },
    /** access tokens stop working before their time; the sign-in goes on */
    spoil: () => good.clear(),
    calledWith: (path: string) => f.calls.filter((c) => c.url.startsWith(path)),
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }

  const grant = (clientId: string, scope: string) => {
    const access = `at_${randomBytes(16).toString('hex')}`
    const refresh = `rt_${randomBytes(16).toString('hex')}`
    good.add(access)
    f.tokens.push(access)
    refreshes.set(refresh, { clientId, scope })
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: f.expiresIn,
      scope,
      ...(f.earliestRefreshAt === undefined ? {} : { earliest_refresh_at: f.earliestRefreshAt }),
    }
  }

  const tokens = async (form: URLSearchParams): Promise<[number, unknown]> => {
    const no: [number, unknown] = [400, { error: 'invalid_grant' }]
    if (form.get('resource') !== 'https://api.openai.com/v1') return [400, { error: 'invalid_request' }]
    if (form.get('grant_type') === 'refresh_token') {
      const r = refreshes.get(form.get('refresh_token')!)
      refreshes.delete(form.get('refresh_token')!)
      return r && r.clientId === form.get('client_id') && !form.has('scope') ? [200, grant(r.clientId, r.scope)] : no
    }
    const c = codes.get(form.get('code')!)
    codes.delete(form.get('code')!)
    const challenge = createHash('sha256').update(form.get('code_verifier')!).digest('base64url')
    if (!c || c.clientId !== form.get('client_id') || c.q.get('redirect_uri') !== form.get('redirect_uri') || c.q.get('code_challenge') !== challenge) return no
    const idToken = await new SignJWT({ nonce: c.nonce, email: c.person.email, name: c.person.name })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(f.url)
      .setSubject(c.person.sub)
      .setAudience(c.clientId)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey)
    return [200, { ...grant(c.clientId, c.scope), id_token: idToken }]
  }

  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const call = { method: req.method!, url: req.url!, headers: req.headers, body }
    f.calls.push(call)
    const json = (status: number, v: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v))
    const path = req.url!.split('?')[0]
    if (path === '/.well-known/jwks.json') return json(200, { keys: [jwk] })
    if (path === '/api/accounts/oauth/token') {
      const instead = f.token.shift()
      return instead ? json(instead.status, instead.body) : json(...(await tokens(new URLSearchParams(body))))
    }
    if (path === '/api/accounts/oauth/revoke') {
      f.revoked.push(new URLSearchParams(body).get('token')!)
      refreshes.delete(f.revoked.at(-1)!)
      return void res.writeHead(200).end()
    }
    if (!good.has(req.headers.authorization?.replace('Bearer ', '') ?? ''))
      return json(401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } })
    if (path === '/v1/models') return json(200, f.models)
    if (path === '/v1/responses') return f.respond(call, res)
    if (path === '/v1/alpha/search') return f.search(call, res)
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  f.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  f.api = `${f.url}/v1`
  return f
}
