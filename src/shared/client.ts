// Talking to an igor from outside a browser: its HTTP API (api.ts), at an address, with a credential. Where
// that igor runs doesn't matter here. The `igor` command uses it, and what manages the service.
import { readEvents, type ServerEvent } from './sse'

export interface Connection {
  /** what people call it: "This Mac" */
  name: string
  /** where its API answers */
  address: string
  /** what lets this client in. Never print it, and never put it on a command line. */
  key: string
}

/** nothing answers at that address */
export class NotRunningError extends Error {}

/** igor answered, and said no */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

const headers = (c: Connection) => ({ 'x-igor-key': c.key })

async function send(c: Connection, path: string, init: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(c.address + path, { ...init, headers: { ...headers(c), ...init.headers }, redirect: 'error' })
  } catch (e) {
    if (init.signal?.aborted) throw init.signal.reason ?? e
    throw new NotRunningError("igor isn't running.")
  }
  if (res.ok) return res
  const body = await res.text().catch(() => '')
  let message = ''
  try {
    message = JSON.parse(body).error
  } catch {}
  throw new RequestError(message || `igor answered ${res.status}.`, res.status)
}

/** One request. With a body it is a POST unless `method` says otherwise. */
export async function request<T>(c: Connection, path: string, o: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 20_000)
  try {
    const res = await send(c, path, {
      method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
      headers: o.body === undefined ? {} : { 'content-type': 'application/json' },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: timeout,
    })
    return (await res.json()) as T
  } catch (e) {
    if (timeout.aborted) throw new NotRunningError("igor isn't answering.")
    throw e
  }
}

/** Server-sent events, until `signal` or the connection ends it. */
export async function* stream(c: Connection, path: string, signal: AbortSignal): AsyncGenerator<ServerEvent> {
  const res = await send(c, path, { signal })
  yield* readEvents(res.body!)
}

/** The address and headers of a WebSocket */
export const socket = (c: Connection, path: string) => ({ url: c.address.replace(/^http/, 'ws') + path, headers: headers(c) })
