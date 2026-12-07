// Fake data for the mock API server (dev + screenshots only).
import type {
  Agent,
  BrainStatus,
  ConnectorDetail,
  ConnectorInfo,
  ConnectorSettingField,
  ConnectorTool,
  MatrixAccount,
  MemoryFile,
  Message,
  OwnerProfile,
  Schedule,
  SetupState,
  Thread,
  Todo,
  Watch,
} from '../../shared/types'

const now = Date.now()
const ago = (min: number) => new Date(now - min * 60_000).toISOString()
const ahead = (min: number) => new Date(now + min * 60_000).toISOString()

export const brains: BrainStatus[] = [
  {
    id: 'claude',
    name: 'Claude',
    state: 'ready',
    detail: null,
    models: [
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    ],
    defaultModel: 'claude-opus-5-5',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    state: 'signed_out',
    detail: "ChatGPT's sign-in stopped working. Sign in again to keep using it.",
    models: [
      { id: 'gpt-5.5', name: 'GPT-5.5' },
      { id: 'gpt-5.5-mini', name: 'GPT-5.5 mini' },
    ],
    defaultModel: 'gpt-5.5',
  },
]

const tool = (name: string, label: string, effect: ConnectorTool['effect'], description: string, policy: ConnectorTool['policy'] = 'default'): ConnectorTool => ({
  name,
  label,
  effect,
  description,
  policy,
})

const field = (f: Omit<ConnectorSettingField, 'isSet'> & { isSet?: boolean }): ConnectorSettingField => ({ ...f, isSet: f.isSet ?? f.value !== null })

/** Every connector with the details its page shows. The list endpoint strips the extra fields. */
export const connectors: ConnectorDetail[] = [
  {
    id: 'mail',
    name: 'Proton Mail',
    description: 'Read, search, file and send mail from your Proton account.',
    icon: 'mail',
    state: 'ready',
    stateDetail: null,
    capabilities: ['Search mail', 'Read threads', 'Send and reply', 'Label and archive'],
    toolCount: 9,
    custom: false,
    configurable: true,
    setupHint: null,
    settings: [
      field({ key: 'host', label: 'Bridge address', kind: 'text', value: '127.0.0.1', placeholder: '127.0.0.1', required: true }),
      field({ key: 'port', label: 'IMAP port', kind: 'number', value: '1143', placeholder: '1143', help: 'Shown in Proton Mail Bridge under Mailbox details.' }),
      field({ key: 'smtpPort', label: 'SMTP port', kind: 'number', value: '1025', placeholder: '1025' }),
      field({ key: 'user', label: 'Bridge username', kind: 'text', value: 'sam@example.com', placeholder: 'you@proton.me', required: true }),
      field({ key: 'password', label: 'Bridge password', kind: 'secret', value: null, isSet: true, required: true, help: 'The password Bridge shows, not your Proton password.' }),
      field({
        key: 'certificate',
        label: 'Bridge certificate',
        kind: 'multiline',
        value: null,
        placeholder: '-----BEGIN CERTIFICATE-----',
        help: 'Only if Bridge uses its own certificate. Export it from Bridge settings.',
      }),
    ],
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
    description: 'See your schedule and add, move or cancel events.',
    icon: 'calendar',
    state: 'ready',
    stateDetail: null,
    capabilities: ['Check availability', 'Create events', 'Move events'],
    toolCount: 6,
    custom: false,
    configurable: true,
    setupHint: null,
    settings: [
      field({ key: 'executable', label: 'proton-cal location', kind: 'text', value: null, placeholder: '~/.local/bin/proton-cal', help: 'Leave empty to use the usual place.' }),
      field({ key: 'sessionDirectory', label: 'Session folder', kind: 'text', value: null, placeholder: '~/Library/Application Support/proton-cal' }),
    ],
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
    description: 'WhatsApp, Signal, Telegram and more, through Beeper Desktop.',
    icon: 'message-circle',
    state: 'ready',
    stateDetail: null,
    capabilities: ['Read chats', 'Search messages', 'Send messages'],
    toolCount: 7,
    custom: false,
    configurable: true,
    setupHint: null,
    settings: [
      field({ key: 'baseUrl', label: 'Beeper Desktop address', kind: 'text', value: null, placeholder: 'http://localhost:23373' }),
      field({
        key: 'accessToken',
        label: 'Access token',
        kind: 'secret',
        value: null,
        isSet: true,
        help: 'Connect gets one by itself. To make one by hand: in Beeper Desktop, Settings → Integrations, press + next to Approved connections.',
      }),
    ],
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
    description: 'Find, download and file documents.',
    icon: 'hard-drive',
    state: 'ready',
    stateDetail: null,
    capabilities: ['Search files', 'Upload', 'Organize folders'],
    toolCount: 5,
    custom: false,
    configurable: false,
    setupHint: null,
    settings: [],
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
    description: 'Look up logins and one-time codes when a site asks.',
    icon: 'key-round',
    state: 'needs_setup',
    stateDetail: 'Proton Pass is signed out.',
    capabilities: ['Find logins', 'Get 2FA codes'],
    toolCount: 0,
    custom: false,
    configurable: false,
    setupHint: '1. Get pass-cli from https://protonpass.github.io/pass-cli/ and put it in ~/.local/bin.\n2. Run `pass-cli login` in the Terminal and sign in.\n3. Check again here.',
    settings: [],
    toolsKnown: false,
    transport: null,
    tools: [],
  },
  {
    id: 'bank',
    name: 'Enable Banking',
    description: 'Read-only balances and transactions from your banks.',
    icon: 'landmark',
    state: 'error',
    stateDetail: 'The bank consent expired on 2 Dec.',
    capabilities: ['Balances', 'Transactions'],
    toolCount: 0,
    custom: false,
    configurable: false,
    setupHint: 'Renew it from the Enable Banking link in your mail, then press Check again.',
    settings: [],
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
    name: 'Google Find Hub',
    description: 'Locate your phone, keys and other tagged things.',
    icon: 'map-pin',
    state: 'disabled',
    stateDetail: null,
    capabilities: ['Locate devices', 'Ring a device'],
    toolCount: 0,
    custom: false,
    configurable: false,
    setupHint: null,
    settings: [],
    toolsKnown: true,
    transport: null,
    tools: [tool('findhub_locate', 'Locate a device', 'read', 'See where a phone, tablet or tag was last seen.'), tool('findhub_ring', 'Ring a device', 'external', 'Make a device play a sound.')],
  },
  {
    id: 'c-notes',
    name: 'Notes',
    description: 'Search and edit the Markdown notes in my Documents folder.',
    icon: 'plug',
    state: 'ready',
    stateDetail: null,
    capabilities: [],
    toolCount: 5,
    custom: true,
    configurable: true,
    setupHint: null,
    settings: [],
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
export const customSecrets: Record<string, Record<string, string>> = {
  'c-notes': { NOTES_TOKEN: 'mock-token' },
}

export function toInfo(d: ConnectorDetail): ConnectorInfo {
  const { settings: _s, setupHint: _h, tools: _t, toolsKnown: _k, transport: _tr, ...info } = d
  return info
}

/** The mock owner once onboarding has run ("normal" scenario). */
export const ownerSeed: OwnerProfile = {
  name: 'Sam',
  timezone: 'Europe/Lisbon',
  about: '# About Sam\n\nLives in Lisbon. Prefers short, lowercase messages.\n',
  matrixUserId: null,
}

export const agentsSeed: Agent[] = [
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
    setup: false,
    setupReady: false,
    selfEditedAt: null,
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
    setup: false,
    setupReady: false,
    selfEditedAt: null,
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
    setup: false,
    setupReady: false,
    selfEditedAt: null,
    previousSlugs: [],
  },
]

export const instructions: Record<string, string> = {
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

let msgSeq = 0
const mid = () => `m${++msgSeq}`

export function seedMessages(threadId: string): Message[] {
  if (threadId !== 't-juniper') {
    return threadId === 't-otto'
      ? [
          {
            id: mid(),
            threadId,
            role: 'assistant',
            source: 'schedule',
            runId: 'rn1',
            createdAt: ago(60 * 3),
            parts: [{ type: 'text', text: 'Morning sweep done. Two things need you: **Riley** asked if Friday dinner is still on, and the landlord wants the meter reading by Wednesday.' }],
          },
        ]
      : []
  }
  return [
    {
      id: mid(),
      threadId,
      role: 'user',
      source: 'web',
      runId: null,
      createdAt: ago(60 * 26),
      parts: [{ type: 'text', text: 'can you find the electricity bill from november and file it' }],
    },
    {
      id: mid(),
      threadId,
      role: 'assistant',
      source: 'web',
      runId: 'r-old1',
      createdAt: ago(60 * 26 - 1),
      parts: [
        {
          type: 'tool',
          toolCallId: 'c1',
          name: 'mail_query',
          args: '{"query":"from:example-energy november bill"}',
          result: '1 mail: "Your November bill" (2 Dec), PDF attached, $64.32',
          status: 'done',
        },
        { type: 'tool', toolCallId: 'c2', name: 'drive_upload', args: '{"path":"Finance/2026/Electricity 2026-11.pdf"}', result: 'Uploaded', status: 'done' },
        {
          type: 'text',
          text: 'Filed it in Drive under **Finance/2026** as "Electricity 2026-11.pdf". It\'s **$64.32**, charged to your bank account on 5 Dec.',
        },
      ],
    },
    {
      id: mid(),
      threadId,
      role: 'user',
      source: 'matrix',
      runId: null,
      createdAt: ago(55),
      parts: [{ type: 'text', text: 'what do i have tomorrow?' }],
    },
    {
      id: mid(),
      threadId,
      role: 'assistant',
      source: 'matrix',
      runId: 'r-old2',
      createdAt: ago(54),
      parts: [
        { type: 'tool', toolCallId: 'c3', name: 'calendar_list_events', args: '{"from":"2026-12-07","to":"2026-12-07"}', result: '3 events', status: 'done' },
        {
          type: 'text',
          text: 'Three things:\n\n- **10:00** dentist, Bright Smile Dental (12 Main Street)\n- **13:30** lunch with Riley at Corner Bistro\n- **18:00** tennis with Jordan\n\nThe dentist is 25 min away by bike, so leave by 9:30.',
        },
      ],
    },
    {
      id: mid(),
      threadId,
      role: 'assistant',
      source: 'schedule',
      runId: 'r-old3',
      createdAt: ago(12),
      parts: [{ type: 'text', text: "Reminder: the car's inspection is due this week. The nearest test centre has a slot Thursday at 9:15. Want me to book it?" }],
    },
  ]
}

export const tasks: Record<string, Thread[]> = {
  'a-juniper': [
    { id: 'tt-1', agentId: 'a-juniper', kind: 'task', title: 'Watching for the headphones refund', parentThreadId: 't-juniper', status: 'running', createdAt: ago(90), updatedAt: ago(2) },
    { id: 'tt-2', agentId: 'a-juniper', kind: 'task', title: 'Morning briefing', parentThreadId: 't-juniper', status: 'idle', createdAt: ago(60 * 9), updatedAt: ago(60 * 9 - 2) },
    { id: 'tt-3', agentId: 'a-juniper', kind: 'task', title: 'Compare flights to Lisbon for January', parentThreadId: 't-juniper', status: 'idle', createdAt: ago(60 * 30), updatedAt: ago(60 * 29) },
  ],
}

export function taskMessages(threadId: string): Message[] {
  return [
    {
      id: mid(),
      threadId,
      role: 'system',
      source: 'system',
      runId: null,
      createdAt: ago(60 * 9),
      parts: [{ type: 'text', text: 'Scheduled: morning briefing at 8:00' }],
    },
    {
      id: mid(),
      threadId,
      role: 'assistant',
      source: 'schedule',
      runId: 'rt1',
      createdAt: ago(60 * 9 - 2),
      parts: [
        { type: 'tool', toolCallId: 'x1', name: 'calendar_list_events', args: '{"day":"today"}', result: '2 events', status: 'done' },
        { type: 'tool', toolCallId: 'x2', name: 'mail_query', args: '{"query":"is:unread newer_than:1d"}', result: '14 unread, 2 important', status: 'done' },
        { type: 'tool', toolCallId: 'x3', name: 'send_to_user', args: '{"text":"Morning! Two meetings today…"}', result: 'Sent', status: 'done' },
        { type: 'text', text: 'Sent the briefing.' },
      ],
    },
  ]
}

export const schedules: Schedule[] = [
  {
    id: 's1',
    agentId: 'a-juniper',
    task: 'Morning briefing: calendar, important mail, weather',
    when: '0 8 * * 1-5',
    recurring: true,
    nextRunAt: ahead(60 * 14),
    lastRunAt: ago(60 * 9),
    enabled: true,
    createdAt: ago(60 * 24 * 3),
  },
  { id: 's2', agentId: 'a-juniper', task: 'Remind Sam to call the plumber', when: ahead(60 * 20), recurring: false, nextRunAt: ahead(60 * 20), lastRunAt: null, enabled: true, createdAt: ago(30) },
]

export const watches: Watch[] = [
  {
    id: 'w1',
    agentId: 'a-juniper',
    source: 'mail',
    description: 'The refund confirmation for the headphones',
    match: {},
    task: 'Tell Sam',
    onTimeout: "Ask the shop's support",
    expiresAt: ahead(60 * 24 * 5),
    status: 'active',
    createdAt: ago(90),
  },
]

export const todos: Todo[] = [
  { id: 'td1', agentId: 'a-juniper', text: 'Send the meter reading to the landlord', due: ahead(60 * 30), done: false, createdAt: ago(60 * 5), doneAt: null },
  { id: 'td2', agentId: 'a-juniper', text: 'Renew the bank consent in Enable Banking', due: ago(60 * 4), done: false, createdAt: ago(60 * 24), doneAt: null },
  { id: 'td3', agentId: 'a-juniper', text: 'Book the car inspection', due: null, done: true, createdAt: ago(60 * 48), doneAt: ago(60 * 2) },
]

export const memory: { file: MemoryFile; content: string }[] = [
  { file: { path: 'shared/USER.md', scope: 'shared', title: 'About Sam', size: 2140, updatedAt: ago(60 * 24) }, content: ownerSeed.about },
  {
    file: { path: 'agents/juniper/memory/travel.md', scope: 'agent', title: 'Travel preferences', size: 812, updatedAt: ago(60 * 5) },
    content: '# Travel preferences\n\n- Aisle seat\n- No red-eyes\n',
  },
  { file: { path: 'agents/juniper/memory/finance.md', scope: 'agent', title: 'Bills and where they go', size: 1290, updatedAt: ago(60 * 30) }, content: '# Bills\n\nElectricity → Finance/<year>\n' },
]

/** Matrix accounts the owner added (inUseBy is filled in from the assistants by the mock server). */
export const matrixAccountsSeed: MatrixAccount[] = [
  { id: 'mx-1', userId: '@juniper-helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: 'a-juniper', inUseBy: 'Juniper', state: 'connected', detail: null },
  { id: 'mx-2', userId: '@spare-helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: null, inUseBy: null, state: 'off', detail: null },
]

/** A drawing an assistant might make of itself (update_profile { avatar: { svg } }). */
export function drawnAvatar(hue: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 72%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 65% 58%)"/></linearGradient></defs><rect width="128" height="128" fill="url(#g)"/><circle cx="64" cy="70" r="34" fill="hsl(${hue} 60% 94%)"/><ellipse cx="52" cy="66" rx="4.5" ry="6" fill="#2b2b2b"/><ellipse cx="76" cy="66" rx="4.5" ry="6" fill="#2b2b2b"/><path d="M52 82 q12 10 24 0" stroke="#2b2b2b" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="44" cy="78" r="5" fill="hsl(${(hue + 340) % 360} 80% 80%)" opacity=".7"/><circle cx="84" cy="78" r="5" fill="hsl(${(hue + 340) % 360} 80% 80%)" opacity=".7"/><path d="M64 36 q-4 -14 8 -18" stroke="hsl(${(hue + 120) % 360} 45% 40%)" stroke-width="4" fill="none" stroke-linecap="round"/><ellipse cx="78" cy="20" rx="9" ry="5" transform="rotate(-25 78 20)" fill="hsl(${(hue + 120) % 360} 50% 55%)"/></svg>`
}

export function setupState(hasAgents: boolean, agents: Agent[], owner: OwnerProfile | null, list: ConnectorInfo[] = connectors.map(toInfo)): SetupState {
  const usedBy = (slug: string) => agents.find((a) => a.slug === slug)?.name ?? null
  return {
    hasAgents,
    owner,
    timezone: owner?.timezone ?? 'Europe/Madrid',
    brains,
    connectors: list,
    matrixBots: [
      { id: 'mb-1', userId: '@assistant-1:matrix.example.org', inUseBy: usedBy('juniper') },
      { id: 'mb-2', userId: '@assistant-2:matrix.example.org', inUseBy: null },
      { id: 'mb-3', userId: '@assistant-3:matrix.example.org', inUseBy: null },
    ],
  }
}
