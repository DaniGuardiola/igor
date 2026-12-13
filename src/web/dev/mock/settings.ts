// The owner, igor itself, and its address on the web.
import type { Hono } from 'hono'
import { API, PHONE_HEADER, type ChangedMeanwhile, type OwnerProfileInput } from '../../../shared/api'
import type { CommandStatus, OwnerProfile, Phone, RemoteAccess, ServiceStatus, SetupState } from '../../../shared/types'
import { mockPid } from '../mock-backups'
import { agents } from './agents'
import { brainsNow } from './brains'
import { listConnectors } from './connectors'
import { memory, note } from './memory'
import { appEvent, PORT, SPEED } from './state'
import { threads } from './threads'

export const ABOUT = '# About Sam\n\nLives in Lisbon. Prefers short, lowercase messages.\n'
/** The mock owner once onboarding has run ("normal" scenario). */
const ownerSeed: OwnerProfile = {
  name: 'Sam',
  timezone: 'Europe/Lisbon',
  about: ABOUT,
  matrixUserId: '@sam:matrix.org',
  showsWork: false,
}
/** the owner's zone until they pick one */
const ownerTz = Intl.DateTimeFormat().resolvedOptions().timeZone

let owner: OwnerProfile | null = null
/** The owner with `about` read from shared/USER.md, which memory edits can change too. */
export const profile = (): OwnerProfile | null => (owner ? { ...owner, about: memory.get('shared/USER.md')?.content.trim() ?? '' } : null)
export function setMatrixId(matrixUserId: string) {
  owner = { name: '', timezone: ownerTz, about: '', showsWork: false, ...owner, matrixUserId }
}

export function resetSettings(fresh: boolean) {
  owner = fresh ? null : { ...ownerSeed }
  phones = fresh ? [] : phonesSeed()
}

const phonesSeed = (): Phone[] => [
  { id: 'pixel', name: 'Pixel 8', seenAt: new Date().toISOString(), here: !!process.env.MOCK_AWAY },
  { id: 'galaxy', name: 'Galaxy S24', seenAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), here: false },
]
let phones: Phone[] = []
export const isPhone = (id: string) => phones.some((p) => p.id === id)

const OFF: RemoteAccess = { publicUrl: '', teamDomain: '', aud: '', viewAud: '', viewUrl: '' }
let remote = OFF
let startsAtLogin = true
let command: CommandStatus = { path: null, target: '/opt/homebrew/bin/igor', pathHint: null }
/** MOCK_AWAY=1: as if looked at from a phone */
const serviceStatus = (): ServiceStatus => {
  const working = [...threads.values()].some((t) => t.running)
  return {
    version: '0.1.0',
    api: API,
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
    pushKey: 'BNbxGYNMhEIi9zrneh7mqV4oUanjLUK3m-mYZBc62frMKrEoMk88r3Lk596T0ck9xlT-aok0fO1KXBLV4-XqxYM',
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
  app.post('/api/service/sign-in-link', (c) => c.json({ url: `${serviceStatus().address}/?code=mock` }))
  app.post('/api/service/stop', (c) => c.json({ ok: true }))
  app.get('/api/service/command', (c) => c.json(command))
  app.post('/api/service/command', (c) => c.json((command = { ...command, path: command.target })))
  app.get('/api/phones', (c) => c.json(phones.map((p) => ({ ...p, here: p.here || p.id === c.req.header(PHONE_HEADER) }))))
  app.post('/api/phones', async (c) => {
    const { name } = (await c.req.json()) as { name: string }
    const phone: Phone = { id: crypto.randomUUID(), name, seenAt: new Date().toISOString(), here: false }
    phones = [...phones, phone]
    appEvent({ type: 'phones.changed' })
    return c.json({ id: phone.id }, 201)
  })
  app.put('/api/phones/:id/push', (c) => c.json({ ok: true }))
  app.delete('/api/phones/:id', async (c) => {
    await new Promise((r) => setTimeout(r, 300 * SPEED))
    phones = phones.filter((p) => p.id !== c.req.param('id'))
    appEvent({ type: 'phones.changed' })
    return c.json({ ok: true })
  })
  app.get('/api/web-access', (c) => c.json({ remote, lastVisitAt: null }))
  app.put('/api/web-access', async (c) => {
    const input = (await c.req.json()) as RemoteAccess
    const some = Object.values(input).some(Boolean)
    if (some && !(input.publicUrl && input.teamDomain && input.aud)) return c.json({ error: 'Still missing: the audience tag. Without Cloudflare Access igor lets nobody in from outside.' }, 400)
    remote = some ? input : OFF
    return c.json({ remote, lastVisitAt: null })
  })
  /** An address with “nobody” in it doesn't answer, and one with “tag” doesn't say whose it is; a screen's with “slow” is looked at again and doesn't answer then. */
  app.post('/api/web-access/look', async (c) => {
    const { publicUrl, aud, viewUrl } = (await c.req.json()) as Omit<RemoteAccess, 'teamDomain' | 'viewAud'>
    await new Promise((r) => setTimeout(r, 700 * SPEED))
    const whole = (text: string) => (text ? `https://${text.trim().replace(/^https?:\/\//, '')}` : '')
    for (const url of [publicUrl, viewUrl].filter(Boolean).map(whole)) {
      if (!url.includes('.')) return c.json({ error: 'igor’s address has to be a name on the internet, like igor.example.com.' }, 400)
      if (url.includes('nobody')) return c.json({ error: `${new URL(url).hostname} doesn’t answer. Is the name set up for your tunnel in Cloudflare? A new one takes a few minutes.` }, 400)
    }
    if (aud && !/^[0-9a-f]{64}$/.test(aud))
      return c.json({ error: 'The audience tag is 64 letters and digits. Copy it from the Access application, where it is called Application Audience (AUD) Tag.' }, 400)
    return c.json({
      publicUrl: whole(publicUrl),
      teamDomain: 'https://sam.cloudflareaccess.com',
      aud: aud || (publicUrl.includes('tag') ? '' : 'ab'.repeat(32)),
      viewAud: '',
      viewUrl: whole(viewUrl),
    } satisfies RemoteAccess)
  })
  app.post('/api/web-access/check', async (c) => {
    await new Promise((r) => setTimeout(r, 900 * SPEED))
    return c.json([
      { ok: true, text: `igor is at ${new URL(remote.publicUrl).hostname}, behind your Cloudflare sign-in.` },
      ...(remote.viewUrl.includes('slow')
        ? [{ ok: false, text: `${new URL(remote.viewUrl).hostname} doesn’t answer. Is the name set up for your tunnel in Cloudflare? A new one takes a few minutes.` }]
        : []),
    ])
  })
  app.get('/api/setup', (c) => c.json({ hasAgents: agents.length > 0, owner: profile(), brains: brainsNow(), connectors: listConnectors() } satisfies SetupState))
  app.get('/api/timezones', (c) => c.json(Intl.supportedValuesOf('timeZone')))
  app.get('/api/profile', (c) => c.json(profile()))
  app.put('/api/profile', async (c) => {
    const input = (await c.req.json()) as OwnerProfileInput
    const name = input.name?.trim()
    if (!name) return c.json({ error: 'Tell us what to call you.' }, 400)
    const about = memory.get('shared/USER.md')?.content.trim() ?? ''
    if (input.aboutWas !== undefined && input.about !== undefined && input.aboutWas.trim() !== about)
      return c.json({ error: 'Somebody changed this meanwhile.', content: about } satisfies ChangedMeanwhile, 409)
    owner = {
      name,
      timezone: input.timezone ?? owner?.timezone ?? ownerTz,
      about: (input.about ?? about).trim(),
      matrixUserId: input.matrixUserId === undefined ? (owner?.matrixUserId ?? null) : input.matrixUserId || null,
      showsWork: input.showsWork ?? !!owner?.showsWork,
    }
    appEvent({ type: 'profile.changed' })
    // about lives in shared/USER.md, like the real server
    memory.set('shared/USER.md', note('shared/USER.md', owner.about))
    return c.json(owner)
  })
  app.get('/api/voice-notes', (c) => c.json({ isSetUp: !!voiceKey }))
  app.put('/api/voice-notes', async (c) => {
    const { key } = (await c.req.json()) as { key: string }
    await new Promise((r) => setTimeout(r, 500 * SPEED))
    if (key && !key.startsWith('gsk_')) return c.json({ error: 'Groq doesn’t accept this key. Copy it again, or make a new one.' }, 400)
    voiceKey = key
    return c.json({ isSetUp: !!voiceKey })
  })
}
