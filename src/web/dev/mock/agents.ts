// The assistants.
import type { Hono } from 'hono'
import type { AgentAvatarOption, CreateAgentInput, UpdateAgentInput } from '../../../shared/api'
import type { Agent } from '../../../shared/types'
import { brainById } from './brains'
import { settingUp } from './computer'
import { connectors } from './connectors'
import { matrixAccounts } from './matrix'
import { ago, appEvent, nid, sleep } from './state'
import { run, threads } from './threads'

const agentsSeed: Agent[] = [
  {
    id: 'a-juniper',
    slug: 'juniper',
    name: 'Juniper',
    avatar: null,
    description: 'Keeps the days on track: calendar, deadlines and follow-ups.',
    brain: 'claude',
    model: 'claude-opus-5-5',
    effort: 'medium',
    approvals: 'smart',
    connectors: ['mail', 'calendar', 'beeper', 'drive', 'c-notes'],
    mainThreadId: 't-juniper',
    createdAt: ago(60 * 24 * 3),
    ringtone: null,
    previousSlugs: [],
  },
  {
    id: 'a-otto',
    slug: 'otto',
    name: 'Otto',
    avatar: null,
    description: 'Points out what needs attention and drafts the replies.',
    brain: 'claude',
    model: 'claude-sonnet-5-5',
    effort: 'low',
    approvals: 'smart',
    connectors: ['mail', 'beeper'],
    mainThreadId: 't-otto',
    createdAt: ago(60 * 24 * 3),
    ringtone: null,
    previousSlugs: [],
  },
  {
    id: 'a-wren',
    slug: 'wren',
    name: 'Wren',
    avatar: null,
    description: 'Looks things up properly and gives a clear recommendation.',
    brain: 'claude',
    model: 'claude-opus-5-5',
    effort: 'high',
    approvals: 'always',
    connectors: ['mail', 'calendar', 'drive'],
    mainThreadId: 't-wren',
    createdAt: ago(60 * 24 * 2),
    ringtone: null,
    previousSlugs: [],
  },
]

const instructionsOf: Record<string, string> = {
  'a-juniper': `You're my personal assistant. Warm, direct and brief: write like a thoughtful person, not a bot.

- Answer first. Add the one detail that saves a follow-up, nothing more.
- Just do reversible things. When something is truly ambiguous, ask one clear question.
- Say what you found or did, never how you did it.

## Things you look after
- The calendar: keep it honest, flag conflicts the day before.
- Bills and invoices: file them in Drive under Finance/<year>.
- Follow-ups: if someone owes me an answer for 3 days, nudge once.`,
  'a-otto': 'Keep my mail and chats manageable.',
  'a-wren': 'Look things up properly and give me a clear recommendation.',
}

export let agents: Agent[] = []
/** pictures each assistant has had, newest first */
let avatarHistory = new Map<string, AgentAvatarOption[]>()

export function resetAgents(fresh: boolean) {
  agents = fresh ? [] : structuredClone(agentsSeed)
  avatarHistory = new Map()
}

export const agentById = (id: string) => agents.find((a) => a.id === id)

const slugify = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'assistant'

/** Two can have the same name: the second one's slug gets a number. */
function freeSlug(name: string, id?: string) {
  let slug = slugify(name)
  for (let i = 2; agents.some((x) => x.id !== id && x.slug === slug); i++) slug = `${slugify(name)}-${i}`
  return slug
}

/** The slug follows the name; the old one keeps working (previousSlugs). */
function rename(a: Agent, name: string) {
  a.name = name
  const slug = freeSlug(name, a.id)
  if (slug !== a.slug) {
    if (!a.previousSlugs.includes(a.slug)) a.previousSlugs = [...a.previousSlugs, a.slug]
    a.slug = slug
  }
}

function avatarOptions(agentId: string): AgentAvatarOption[] {
  const a = agentById(agentId)
  return (avatarHistory.get(agentId) ?? []).map((o) => ({ ...o, current: o.url === a?.avatar }))
}

function setAvatar(a: Agent, value: string | null) {
  if (value && !avatarHistory.get(a.id)?.some((o) => o.url === value)) {
    // an upload (data: URL; the real server stores it under /avatars/): keep it in the history
    const list = avatarHistory.get(a.id) ?? []
    const option: AgentAvatarOption = { url: value, current: true, createdAt: new Date().toISOString() }
    avatarHistory.set(a.id, [option, ...list].slice(0, 12))
  }
  a.avatar = value
}

const detail = (a: Agent) => {
  const m = matrixAccounts.find((x) => x.agentId === a.id)
  return {
    agent: a,
    instructions: instructionsOf[a.id] ?? '',
    matrix: m
      ? {
          botUserId: m.userId,
          roomId: '!abc:example.org',
          state: m.state,
          detail: m.detail,
        }
      : null,
  }
}

export function agentRoutes(app: Hono) {
  app.get('/api/agents', (c) => c.json(agents))
  app.post('/api/agents', async (c) => {
    const input = (await c.req.json()) as CreateAgentInput
    if (!input.name?.trim()) return c.json({ error: 'Give them a name.' }, 400)
    const agent: Agent = {
      id: nid('a-'),
      slug: freeSlug(input.name),
      name: input.name.trim(),
      avatar: input.avatar ?? null,
      description: input.description,
      brain: input.brain,
      model: input.model ?? brainById(input.brain)!.defaultModel,
      effort: input.effort ?? 'medium',
      approvals: input.approvals ?? 'smart',
      connectors: input.connectors ?? connectors.filter((x) => x.state === 'ready').map((x) => x.id),
      mainThreadId: nid('t-'),
      createdAt: new Date().toISOString(),
      ringtone: null,
      previousSlugs: [],
    }
    instructionsOf[agent.id] = input.instructions || instructionsOf['a-juniper']
    agents.push(agent)
    await new Promise((r) => setTimeout(r, 700))
    appEvent({ type: 'agents.changed' })
    // it writes first
    if (input.hello)
      void (async () => {
        // once its brain is there
        while (settingUp()) await sleep(500)
        await run(agent.mainThreadId, agent, null)
      })()
    return c.json(agent)
  })
  app.patch('/api/agents', async (c) => {
    const { order } = (await c.req.json()) as { order: string[] }
    agents = agents.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    appEvent({ type: 'agents.changed' })
    return c.json(agents)
  })
  app.get('/api/agents/:id', (c) => {
    const a = agentById(c.req.param('id'))
    return a ? c.json(detail(a)) : c.json({ error: 'No such assistant.' }, 404)
  })
  app.patch('/api/agents/:id', async (c) => {
    const a = agentById(c.req.param('id'))
    if (!a) return c.json({ error: 'No such assistant.' }, 404)
    const input = (await c.req.json()) as UpdateAgentInput
    const { instructions, matrixBotId, name, avatar, ...rest } = input
    if (name !== undefined && !name.trim()) return c.json({ error: 'Give your assistant a name.' }, 400)
    if (matrixBotId) {
      const m = matrixAccounts.find((x) => x.id === matrixBotId)
      if (!m) return c.json({ error: 'No such Matrix account.' }, 404)
      if (m.agentId && m.agentId !== a.id) return c.json({ error: `${m.inUseBy ?? 'Another assistant'} already uses that Matrix account.` }, 409)
    }
    Object.assign(a, rest)
    if (name !== undefined) rename(a, name.trim())
    if (avatar !== undefined) setAvatar(a, avatar)
    if (instructions !== undefined) instructionsOf[a.id] = instructions
    if (matrixBotId !== undefined) {
      for (const m of matrixAccounts) if (m.agentId === a.id) m.agentId = null
      const m = matrixBotId ? matrixAccounts.find((x) => x.id === matrixBotId) : null
      if (m) m.agentId = a.id
    }
    appEvent({ type: 'agents.changed' })
    return c.json(detail(a))
  })
  app.delete('/api/agents/:id', (c) => {
    const id = c.req.param('id')
    const a = agentById(id)
    if (a) threads.get(a.mainThreadId)?.running?.abort()
    agents = agents.filter((x) => x.id !== id)
    for (const m of matrixAccounts) if (m.agentId === id) m.agentId = null
    appEvent({ type: 'agents.changed' })
    return c.json({ ok: true })
  })
  app.get('/api/agents/:id/avatars', (c) => c.json(avatarOptions(c.req.param('id'))))
}
