// A Matrix bot that no agent uses gets a neutral face: its display name becomes its plain account
// name, its avatar is cleared, it leaves every room it is in and forgets its direct chats. Otherwise a
// detached bot (one whose agent was deleted, or one carried over with its account) would keep an
// earlier assistant's name, picture and rooms in the owner's Matrix app.
//
// Plain client-server HTTP with the bot's token: no sync and no crypto store, so it never competes
// with a running channel (MatrixService only calls it, serialized, for bots that aren't running).
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { MatrixChannelConfig } from './store'

type Fetch = typeof fetch

const TIMEOUT_MS = 15_000

/** "@assistant-1:example.org" → "assistant-1" */
export function localpart(userId: string): string {
  return userId.replace(/^@/, '').replace(/:.*$/, '')
}

export async function retireBot(config: MatrixChannelConfig, fetchImpl: Fetch = fetch): Promise<{ left: number }> {
  const token = (await readFile(path.join(config.dataDir, 'token'), 'utf8')).trim()
  if (!token) throw new Error('no Matrix token')
  const server = config.homeserver.replace(/\/+$/, '')
  const user = encodeURIComponent(config.botUserId)
  const call = async (method: 'GET' | 'PUT' | 'POST', p: string, body?: unknown) => {
    const res = await fetchImpl(`${server}/_matrix/client/v3${p}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`${method} ${p.split('?')[0]} failed (${res.status})`)
    return res.json().catch(() => ({})) as Promise<any>
  }

  await call('PUT', `/profile/${user}/displayname`, { displayname: localpart(config.botUserId) })
  await call('PUT', `/profile/${user}/avatar_url`, { avatar_url: '' })
  await call('PUT', `/user/${user}/account_data/m.direct`, {})
  const joined: string[] = (await call('GET', '/joined_rooms')).joined_rooms ?? []
  let left = 0
  for (const room of joined) {
    await call('POST', `/rooms/${encodeURIComponent(room)}/leave`, {})
    left++
  }
  return { left }
}
