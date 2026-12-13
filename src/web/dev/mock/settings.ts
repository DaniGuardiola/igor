// The owner, igor itself, and its address on the web.
import type { Hono } from 'hono'
import type { ChangedMeanwhile, OwnerProfileInput } from '../../../shared/api'
import type { CommandStatus, OwnerProfile, RemoteAccess, ServiceStatus, SetupState } from '../../../shared/types'
import { mockPid } from '../mock-backups'
import { agents } from './agents'
import { brainsNow } from './brains'
import { listConnectors } from './connectors'
import { memory } from './memory'
import { PORT, SPEED } from './state'
import { threads } from './threads'

export const ABOUT = '# About Sam\n\nLives in Lisbon. Prefers short, lowercase messages.\n'
/** The mock owner once onboarding has run ("normal" scenario). */
const ownerSeed: OwnerProfile = {
  name: 'Sam',
  timezone: 'Europe/Lisbon',
  about: ABOUT,
  matrixUserId: '@sam:matrix.org',
}
/** the owner's zone until they pick one */
const ownerTz = Intl.DateTimeFormat().resolvedOptions().timeZone

let owner: OwnerProfile | null = null
/** The owner with `about` read from shared/USER.md, which memory edits can change too. */
export const profile = (): OwnerProfile | null => (owner ? { ...owner, about: memory.get('shared/USER.md')?.content ?? '' } : null)
export function setMatrixId(matrixUserId: string) {
  owner = { name: '', timezone: ownerTz, about: '', ...owner, matrixUserId }
}

export function resetSettings(fresh: boolean) {
  owner = fresh ? null : { ...ownerSeed }
}

const OFF: RemoteAccess = { publicUrl: '', teamDomain: '', aud: '', viewUrl: '' }
let remote = OFF
let startsAtLogin = true
let command: CommandStatus = { path: null, target: '/opt/homebrew/bin/igor', pathHint: null }
/** MOCK_AWAY=1: as if looked at from a phone */
const serviceStatus = (): ServiceStatus => {
  const working = [...threads.values()].some((t) => t.running)
  return {
    version: '0.1.0',
    build: 12,
    install: 'app',
    pid: mockPid,
    background: true,
    startsAtLogin,
    machine: { name: 'Sam’s MacBook Air', os: 'mac', here: !process.env.MOCK_AWAY },
    address: `http://localhost:${PORT}`,
    publicUrl: remote.publicUrl || null,
    viewUrl: '/computer/',
    working,
    busy: working ? 'an assistant is working' : null,
    setUp: agents.length > 0,
  }
}
let voiceKey = ''

export function settingsRoutes(app: Hono) {
  app.get('/api/service', (c) => c.json(serviceStatus()))
  app.patch('/api/service', async (c) => {
    startsAtLogin = ((await c.req.json()) as { startsAtLogin: boolean }).startsAtLogin
    return c.json(serviceStatus())
  })
  app.post('/api/service/open-browser', (c) => c.json({ ok: true }))
  app.get('/api/service/command', (c) => c.json(command))
  app.post('/api/service/command', (c) => c.json((command = { ...command, path: command.target })))
  app.get('/api/web-access', (c) => c.json({ remote, lastVisitAt: null }))
  app.put('/api/web-access', async (c) => {
    const input = (await c.req.json()) as RemoteAccess
    const some = Object.values(input).some(Boolean)
    if (some && !(input.publicUrl && input.teamDomain && input.aud)) return c.json({ error: 'Still missing: the audience tag. Without Cloudflare Access igor lets nobody in from outside.' }, 400)
    remote = some ? input : OFF
    return c.json({ remote, lastVisitAt: null })
  })
  app.post('/api/web-access/check', async (c) => {
    await new Promise((r) => setTimeout(r, 900 * SPEED))
    return c.json([
      { ok: true, text: `igor is at ${new URL(remote.publicUrl).hostname}, behind your Cloudflare sign-in.` },
      ...(remote.viewUrl ? [{ ok: false, text: `${new URL(remote.viewUrl).hostname} doesn't answer. Is the name set up for your tunnel in Cloudflare? A new one takes a few minutes.` }] : []),
    ])
  })
  app.get('/api/setup', (c) => c.json({ hasAgents: agents.length > 0, owner: profile(), brains: brainsNow(), connectors: listConnectors() } satisfies SetupState))
  app.get('/api/profile', (c) => c.json(profile()))
  app.put('/api/profile', async (c) => {
    const input = (await c.req.json()) as OwnerProfileInput
    const name = input.name?.trim()
    if (!name) return c.json({ error: 'Tell us what to call you.' }, 400)
    const about = memory.get('shared/USER.md')?.content ?? ''
    if (input.aboutWas !== undefined && input.about !== undefined && input.aboutWas !== about)
      return c.json({ error: 'Somebody changed this meanwhile.', content: about } satisfies ChangedMeanwhile, 409)
    owner = {
      name,
      timezone: input.timezone ?? owner?.timezone ?? ownerTz,
      about: input.about ?? owner?.about ?? '',
      matrixUserId: input.matrixUserId === undefined ? (owner?.matrixUserId ?? null) : input.matrixUserId || null,
    }
    // about lives in shared/USER.md, like the real server
    const file = { path: 'shared/USER.md', scope: 'shared' as const, title: `About ${name}`, size: owner.about.length, updatedAt: new Date().toISOString() }
    memory.set(file.path, { file, content: owner.about })
    return c.json(owner)
  })
  app.get('/api/voice-notes', (c) => c.json({ isSetUp: !!voiceKey }))
  app.put('/api/voice-notes', async (c) => {
    const { key } = (await c.req.json()) as { key: string }
    await new Promise((r) => setTimeout(r, 500 * SPEED))
    if (key && !key.startsWith('gsk_')) return c.json({ error: "Groq doesn't accept this key. Copy it again, or make a new one." }, 400)
    voiceKey = key
    return c.json({ isSetUp: !!voiceKey })
  })
}
