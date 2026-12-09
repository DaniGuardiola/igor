// Connecting an app by its person's OK in that app, instead of a token copied by hand: OAuth with PKCE, for an app
// on this machine that takes new clients by itself (RFC 8414, 7591 and 8252). Beeper Desktop is one.
import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { browser } from '../open-browser'
import { fetchWithTimeout } from './common'

export interface ApproveOptions {
  /** the app's name, for messages */
  app: string
  /** where the app answers */
  base: URL
  scope: string
  signal: AbortSignal
  timeoutMs: number
  /** the question is on its way: from now on it's up to the person */
  asked(): void
}

/** what an app may answer instead of a yes (it says server_error when nobody answered it in time) */
const NO: Record<string, (app: string) => string> = {
  access_denied: (app) => `You said no in ${app}.`,
  server_error: (app) => `${app} stopped waiting for your yes.`,
}

interface Metadata {
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint: string
}

const random = () => randomBytes(32).toString('base64url')

const page = (title: string, text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${title}</title><body style="font:16px system-ui;display:grid;place-content:center;height:90vh;text-align:center"><h1 style="font-size:20px;margin:0 0 8px">${title}</h1><p style="margin:0;opacity:.7">${text}</p>`

/** Ask for the OK and wait for it; the access token. Throws in plain words, also when it's refused. */
export async function approve(o: ApproveOptions): Promise<string> {
  const ask = async <T>(url: URL | string, init: RequestInit = {}): Promise<T> => {
    const res = await fetchWithTimeout(url, { ...init, timeoutMs: 10_000, what: o.app, signal: o.signal })
    if (!res.ok) throw new Error(`${o.app} didn’t let igor connect (${res.status}).`)
    return (await res.json()) as T
  }
  const meta = await ask<Metadata>(new URL('/.well-known/oauth-authorization-server', o.base))
  for (const u of [meta.authorization_endpoint, meta.token_endpoint, meta.registration_endpoint])
    if (!URL.canParse(u ?? '') || !['http:', 'https:'].includes(new URL(u).protocol)) throw new Error(`This ${o.app} is too old for igor. Update it.`)

  const state = random()
  const verifier = random()
  let answer!: { ok: (code: string) => void; no: (e: Error) => void }
  const code = new Promise<string>((ok, no) => (answer = { ok, no }))
  code.catch(() => {}) // it can be refused before anybody waits for it
  // only this machine's browser gets here, and only for this one answer
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const send = (status: number, html: string) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }).end(html)
    if (url.pathname !== '/connected' || url.searchParams.get('state') !== state) return send(404, page('Nothing here', 'Go back to igor.'))
    const got = url.searchParams.get('code')
    if (got) {
      send(200, page(`${o.app} is connected`, 'You can close this and go back to igor.'))
      answer.ok(got)
    } else {
      send(200, page('Not connected', 'You can close this and go back to igor.'))
      answer.no(new Error(NO[url.searchParams.get('error') ?? '']?.(o.app) ?? `${o.app} didn’t let igor connect.`))
    }
  })
  const stop = () => answer.no(new Error('Stopped.'))
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
    o.signal.addEventListener('abort', stop, { once: true })
    if (o.signal.aborted) stop()
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/connected`
    const client = await ask<{ client_id: string }>(meta.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'igor',
        redirect_uris: [redirect],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        scope: o.scope,
        token_endpoint_auth_method: 'none',
      }),
    })
    const url = new URL(meta.authorization_endpoint)
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const query = { response_type: 'code', client_id: client.client_id, redirect_uri: redirect, scope: o.scope, state, code_challenge: challenge, code_challenge_method: 'S256' }
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    if (!(await browser.open(url.toString()))) throw new Error('igor couldn’t open the browser on your Mac.')
    timer = setTimeout(() => answer.no(new Error(NO.server_error(o.app))), o.timeoutMs)
    o.asked()
    const token = await ask<{ access_token?: string }>(meta.token_endpoint, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code: await code, code_verifier: verifier, client_id: client.client_id, redirect_uri: redirect }),
    })
    if (!token.access_token) throw new Error(`${o.app} didn’t let igor connect.`)
    return token.access_token
  } finally {
    clearTimeout(timer)
    o.signal.removeEventListener('abort', stop)
    server.close()
  }
}
