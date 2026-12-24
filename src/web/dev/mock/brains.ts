// The providers. Signing in: the page "comes back" after 6 s; from another device, anything with a # (Claude) or a :// (ChatGPT) is right.
// Claude Code has an update waiting: it downloads for 4 s, is tested for 2, and works (POST /__mock/software/fail: it fails once).
import type { Hono } from 'hono'
import type { BrainLogin } from '../../../shared/api'
import type { AgentSoftware, AgentUpdates, BrainId, BrainStatus } from '../../../shared/types'
import { ACCOUNTS, newLogin } from '../mock-connect'
import { settingUp } from './computer'
import { appEvent, sleep } from './state'

const brains: BrainStatus[] = [
  {
    id: 'claude',
    name: 'Claude',
    state: 'ready',
    detail: null,
    account: ACCOUNTS.claude,
    models: [
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    ],
    defaultModel: 'claude-opus-5-5',
    software: software('Claude Code', '2.1.337', '2.1.357'),
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    state: 'signed_out',
    detail: 'ChatGPT’s sign-in stopped working. Sign in again to keep using it.',
    account: null,
    models: [
      { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
    ],
    defaultModel: 'gpt-6.3-astra',
    software: software('Codex', '0.180.0', null),
  },
]

function software(name: AgentSoftware['name'], version: string, update: string | null): AgentSoftware {
  return { name, version, update, phase: 'idle', progress: null, error: null, previous: null, checkedAt: new Date().toISOString() }
}
let schedule: AgentUpdates = 'manual'
let failNext = false

export const brainById = (id: string) => brains.find((b) => b.id === id)
/** sign-ins on the provider's page that nobody has finished yet */
const logins = new Map<BrainId, BrainLogin>()
/** every browser counts as another device (POST /__mock/elsewhere/on) */
let elsewhere = false

/** Claude is signed in inside the computer, ChatGPT without it; neither answers before it's there */
export const brainsNow = () => {
  const waiting = settingUp()
  return brains.map((b) => (waiting && (b.id === 'claude' || b.account) ? { ...b, state: 'waiting' as const, detail: 'The computer isn’t up yet.' } : b))
}

export function resetBrains(fresh: boolean) {
  logins.clear()
  Object.assign(brainById('claude')!, fresh ? { state: 'signed_out', detail: 'Connect Claude to use it.', account: null } : { state: 'ready', detail: null, account: ACCOUNTS.claude })
  Object.assign(brainById('chatgpt')!, { state: 'signed_out', detail: 'Connect ChatGPT to use it.', account: null })
}

const signedIn = (id: BrainId, account = ACCOUNTS[id]) => {
  logins.delete(id)
  Object.assign(brainById(id)!, { state: 'ready', detail: null, account })
  appEvent({ type: 'brains.changed' })
  return brainsNow().find((b) => b.id === id)
}

export function brainRoutes(app: Hono) {
  app.get('/api/brains', (c) => c.json(brainsNow()))
  const signIn = '/api/brains/:id{claude|chatgpt}'
  app.get(`${signIn}/login`, (c) => c.json(logins.get(c.req.param('id') as BrainId) ?? null))
  app.post(`${signIn}/login`, async (c) => {
    const id = c.req.param('id') as BrainId
    await sleep(700)
    let l = logins.get(id)
    if (!l) {
      l = newLogin(id, !elsewhere)
      logins.set(id, l)
      const mine = l
      if (l.returns)
        void sleep(6_000).then(async () => {
          if (logins.get(id) !== mine) return
          mine.state = 'finishing'
          appEvent({ type: 'brains.changed' })
          await sleep(1_500)
          if (logins.get(id) === mine) signedIn(id)
        })
    }
    return c.json(l)
  })
  app.post(`${signIn}/login/code`, async (c) => {
    const id = c.req.param('id') as BrainId
    const { code } = (await c.req.json()) as { code: string }
    await sleep(600)
    if (!code.includes(id === 'claude' ? '#' : '://')) return c.json({ error: 'That isn’t all of it. Copy it again.' }, 400)
    return c.json(signedIn(id))
  })
  app.delete(`${signIn}/login`, (c) => {
    logins.delete(c.req.param('id') as BrainId)
    return c.json({ ok: true })
  })
  app.post(`${signIn}/logout`, async (c) => {
    const b = brainById(c.req.param('id'))!
    await sleep(600)
    Object.assign(b, { state: 'signed_out', detail: `Connect ${b.name} to use it.`, account: null })
    appEvent({ type: 'brains.changed' })
    return c.json(b)
  })
  app.post('/api/brains/check', async (c) => {
    for (const b of brains) Object.assign(b.software!, { phase: 'checking', error: null })
    appEvent({ type: 'brains.changed' })
    await sleep(1_200)
    for (const b of brains) Object.assign(b.software!, { phase: 'idle', checkedAt: new Date().toISOString() })
    return c.json(brainsNow())
  })
  app.get('/api/brains/updates', (c) => c.json({ schedule }))
  app.put('/api/brains/updates', async (c) => {
    schedule = ((await c.req.json()) as { schedule: AgentUpdates }).schedule
    return c.json({ schedule })
  })
  app.post(`${signIn}/update`, async (c) => {
    const b = brainById(c.req.param('id'))!
    const sw = b.software!
    if (!sw.update) return c.json({ error: 'There’s no update.' }, 409)
    const to = sw.update
    Object.assign(sw, { phase: 'installing', progress: 'Downloading', error: null })
    const step = (patch: Partial<AgentSoftware>) => (Object.assign(sw, patch), appEvent({ type: 'brains.changed' }))
    void sleep(4_000).then(async () => {
      step({ progress: 'Testing' })
      await sleep(2_000)
      if (failNext) {
        failNext = false
        return step({ phase: 'failed', progress: null, error: 'The new version didn’t start.' })
      }
      step({ phase: 'idle', progress: null, previous: sw.version, version: to, update: null })
    })
    return c.json(b)
  })
  app.post(`${signIn}/rollback`, async (c) => {
    const b = brainById(c.req.param('id'))!
    const sw = b.software!
    await sleep(800)
    if (!sw.previous) return c.json({ error: 'There’s no previous version.' }, 409)
    // what it went back from is the update again, not a previous version (as the server says)
    Object.assign(sw, { version: sw.previous, previous: null, update: sw.version })
    appEvent({ type: 'brains.changed' })
    return c.json(b)
  })
  app.post('/__mock/software/fail', (c) => c.json({ failNext: (failNext = true) }))
  app.put('/api/brains/claude/key', async (c) => {
    const { key } = (await c.req.json()) as { key: string }
    await sleep(600)
    if (!key.startsWith('sk-')) return c.json({ error: 'Anthropic doesn’t know this key.' }, 400)
    return c.json(signedIn('claude', { kind: 'key', label: `API key ···${key.slice(-4)}`, plan: null, endsAt: null }))
  })
  app.post('/__mock/elsewhere/:on', (c) => {
    elsewhere = c.req.param('on') === 'on'
    logins.clear()
    return c.json({ elsewhere })
  })
}
