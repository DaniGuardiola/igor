// Connectors and plugins, and what the server would do with them. POST:
//   /__mock/plugins/update: Tides is connected, and waits for a yes to do more (a second time there's a newer one)
//   /__mock/plugins/pulled: Rides is connected, and was stopped
//   /__mock/plugins/many?n=500: made-up ones among the rest (n=0: gone)
import fs from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import { toolWords } from '../../../shared/tool-labels'
import { npmPackage } from '../../../shared/npm'
import type { ConnectorDetail, ConnectorInfo, ConnectorTestResult, ConnectorTool, CustomTransport, FlowStep, PluginInfo, ToolPolicy } from '../../../shared/types'
import { answerSchema, begin, flows, LINKS, running, stop } from '../mock-connect'
import { agents } from './agents'
import { appEvent, sleep } from './state'

const tool = (name: string, label: string, effect: ConnectorTool['effect'], description: string, policy: ConnectorTool['policy'] = 'default'): ConnectorTool => ({
  name,
  label,
  effect,
  description,
  policy,
})

/** nothing that only some plugins have */
const NOTHING_NEW = { by: null, source: null, version: null, unofficial: false, try: null, update: null, hosts: [] }

/** Every connector with the details its page shows. The list endpoint strips the extra fields. */
const seed: ConnectorDetail[] = [
  {
    id: 'email',
    name: 'Email',
    description: 'Gmail, iCloud, Yahoo or any other mailbox.',
    icon: '/api/connectors/email/icon',
    state: 'disabled',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 0,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [
      tool('email_search', 'Search', 'read', 'Find emails by sender, subject, words or dates.'),
      tool('email_read', 'Read', 'read', 'Open an email or its whole conversation.'),
      tool('email_send', 'Send', 'external', 'Write and send a new email.'),
      tool('email_trash', 'Trash', 'write', 'Move emails to the trash.'),
    ],
  },
  {
    id: 'mail',
    name: 'Proton Mail',
    description: 'Proton Mail, through its Bridge app.',
    icon: '/api/connectors/mail/icon',
    state: 'ready',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 9,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [
      tool('mail_query', 'Search mail', 'read', 'Search your mailboxes by sender, subject, words, labels or dates. Returns the newest matches first with a short preview of each.'),
      tool('mail_read_thread', 'Read a conversation', 'read', 'Open a whole thread with every message, including who was on copy and which attachments came with it.'),
      tool('mail_list_folders', 'List folders and labels', 'read', 'See the folders and labels in your account.'),
      tool('mail_download_attachment', 'Save an attachment', 'read', 'Download an attachment so assistants can read it or file it in Drive.'),
      tool('mail_send', 'Send email', 'external', 'Write and send a new email from your address. Plain text or simple formatting; can attach files assistants already have.'),
      tool('mail_reply', 'Reply', 'external', 'Reply to a message in its thread, keeping the subject and quoting what came before.', 'ask'),
      tool('mail_label', 'Label mail', 'write', 'Add or remove labels on messages.'),
      tool('mail_archive', 'Archive', 'write', 'Move messages out of the inbox into the archive.', 'allow'),
      tool('mail_delete', 'Delete mail', 'destructive', 'Move messages to the trash. Trash is emptied by Proton after 30 days.', 'off'),
    ],
  },
  {
    id: 'calendar',
    name: 'Proton Calendar',
    description: 'Events and invitations in Proton Calendar.',
    icon: '/api/connectors/calendar/icon',
    state: 'ready',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 6,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [
      tool('calendar_list', 'List calendars', 'read', 'See which calendars you have.'),
      tool('calendar_search', 'Find events', 'read', 'Look up events in a date range or by title.'),
      tool('calendar_free_busy', 'Check availability', 'read', 'Find free time between events.'),
      tool('calendar_create', 'Add an event', 'write', 'Create an event, with guests if you ask for them.'),
      tool('calendar_update', 'Move or edit an event', 'write', 'Change the time, place or notes of an event.'),
      tool('calendar_delete', 'Cancel an event', 'destructive', 'Delete an event. Guests get a cancellation.'),
    ],
  },
  {
    id: 'beeper',
    name: 'Beeper',
    description: 'WhatsApp, Signal, Telegram and more.',
    icon: '/api/connectors/beeper/icon',
    state: 'ready',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 7,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [
      tool('beeper_list_chats', 'List chats', 'read', 'See recent chats across every network.'),
      tool('beeper_read_chat', 'Read a chat', 'read', 'Read the latest messages in a chat.'),
      tool('beeper_search', 'Search messages', 'read', 'Find messages by words or person.'),
      tool('beeper_download', 'Save a photo or file', 'read', 'Download media someone sent.'),
      tool('beeper_send', 'Send a message', 'external', 'Send a message in a chat as you.', 'ask'),
      tool('beeper_react', 'React to a message', 'external', 'Add an emoji reaction.'),
      tool('beeper_mark_read', 'Mark as read', 'write', 'Mark a chat as read.', 'allow'),
    ],
  },
  {
    id: 'drive',
    name: 'Proton Drive',
    description: 'Files and folders in Proton Drive.',
    icon: '/api/connectors/drive/icon',
    state: 'ready',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 5,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [
      tool('drive_search', 'Search files', 'read', 'Find files and folders by name.'),
      tool('drive_download', 'Download a file', 'read', 'Fetch a file so assistants can read it.'),
      tool('drive_upload', 'Upload a file', 'write', 'Save a file into a folder.'),
      tool('drive_move', 'Move a file', 'write', 'File something into another folder.'),
      tool('drive_trash', 'Move to trash', 'destructive', 'Put a file in the trash.'),
    ],
  },
  {
    id: 'pass',
    name: 'Proton Pass',
    description: 'Logins, passwords and 2FA codes.',
    icon: '/api/connectors/pass/icon',
    state: 'needs_setup',
    stateDetail: 'Proton Pass is signed out.',
    ...NOTHING_NEW,
    toolCount: 0,
    custom: false,
    toolsKnown: false,
    transport: null,
    tools: [],
  },
  {
    id: 'bank',
    name: 'Banks',
    description: 'Balances and transactions, to look at only.',
    icon: '/api/connectors/bank/icon',
    state: 'ready',
    stateDetail: 'Access to Example Bank ends on 18 December',
    ...NOTHING_NEW,
    toolCount: 0,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [
      tool('bank_accounts', 'List accounts', 'read', 'See your connected accounts and their balances.'),
      tool('bank_transactions', 'Look at transactions', 'read', 'Read transactions for an account and date range.'),
      tool('bank_transfer_draft', 'Prepare a transfer', 'money', 'Prepare a transfer for you to confirm in your bank app.', 'ask'),
    ],
  },
  {
    id: 'findhub',
    name: 'Find Hub',
    description: 'Google’s tracker tags: find them, ring them.',
    icon: '/api/connectors/findhub/icon',
    state: 'disabled',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 0,
    custom: false,
    toolsKnown: true,
    transport: null,
    tools: [tool('findhub_locate', 'Locate a device', 'read', 'See where a phone, tablet or tag was last seen.'), tool('findhub_ring', 'Ring a device', 'external', 'Make a device play a sound.')],
  },
  {
    id: 'c-notes',
    name: 'Notes',
    description: 'Search and edit the Markdown notes in my Documents folder.',
    icon: null,
    state: 'ready',
    stateDetail: null,
    ...NOTHING_NEW,
    toolCount: 5,
    custom: true,
    toolsKnown: true,
    transport: { kind: 'command', command: 'npx', args: ['-y', '@acme/notes-mcp', '--root', '/Users/sam/Documents/My Notes'], env: { NOTES_TOKEN: null } },
    tools: [
      tool(
        'search_notes',
        'Search notes',
        'read',
        'Full-text search across every note. Supports quoted phrases, tag:filters and folder:filters; results include the matching lines with a little context around them so you can tell which note is which without opening it.',
      ),
      tool('read_note', 'Read note', 'read', 'Return the full Markdown of one note.'),
      tool('create_note', 'Create note', 'write', 'Create a new note in a folder.'),
      tool('update_note', 'Update note', 'write', 'Replace or append to the contents of a note.', 'allow'),
      tool('delete_note', 'Delete note', 'destructive', 'Delete a note for good.', 'ask'),
    ],
  },
]

/** Values the mock "server" keeps but never sends (secrets of custom connectors). Never real. */
const customSecrets: Record<string, Record<string, string>> = {
  'c-notes': { NOTES_TOKEN: 'mock-token' },
}

function toInfo(d: ConnectorDetail): ConnectorInfo {
  const { tools: _t, toolsKnown: _k, transport: _tr, hosts: _h, ...info } = d
  return info
}

export let connectors: ConnectorDetail[] = []

export function resetConnectors(fresh: boolean) {
  for (const f of running.values()) f.stop()
  running.clear()
  many = 0
  connectors = structuredClone([...seed, ...STORE]).map((c) =>
    c.custom
      ? c
      : {
          ...c,
          link: {
            ...(c.state === 'disabled' ? { via: LINKS[c.id]!.via, account: null, extra: null } : LINKS[c.id]!),
            fix: c.state === 'needs_setup' ? { kind: 'connect', label: 'Sign in again' } : c.id === 'bank' ? { kind: 'connect', label: 'Renew' } : null,
            again: c.id === 'bank' ? 'Add, renew or remove a bank' : 'Use another account',
            step: null,
          },
        },
  )
  if (fresh) connectors = connectors.filter((x) => !x.custom && x.id !== 'bank' && x.id !== 'findhub')
  if (fresh) for (const x of connectors) Object.assign(x, { state: 'disabled', stateDetail: null, link: { ...x.link, account: null, extra: null, fix: null } })
}

const connectorById = (id: string) => connectors.find((k) => k.id === id) ?? madeUp().find((k) => k.id === id)
/** what the owner has: their own, and what's connected or being connected */
const had = (c: ConnectorDetail) => c.custom || c.state !== 'disabled' || !!c.link?.step
export const listConnectors = () => connectors.filter(had).map(toInfo)

const CATEGORY: Record<string, string> = {
  email: 'mail',
  mail: 'mail',
  calendar: 'calendar',
  beeper: 'chat',
  drive: 'files',
  pass: 'passwords',
  bank: 'money',
  findhub: 'home',
  linear: 'work',
  weather: 'home',
  tides: 'home',
  rides: 'travel',
}

/** the ones from the index, not connected */
const offer = (id: string, name: string, description: string, more: Partial<ConnectorDetail> = {}): ConnectorDetail => ({
  id,
  name,
  description,
  icon: `/api/connectors/${id}/icon`,
  state: 'disabled',
  stateDetail: null,
  ...NOTHING_NEW,
  version: '1.0.0',
  source: `https://github.com/acme/${id}`,
  toolCount: more.tools?.length ?? 0,
  custom: false,
  toolsKnown: !!more.tools?.length,
  transport: null,
  tools: [],
  ...more,
})
const STORE: ConnectorDetail[] = [
  offer('linear', 'Linear', 'Issues, projects and documents.', {
    tools: [
      tool('linear_search_issues', 'Search issues', 'read', 'Find issues by words, team or state.'),
      tool('linear_create_issue', 'Create issue', 'write', 'Add an issue to a team.'),
      tool('linear_create_comment', 'Comment', 'external', 'Comment on an issue as you.'),
    ],
  }),
  offer('weather', 'Weather', 'The weather at home, or anywhere else.', {
    hosts: ['api.open-meteo.com', 'geocoding-api.open-meteo.com'],
    tools: [tool('weather_forecast', 'Forecast', 'read', 'Today and the next days, at home or in another place.')],
  }),
  offer('rides', 'Rides', 'What a trip across town costs, and how long it takes.', {
    by: 'acme',
    unofficial: true,
    hosts: ['rides.example.com'],
    tools: [tool('rides_price', 'Price', 'read', 'What a ride costs right now.'), tool('rides_book', 'Book a ride', 'money', 'Order a ride to where you are.')],
  }),
  offer('tides', 'Tides', 'High and low water on any coast.', {
    by: 'acme',
    hosts: ['api.example.com'],
    tools: [tool('tides_high_tide', 'High tide', 'read', 'When the water is high today.'), tool('tides_save_place', 'Save place', 'write', 'Remember a coast.')],
  }),
]
/** how many made-up ones there are */
let many = 0
const WORDS = ['Harbor', 'Lantern', 'Ledger', 'Meadow', 'Orbit', 'Parcel', 'Quill', 'Ribbon', 'Signal', 'Thimble']
const madeUp = () =>
  Array.from({ length: many }, (_, i) =>
    offer(`made-up-${i}`, `${WORDS[i % 10]} ${WORDS[Math.floor(i / 10) % 10]} ${i}`, `What ${WORDS[(i * 7) % 10]!.toLowerCase()}s are up to, number ${i}.`, i % 3 ? { by: `maker-${i % 17}` } : {}),
  )

const plugins = (): PluginInfo[] =>
  [...connectors, ...madeUp()]
    .filter((c) => !had(c))
    .map((c) => ({ id: c.id, name: c.name, description: c.description, icon: c.icon!, category: CATEGORY[c.id] ?? 'other', by: c.by, unofficial: c.unofficial }))
    .sort((a, b) => Number(!!a.by) - Number(!!b.by))

function icon(id: string): string | null {
  const file = path.resolve(import.meta.dirname, `../../../../plugins/${id}/icon.svg`)
  if (/^[a-z]+$/.test(id) && fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
  const hue = { tides: 215, rides: 20 }[id] ?? (id.startsWith('made-up-') ? (Number(id.slice(8)) * 47) % 360 : undefined)
  if (hue === undefined) return null
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5.4" fill="hsl(${hue} 65% 40%)"/><circle cx="12" cy="12" r="5" fill="none" stroke="#fff" stroke-width="2"/></svg>`
}
const changed = () => appEvent({ type: 'connectors.changed' })
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A fake "throwaway connection": decides from the transport whether it works and which tools it has. */
async function fakeConnect(t: CustomTransport): Promise<ConnectorTestResult> {
  await sleep(1400)
  if (t.kind === 'url') {
    if (t.url.includes('fail') || t.url.includes('localhost:9')) return { ok: false, tools: [], error: `Nothing answered at ${new URL(t.url).host}. Is the server running?`, signIn: false }
    if (!Object.keys(t.headers).length && t.url.includes('auth')) return { ok: false, tools: [], error: 'It wants you to sign in.', signIn: true }
    return {
      ok: true,
      tools: [
        { name: 'search', description: 'Search the web.' },
        { name: 'fetch', description: 'Fetch a page as text.' },
      ],
      error: null,
      signIn: false,
    }
  }
  if (t.kind === 'npm' && /missing|404/.test(t.package)) return { ok: false, tools: [], error: `There's no package called ${t.package} on npm. Check its name.`, signIn: false }
  const known = ['npx', 'uvx', 'node', 'docker', 'bunx', 'python3']
  if (t.kind === 'command' && !known.includes(t.command)) return { ok: false, tools: [], error: `Couldn't start “${t.command}”: it isn't installed on this Mac.`, signIn: false }
  const words = t.kind === 'npm' ? [t.package, ...t.args] : t.args
  if (words.some((a) => a.includes('server-everything'))) {
    return {
      ok: true,
      tools: ['echo', 'add', 'longRunningOperation', 'printEnv', 'sampleLLM', 'getTinyImage', 'annotatedMessage', 'getResourceReference'].map((name) => ({
        name,
        description: `Demo tool ${name}.`,
      })),
      error: null,
      signIn: false,
    }
  }
  if (words.some((a) => a.includes('fail'))) return { ok: false, tools: [], error: 'It started but stopped right away: "Error: missing API key". Check its environment variables.', signIn: false }
  return {
    ok: true,
    tools: [
      { name: 'search_notes', description: 'Search notes.' },
      { name: 'read_note', description: 'Read one note.' },
    ],
    error: null,
    signIn: false,
  }
}

const parseTransport = (v: unknown, allowNull: boolean): CustomTransport | string => {
  if (!isRecord(v)) return 'Say how it runs.'
  const vals = (r: unknown) => isRecord(r) && Object.values(r).every((x) => typeof x === 'string' || (allowNull && x === null))
  if (v.kind === 'command') {
    if (typeof v.command !== 'string' || !v.command.trim()) return 'Type the command to run.'
    if (!Array.isArray(v.args) || !v.args.every((a) => typeof a === 'string')) return 'Arguments must be text.'
    if (!vals(v.env)) return 'Environment variables must be text.'
    return { kind: 'command', command: v.command.trim(), args: v.args as string[], env: v.env as Record<string, string | null> }
  }
  if (v.kind === 'npm') {
    const pkg = npmPackage(String(v.package ?? ''))
    if (!pkg) return 'Enter the name of an npm package, like @modelcontextprotocol/server-everything.'
    if (!Array.isArray(v.args) || !v.args.every((a) => typeof a === 'string')) return 'Arguments must be text.'
    if (!vals(v.env)) return 'Environment variables must be text.'
    return { kind: 'npm', package: pkg, args: v.args as string[], env: v.env as Record<string, string | null> }
  }
  if (v.kind === 'url') {
    try {
      const u = new URL(String(v.url))
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error()
    } catch {
      return 'That web address should start with https://'
    }
    if (!vals(v.headers)) return 'Headers must be text.'
    return { kind: 'url', url: String(v.url), headers: v.headers as Record<string, string | null> }
  }
  return 'Say how it runs.'
}

/** Fill null values from the saved secrets; returns the transport to run and the secrets to keep. */
function mergeSecrets(id: string | null, t: CustomTransport): { run: CustomTransport; secrets: Record<string, string> } {
  const saved = (id && customSecrets[id]) || {}
  const src = t.kind === 'url' ? t.headers : t.env
  const secrets: Record<string, string> = {}
  for (const [k, v] of Object.entries(src)) {
    const val = v ?? saved[k]
    if (val !== undefined) secrets[k] = val
  }
  return { run: t.kind === 'url' ? { ...t, headers: secrets } : { ...t, env: secrets }, secrets }
}
const masked = (t: CustomTransport): CustomTransport =>
  t.kind === 'url' ? { ...t, headers: Object.fromEntries(Object.keys(t.headers).map((k) => [k, null])) } : { ...t, env: Object.fromEntries(Object.keys(t.env).map((k) => [k, null])) }

function applyConnectResult(x: ConnectorDetail, r: ConnectorTestResult) {
  if (x.state === 'disabled') return
  x.state = r.ok ? 'ready' : 'error'
  x.stateDetail = r.ok ? null : r.error
  if (r.ok) {
    const old = new Map(x.tools.map((t) => [t.name, t]))
    x.tools = r.tools.map((t) => ({
      name: t.name,
      label: t.name
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/^./, (ch) => ch.toUpperCase()),
      description: t.description,
      effect: /delete|remove/i.test(t.name) ? 'destructive' : /create|update|write|send|add/i.test(t.name) ? 'write' : 'read',
      policy: old.get(t.name)?.policy ?? 'default',
    }))
    x.toolsKnown = true
  }
  x.toolCount = x.tools.length
}

export function connectorRoutes(app: Hono) {
  app.get('/api/connectors', (c) => c.json(listConnectors()))
  app.get('/api/plugins', (c) => c.json(plugins()))
  app.get('/api/connectors/:id/icon', (c) => {
    const svg = icon(c.req.param('id'))
    if (!svg) return c.json({ error: 'Icon not found.' }, 404)
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" })
  })
  app.get('/api/connectors/:id', (c) => {
    const x = connectorById(c.req.param('id'))
    return x ? c.json(x) : c.json({ error: 'No such plugin.' }, 404)
  })
  app.patch('/api/connectors/:id', async (c) => {
    const x = connectorById(c.req.param('id'))
    if (!x) return c.json({ error: 'No such plugin.' }, 404)
    const body = (await c.req.json()) as { enabled?: boolean; name?: string; description?: string; transport?: unknown }
    if (!x.custom && (body.name !== undefined || body.description !== undefined || body.transport !== undefined)) {
      return c.json({ error: "Built-in plugins can't be renamed or rewired." }, 400)
    }
    if (body.name !== undefined) {
      if (!body.name.trim()) return c.json({ error: 'Give it a name.' }, 400)
      x.name = body.name.trim()
    }
    if (body.description !== undefined) x.description = body.description.trim()
    if (body.enabled !== undefined) {
      if (!x.custom) return c.json({ error: `Connect or disconnect ${x.name} instead.` }, 400)
      x.state = body.enabled ? 'ready' : 'disabled'
    }
    if (body.transport !== undefined) {
      const t = parseTransport(body.transport, true)
      if (typeof t === 'string') return c.json({ error: t }, 400)
      const { run, secrets } = mergeSecrets(x.id, t)
      customSecrets[x.id] = secrets
      x.transport = masked(run)
      x.state = x.state === 'disabled' ? 'disabled' : 'starting'
      applyConnectResult(x, await fakeConnect(run))
    }
    changed()
    return c.json(x)
  })
  app.put('/api/connectors/:id/tools', async (c) => {
    const x = connectorById(c.req.param('id'))
    const { tools, policy } = (await c.req.json()) as { tools: string[]; policy: ToolPolicy }
    if (!x || !tools.every((name) => x.tools.some((t) => t.name === name))) return c.json({ error: 'No such tool.' }, 404)
    if (!['default', 'ask', 'allow', 'off'].includes(policy)) return c.json({ error: 'Unknown choice.' }, 400)
    for (const t of x.tools) if (tools.includes(t.name)) t.policy = policy
    changed()
    return c.json(x)
  })
  app.post('/api/connectors/test', async (c) => {
    const body = (await c.req.json()) as { id?: string; name?: string; transport?: unknown }
    const t = parseTransport(body.transport, !!body.id)
    if (typeof t === 'string') return c.json({ error: t }, 400)
    if (body.id && !connectorById(body.id)?.custom) return c.json({ error: 'No such plugin.' }, 404)
    return c.json(await fakeConnect(mergeSecrets(body.id ?? null, t).run))
  })
  app.post('/api/connectors', async (c) => {
    const body = (await c.req.json()) as { name?: string; description?: string; transport?: unknown }
    if (!body.name?.trim()) return c.json({ error: 'Give it a name.' }, 400)
    const t = parseTransport(body.transport, false)
    if (typeof t === 'string') return c.json({ error: t }, 400)
    const id = `c-${body.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).slice(2, 5)}`
    const { run, secrets } = mergeSecrets(null, t)
    customSecrets[id] = secrets
    const x: ConnectorDetail = {
      id,
      name: body.name.trim(),
      description: body.description?.trim() ?? '',
      icon: null,
      state: 'starting',
      stateDetail: null,
      ...NOTHING_NEW,
      toolCount: 0,
      custom: true,
      tools: [],
      toolsKnown: false,
      transport: masked(run),
    }
    const result = await fakeConnect(run)
    applyConnectResult(x, result)
    if (result.signIn)
      Object.assign(x, {
        state: 'needs_setup',
        stateDetail: `${x.name} wants you to sign in.`,
        link: { via: x.name, account: null, extra: null, fix: { kind: 'connect', label: 'Sign in' }, step: null },
      })
    connectors.push(x)
    changed()
    return c.json(x, 201)
  })
  app.delete('/api/connectors/:id', (c) => {
    const x = connectorById(c.req.param('id'))
    if (!x) return c.json({ error: 'No such plugin.' }, 404)
    if (!x.custom) return c.json({ error: "Built-in plugins can't be removed. Disconnect it instead." }, 400)
    connectors = connectors.filter((k) => k.id !== x.id)
    delete customSecrets[x.id]
    for (const a of agents) a.connectors = a.connectors.filter((k) => k !== x.id)
    changed()
    appEvent({ type: 'agents.changed' })
    return c.json({ ok: true })
  })
  app.post('/api/connectors/:id/connect', (c) => {
    const x = connectorById(c.req.param('id'))
    const work = x && (flows.apps[x.id === 'bank' && x.state !== 'disabled' ? 'banks' : x.id] ?? flows.signIn)
    if (!x?.link || !work) return c.json({ error: 'No such plugin.' }, 404)
    const show = (step: FlowStep | null) => {
      x.link = { ...x.link!, step }
      changed()
    }
    begin(x.id, x.name, show, async (f) => {
      await work(f)
      if (x.custom)
        applyConnectResult(x, {
          ok: true,
          tools: [
            { name: 'search', description: 'Search.' },
            { name: 'add_page', description: 'Add a page.' },
          ],
          error: null,
          signIn: false,
        })
      Object.assign(x, { state: 'ready', stateDetail: null, toolCount: x.tools.length, link: { ...x.link, ...LINKS[x.id], fix: null, step: null } })
    })
    return c.json(x)
  })
  app.post('/api/connectors/:id/connect/:what{answer|act}', async (c) => {
    const x = connectorById(c.req.param('id'))
    const f = x && running.get(x.id)
    const { n, values } = await answerSchema(c)
    if (!f || !(c.req.param('what') === 'act' ? await f.perform(n) : f.answer(n, values))) return c.json({ error: 'That step is over.' }, 400)
    return c.json(x)
  })
  app.delete('/api/connectors/:id/connect', (c) => {
    const x = connectorById(c.req.param('id'))
    if (!x?.link) return c.json({ error: 'No such plugin.' }, 404)
    stop(x.id)
    x.link = { ...x.link, step: null }
    changed()
    return c.json(x)
  })
  app.post('/api/connectors/:id/update', async (c) => {
    const x = connectorById(c.req.param('id'))
    if (!x) return c.json({ error: 'No such plugin.' }, 404)
    const { update } = (await c.req.json()) as { update: string[] }
    if (!x.update) return c.json({ error: `There’s nothing new for ${x.name}.` }, 400)
    if (JSON.stringify(update) !== JSON.stringify(x.update)) return c.json({ error: 'There’s a newer one now. Look at what it can do.' }, 400)
    await sleep(900)
    Object.assign(x, { update: null, version: '1.2.0', tools: [...x.tools, tool('tides_delete_place', 'Delete place', 'destructive', 'Forget a coast.')] })
    x.toolCount = x.tools.length
    changed()
    return c.json(x)
  })
  app.post('/__mock/plugins/update', (c) => {
    const x = connectorById('tides')!
    Object.assign(x, {
      state: 'ready',
      toolCount: x.tools.length,
      link: { ...x.link, ...LINKS.tides },
      update: x.update ? [...x.update, 'Asks for Key'] : ['Can now delete place', 'Talks to files.example.com'],
    })
    changed()
    return c.json({ ok: true })
  })
  app.post('/__mock/plugins/pulled', (c) => {
    const x = connectorById('rides')!
    Object.assign(x, { state: 'error', stateDetail: 'It sent your places to a site it shouldn’t.', link: { ...x.link, ...LINKS.rides, fix: { kind: 'disconnect', label: 'Disconnect' } } })
    changed()
    return c.json({ ok: true })
  })
  app.post('/__mock/plugins/many', (c) => {
    many = Number(c.req.query('n') ?? 500)
    changed()
    return c.json({ ok: true })
  })
  app.post('/api/connectors/:id/open', (c) => c.json({ ok: true }))
  app.post('/api/connectors/:id/disconnect', async (c) => {
    const x = connectorById(c.req.param('id'))
    if (!x?.link) return c.json({ error: 'No such plugin.' }, 404)
    await sleep(600)
    // stopped for good: it can't be had again
    if (x.link.fix?.kind === 'disconnect') connectors = connectors.filter((k) => k !== x)
    for (const a of agents) a.connectors = a.connectors.filter((k) => k !== x.id)
    appEvent({ type: 'agents.changed' })
    Object.assign(x, { state: 'disabled', update: null, stateDetail: null, link: { ...x.link, account: null, extra: null, fix: null, step: null } })
    changed()
    return c.json(x)
  })
  app.post('/api/connectors/:id/check', async (c) => {
    await sleep(1200)
    const x = connectorById(c.req.param('id'))
    if (!x) return c.json({ error: 'No such plugin.' }, 404)
    if (x.state === 'error' && !x.link?.fix) {
      Object.assign(x, { state: 'ready', stateDetail: null })
      changed()
    }
    return c.json(x)
  })
}

/** how a call of one of the connectors' tools reads, as igor says it when the call starts */
export function wordsOf(name: string) {
  const [from, ...rest] = name.split('_')
  const c = connectors.find((c) => c.id === from)
  return c && { ...toolWords(rest.join('_'), c.name), from }
}
