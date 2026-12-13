// The one place where a request leaves for igor: where to, what lets this client in, and what it means when that doesn't any more.
import { setConnection } from './connection'
import { host } from './host'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** the answer, when it was JSON */
    readonly body?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export const unreachable = () => new ApiError('Can’t reach igor', 0)
/** It isn't that igor said no: it said nothing, or not in time, or the sign-in in front of it answered. */
export const isUnreachable = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 408 || e.status === 401)

/** Rejects when nothing answers, and when it isn't igor that does. */
export async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(host.address + path, {
    ...init,
    // what lets this client in goes to igor, and never where a redirect leads
    redirect: 'error',
    credentials: host.address ? 'omit' : 'same-origin',
    // asked like this, Cloudflare Access answers 401 and doesn't lead to its sign-in page
    headers: { 'x-requested-with': 'XMLHttpRequest', ...host.headers(), ...init.headers },
  })
  if (res.status !== 401) return res
  const { code } = (await res.json().catch(() => ({}))) as { code?: string }
  if (code === 'removed') host.removed()
  // igor lets nobody in while it can't reach Cloudflare either
  if (code) throw unreachable()
  setConnection('signed-out')
  throw new ApiError('You’re signed out.', 401)
}
