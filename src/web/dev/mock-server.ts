// Mock igor API for developing and screenshotting the web app without the real server.
// Follows src/shared/api.ts. Run: bun src/web/dev/mock-server.ts  (PORT=7499 by default)
// then: IGOR_API=http://127.0.0.1:7499 bun dev:web
//
// Fake runs are picked by the message text:
//   contains "email" or "send" → tool steps, then an approval card that waits for an answer
//   contains "captcha" or "book" → asks for your hands (takeover)
//   anything else → thinking, two tool steps, streamed answer
// POST /__mock/scenario/onboarding|normal resets the state. "onboarding" (MOCK_SCENARIO=onboarding) starts
// fresh: no assistants, no owner profile, no Matrix accounts, nobody signed in, connectors off, and the
// computer being set up (about 40 s; POST /__mock/computer/failed or /on ends it), so it starts at /new.
//
// New assistants (POST /api/agents { setup: true }) are drafts with a scripted fake assistant that sets
// itself up as you chat: it greets you, asks your name on a first run (set_owner_profile), picks its
// name (update_profile), draws its own picture, shows action cards (show_action) and finish_setup.
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AddMatrixAccountInput, AgentAvatarOption, CreateAgentInput, CreateAgentRequest, OwnerProfileInput, UpdateAgentInput } from '../../shared/api'
import { npmPackage } from '../../shared/npm'
import type {
  ActionPart,
  Agent,
  Approval,
  CommandStatus,
  ComputerSetup,
  ConnectorDetail,
  ConnectorTestResult,
  CustomTransport,
  MatrixAccount,
  Message,
  MessagePart,
  OwnerProfile,
  RemoteAccess,
  News,
  ServiceStatus,
  Takeover,
  ThreadEvent,
  ToolPolicy,
} from '../../shared/types'
import { attachMockTerminal, mockComputerOn, mockImageStatus, registerComputerMock, resetComputerMock, setMockComputerOn } from './mock-computer'
import * as data from './mock-data'

const PORT = Number(process.env.PORT ?? 7499)
const SPEED = Number(process.env.MOCK_SPEED ?? 1) // >1 = slower

type Listener = (ev: ThreadEvent) => void
interface ThreadLog {
  events: ThreadEvent[]
  listeners: Set<Listener>
  messages: Message[]
  running: AbortController | null
}

let agents: Agent[] = []
let owner: OwnerProfile | null = null
/** the owner's zone, kept before they have a name too (like the real server) */
let ownerTz = Intl.DateTimeFormat().resolvedOptions().timeZone
let threads = new Map<string, ThreadLog>()
let approvals = new Map<string, { approval: Approval; resolve?: (ok: boolean) => void }>()
let takeovers = new Map<string, Takeover>()
let files = new Map<string, { name: string; mime: string; bytes: Uint8Array }>()
let memory = new Map(data.memory.map((m) => [m.file.path, { ...m }]))
let todos = [...data.todos]
let schedules = [...data.schedules]
let watches = [...data.watches]
let connectors = cloneConnectors()
let matrixAccounts: MatrixAccount[] = []
/** pictures each assistant has had, newest first */
let avatarHistory = new Map<string, AgentAvatarOption[]>()
/** drawn SVGs served at /avatars/<file> */
let svgFiles = new Map<string, string>()
/** the mock's first Set up fails, to show the error and Try again */
let installFailedOnce = false
function cloneConnectors(): ConnectorDetail[] {
  const list = structuredClone(data.connectors)
  // the two built-ins whose open-source helper is downloaded on setup: Find Hub hasn't been set up yet
  for (const c of list) {
    if (c.id === 'pass') Object.assign(c, { installable: true, install: { state: 'installed', step: null, error: null } })
    if (c.id === 'findhub')
      Object.assign(c, {
        installable: true,
        install: { state: 'needed', step: null, error: null },
        state: 'needs_setup',
        stateDetail: `${c.name} needs a one-time download before it can work. Press Set up.`,
        setupHint: "Set up downloads GoogleFindMyTools, an open-source Find Hub client, with its Python packages. It also needs a Google sign-in, which can't be done from igor yet.",
      })
  }
  return list
}
const appListeners = new Set<(ev: unknown) => void>()
// ChatGPT device sign-in: a code that "gets entered" after 20 s
let chatgptLogin: { url: string; code: string; expiresAt: string } | null = null
let chatgptTimer: NodeJS.Timeout | undefined
const chatgptBrain = () => data.brains.find((b) => b.id === 'chatgpt')!
const claudeBrain = () => data.brains.find((b) => b.id === 'claude')!
let claudeLogin: { url: string; expiresAt: string } | null = null

/** the computer's first start: when it began, or 'failed'; null once it's done */
let setupAt: number | 'failed' | null = null
const SETUP: { step: ComputerSetup['step']; ms: number }[] = [
  { step: 'vm', ms: 6_000 },
  { step: 'download', ms: 24_000 },
  { step: 'test', ms: 6_000 },
  { step: 'start', ms: 4_000 },
]
function mockSetup(): ComputerSetup | null {
  if (typeof setupAt !== 'number') return null
  let t = (Date.now() - setupAt) / SPEED
  for (const { step, ms } of SETUP) {
    if (t < ms) return { step, fraction: step === 'download' ? t / ms : null, progress: step === 'download' ? `${((2.4 * t) / ms).toFixed(1)} of 2.4 GB` : null }
    t -= ms
  }
  setupAt = null
  // like the real server: sign-ins can be read (and done) now
  setTimeout(() => appEvent({ type: 'brains.changed' }), 0)
  return null
}
/** nobody can sign in before the computer is there */
const brainsNow = () => {
  const waiting = !!mockSetup() || setupAt === 'failed'
  return data.brains.map((b) => (waiting && b.state === 'signed_out' ? { ...b, state: 'waiting', detail: "igor's computer isn't up yet. You can sign in once it is." } : b))
}

function reset(scenario: string) {
  for (const t of threads.values()) t.running?.abort()
  agents = scenario === 'onboarding' ? [] : data.agentsSeed.map((a) => ({ ...a }))
  owner = scenario === 'onboarding' ? null : { ...data.ownerSeed }
  ownerTz = Intl.DateTimeFormat().resolvedOptions().timeZone
  threads = new Map()
  approvals = new Map()
  takeovers = new Map()
  files = new Map()
  memory = new Map(data.memory.map((m) => [m.file.path, { ...m }]))
  if (!owner) memory.delete('shared/USER.md')
  todos = [...data.todos]
  schedules = [...data.schedules]
  watches = [...data.watches]
  connectors = cloneConnectors()
  matrixAccounts = scenario === 'onboarding' ? [] : structuredClone(data.matrixAccountsSeed)
  avatarHistory = new Map()
  svgFiles = new Map()
  installFailedOnce = false
  clearTimeout(chatgptTimer)
  chatgptLogin = null
  resetComputerMock()
  claudeLogin = null
  const fresh = scenario === 'onboarding'
  setupAt = fresh ? Date.now() : null
  if (fresh) connectors = connectors.filter((x) => !x.custom && x.id !== 'bank' && x.id !== 'findhub')
  if (fresh) for (const x of connectors) Object.assign(x, { found: x.state === 'ready' && x.id === 'calendar', state: 'disabled', stateDetail: null })
  Object.assign(claudeBrain(), fresh ? { state: 'signed_out', detail: 'Sign in to Claude to use it.' } : { state: 'ready', detail: null })
  Object.assign(chatgptBrain(), { state: 'signed_out', detail: fresh ? 'Sign in to ChatGPT to use it.' : "ChatGPT's sign-in stopped working. Sign in again to keep using it." })
}
reset(process.env.MOCK_SCENARIO ?? 'normal')

function log(threadId: string): ThreadLog {
  let t = threads.get(threadId)
  if (!t) {
    const messages = threadId.startsWith('tt-') ? data.taskMessages(threadId) : data.seedMessages(threadId)
    t = { events: [], listeners: new Set(), messages, running: null }
    threads.set(threadId, t)
  }
  return t
}

let seq = 0
function emit(threadId: string, runId: string | null, type: string, payload: Record<string, unknown> = {}) {
  const t = log(threadId)
  const ev: ThreadEvent = { seq: ++seq, runId, type, data: { type, ...payload } }
  t.events.push(ev)
  if (t.events.length > 5000) t.events.splice(0, t.events.length - 5000)
  for (const l of t.listeners) l(ev)
}
const custom = (threadId: string, runId: string | null, name: string, value: unknown) => emit(threadId, runId, 'CUSTOM', { name, value })
const appEvent = (ev: unknown) => {
  for (const l of appListeners) l(ev)
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms * SPEED)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))), { once: true })
  })

const nid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

// ---------------------------------------------------------------------------------------------
// fake runs

async function streamText(threadId: string, runId: string, text: string, parts: MessagePart[], signal: AbortSignal) {
  const messageId = nid('tm')
  emit(threadId, runId, 'TEXT_MESSAGE_START', { messageId, role: 'assistant' })
  const words = text.split(/(\s+)/)
  let acc = ''
  for (let i = 0; i < words.length; i += 2) {
    const chunk = words.slice(i, i + 2).join('')
    acc += chunk
    emit(threadId, runId, 'TEXT_MESSAGE_CONTENT', { messageId, delta: chunk })
    await sleep(45, signal)
  }
  emit(threadId, runId, 'TEXT_MESSAGE_END', { messageId })
  parts.push({ type: 'text', text: acc })
}

async function tool(threadId: string, runId: string, name: string, args: unknown, result: string, parts: MessagePart[], signal: AbortSignal, ms = 700) {
  const toolCallId = nid('tc')
  emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: name })
  emit(threadId, runId, 'TOOL_CALL_ARGS', { toolCallId, delta: JSON.stringify(args) })
  emit(threadId, runId, 'TOOL_CALL_END', { toolCallId })
  await sleep(ms, signal)
  emit(threadId, runId, 'TOOL_CALL_RESULT', { toolCallId, messageId: nid('tr'), content: result, role: 'tool' })
  parts.push({ type: 'tool', toolCallId, name, args: JSON.stringify(args), result, status: 'done' })
}

async function run(threadId: string, agent: Agent, text: string) {
  const t = log(threadId)
  t.running?.abort()
  const ctrl = new AbortController()
  t.running = ctrl
  const signal = ctrl.signal
  const runId = nid('r')
  const parts: MessagePart[] = []
  emit(threadId, runId, 'RUN_STARTED', { threadId, runId })
  custom(threadId, runId, 'igor.run', { runId, status: 'running' })
  appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  const lower = text.toLowerCase()
  try {
    await sleep(500, signal)
    const thinkId = nid('th')
    emit(threadId, runId, 'REASONING_MESSAGE_START', { messageId: thinkId, role: 'reasoning' })
    const thought = `${owner?.name ?? 'The user'} wants this handled end to end. Check mail first, then the calendar, then answer in one short message.`
    for (const w of thought.split(' ')) {
      emit(threadId, runId, 'REASONING_MESSAGE_CONTENT', { messageId: thinkId, delta: w + ' ' })
      await sleep(25, signal)
    }
    emit(threadId, runId, 'REASONING_MESSAGE_END', { messageId: thinkId })
    parts.push({ type: 'thinking', text: thought })

    custom(threadId, runId, 'igor.activity', 'Checking your mail')
    await tool(threadId, runId, 'mail_query', { query: 'from:riley dinner friday' }, '2 mails from Riley, latest yesterday 21:14: "Is Friday still on?"', parts, signal, 1100)
    custom(threadId, runId, 'igor.activity', 'Looking at your calendar')
    await tool(threadId, runId, 'calendar_search', { query: 'Friday evening' }, 'Free after 19:00. Tennis 18:00–19:00.', parts, signal, 900)

    if (lower.includes('email') || lower.includes('send')) {
      const toolCallId = nid('tc')
      const args = { to: 'riley@example.com', subject: 'Re: Friday', body: 'Sure! Friday at 21:00 works. I booked Corner Bistro for two, see you there.' }
      emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: 'mail_send' })
      emit(threadId, runId, 'TOOL_CALL_ARGS', { toolCallId, delta: JSON.stringify(args) })
      emit(threadId, runId, 'TOOL_CALL_END', { toolCallId })
      custom(threadId, runId, 'igor.activity', 'Waiting for your OK')
      const approval: Approval = {
        id: nid('ap'),
        agentId: agent.id,
        threadId,
        runId,
        toolName: 'mail_send',
        title: 'Send an email to Riley about Friday',
        detail: `To: riley@example.com\nSubject: Re: Friday\n\nSure! Friday at 21:00 works. I booked Corner Bistro for two, see you there.`,
        effect: 'external',
        status: 'pending',
        createdAt: new Date().toISOString(),
        resolvedAt: null,
        resolvedVia: null,
      }
      const ok = await new Promise<boolean>((resolve, reject) => {
        approvals.set(approval.id, { approval, resolve })
        custom(threadId, runId, 'igor.approval', approval)
        appEvent({ type: 'approvals.changed', agentId: agent.id })
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
      const result = ok ? 'Sent' : 'Declined'
      emit(threadId, runId, 'TOOL_CALL_RESULT', { toolCallId, messageId: nid('tr'), content: result, role: 'tool' })
      parts.push({ type: 'tool', toolCallId, name: 'mail_send', args: JSON.stringify(args), result, status: ok ? 'done' : 'denied' })
      custom(threadId, runId, 'igor.activity', null)
      await streamText(
        threadId,
        runId,
        ok ? 'Sent. Riley now has **Friday 21:00 at Corner Bistro**, and it’s in your calendar.' : 'Ok, I didn’t send it. Want me to tell them something else?',
        parts,
        signal,
      )
    } else if (lower.includes('captcha') || lower.includes('book')) {
      custom(threadId, runId, 'igor.activity', 'Booking on trains.example.com')
      await tool(threadId, runId, 'command_execution', { command: 'browser open https://trains.example.com' }, 'Opened', parts, signal, 900)
      const token = nid('tk')
      const takeover: Takeover = {
        id: token,
        agentId: agent.id,
        threadId,
        reason: 'The train site wants a captcha before showing seats. Solve it and press Done.',
        status: 'requested',
        url: `/takeover/${token}`,
        createdAt: new Date().toISOString(),
      }
      takeovers.set(token, takeover)
      await tool(threadId, runId, 'computer_request_human', { reason: takeover.reason }, 'Link sent', parts, signal, 300)
      custom(threadId, runId, 'igor.takeover', takeover)
      appEvent({ type: 'computer.changed' })
      await streamText(threadId, runId, 'The train site is asking for a captcha. I sent you a link; tap it, solve it, and I’ll finish the booking.', parts, signal)
    } else {
      custom(threadId, runId, 'igor.activity', null)
      await streamText(
        threadId,
        runId,
        'Riley asked yesterday if **Friday dinner** is still on. You’re free after tennis, from **19:00**.\n\nWant me to tell them 21:00 at Corner Bistro? I can book the table too:\n\n| Place | Time | Notes |\n|---|---|---|\n| Corner Bistro | 21:00 | terrace, heated |\n| Harbour Kitchen | 21:30 | counter only |\n\n```bash\n# you asked for the command earlier\nopen -a "Beeper"\n```',
        parts,
        signal,
      )
    }
    const message: Message = { id: nid('m'), threadId, role: 'assistant', parts, source: 'web', runId, createdAt: new Date().toISOString() }
    t.messages.push(message)
    custom(threadId, runId, 'igor.message', message)
    emit(threadId, runId, 'RUN_FINISHED', { threadId, runId, outcome: { type: 'success' } })
    custom(threadId, runId, 'igor.run', { runId, status: 'done' })
  } catch {
    if (parts.length) {
      const message: Message = { id: nid('m'), threadId, role: 'assistant', parts, source: 'web', runId, createdAt: new Date().toISOString() }
      t.messages.push(message)
      custom(threadId, runId, 'igor.message', message)
    }
    emit(threadId, runId, 'RUN_FINISHED', { threadId, runId, outcome: { type: 'cancelled' } })
    custom(threadId, runId, 'igor.run', { runId, status: 'interrupted' })
  } finally {
    if (t.running === ctrl) t.running = null
    custom(threadId, runId, 'igor.activity', null)
    appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  }
}

// ---------------------------------------------------------------------------------------------
// the setup script: a draft that sets itself up as you chat

const DRAFT_INSTRUCTIONS = `You're my personal assistant. Warm, direct and brief: write like a thoughtful person, not a bot.

- Answer first, then add the one detail that saves a follow-up.
- Go ahead with things that are easy to undo. When something is truly unclear, ask one short question.
`

/** main threads that were set up here (they keep the script after Done, for the demo) */
const setupThreads = new Set<string>()

const slugify = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'assistant'

/** The slug follows the name; the old one keeps working (previousSlugs). */
function rename(a: Agent, name: string) {
  a.name = name
  let slug = slugify(name)
  for (let i = 2; agents.some((x) => x.id !== a.id && x.slug === slug); i++) slug = `${slugify(name)}-${i}`
  if (slug !== a.slug) {
    if (!a.setup && !a.previousSlugs.includes(a.slug)) a.previousSlugs = [...a.previousSlugs, a.slug]
    a.slug = slug
  }
}

function avatarOptions(agentId: string): AgentAvatarOption[] {
  const a = agentById(agentId)
  return (avatarHistory.get(agentId) ?? []).map((o) => ({ ...o, current: o.url === a?.avatar }))
}

function setAvatar(a: Agent, value: string | null, kind: 'drawn' | 'uploaded') {
  if (value && !value.startsWith('/avatars/')) {
    // an upload (data: URL; the real server stores it under /avatars/): keep it in the history
    const url = value
    const list = avatarHistory.get(a.id) ?? []
    const option: AgentAvatarOption = { url, kind, current: true, createdAt: new Date().toISOString() }
    avatarHistory.set(a.id, [option, ...list].slice(0, 12))
    a.avatar = url
    return
  }
  a.avatar = value
}

function drawSelf(a: Agent): string {
  const file = `${a.id}-${Date.now().toString(36)}.svg`
  svgFiles.set(file, data.drawnAvatar((Math.abs([...a.name].reduce((h, ch) => h * 31 + ch.charCodeAt(0), 7)) % 300) + 20))
  const url = `/avatars/${file}`
  const list = avatarHistory.get(a.id) ?? []
  const option: AgentAvatarOption = { url, kind: 'drawn', current: true, createdAt: new Date().toISOString() }
  avatarHistory.set(a.id, [option, ...list].slice(0, 12))
  a.avatar = url
  return url
}

/** A name from what the owner typed ("call you Maple", "Maple", "maple please") or a suggestion. */
function pickName(text: string): string {
  const m = text.match(/call (?:you|it)\s+([A-Za-zÀ-ÿ'-]{2,20})/i) ?? text.match(/^\s*([A-Za-zÀ-ÿ'-]{2,20})[.!]?\s*$/)
  const raw = m?.[1] ?? ''
  if (raw && !/^(yes|yeah|sure|ok|okay|hi|hello|hey|no)$/i.test(raw)) return raw[0].toUpperCase() + raw.slice(1).toLowerCase()
  return 'Maple'
}

function ownerNameFrom(text: string): string {
  const m = text.match(/(?:i'?m|i am|call me|name is)\s+([A-Za-zÀ-ÿ'-]{2,30})/i) ?? text.match(/^\s*([A-Za-zÀ-ÿ'-]{2,30})/)
  const raw = m?.[1] ?? 'friend'
  return raw[0].toUpperCase() + raw.slice(1)
}

async function setupRun(threadId: string, agent: Agent, text: string | null) {
  if (agent.setup) setupThreads.add(threadId)
  const t = log(threadId)
  t.running?.abort()
  const ctrl = new AbortController()
  t.running = ctrl
  const signal = ctrl.signal
  const runId = nid('r')
  const parts: MessagePart[] = []
  const say = (s: string) => streamText(threadId, runId, s, parts, signal)
  const selfEdit = () => {
    agent.selfEditedAt = new Date().toISOString()
    appEvent({ type: 'agents.changed' })
  }
  const action = async (part: ActionPart) => {
    const toolCallId = nid('tc')
    const args = { action: part.action, target: part.target, title: part.title, note: part.note }
    emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: 'show_action' })
    emit(threadId, runId, 'TOOL_CALL_ARGS', { toolCallId, delta: JSON.stringify(args) })
    emit(threadId, runId, 'TOOL_CALL_END', { toolCallId })
    custom(threadId, runId, 'igor.action', { runId, toolCallId, part })
    emit(threadId, runId, 'TOOL_CALL_RESULT', { toolCallId, messageId: nid('tr'), content: 'Shown', role: 'tool' })
    parts.push({ type: 'tool', toolCallId, name: 'show_action', args: JSON.stringify(args), result: 'Shown', status: 'done' }, part)
    await sleep(250, signal)
  }
  emit(threadId, runId, 'RUN_STARTED', { threadId, runId })
  custom(threadId, runId, 'igor.run', { runId, status: 'running' })
  appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  try {
    await sleep(700, signal)
    if (text === null) {
      await say(
        !agent.setup
          ? `Hi ${owner?.name ?? 'there'}, I’m ${agent.name}. Want me to look at your week and tell you what needs a bit of preparation?`
          : owner
            ? `Hi ${owner.name}! I’m your new assistant, fresh out of the box. What would you like a hand with? Once I know, we can pick a name for me.`
            : 'Hi! I’m your new assistant. I don’t have a name yet, and I’d like to get to know you first. What should I call you?',
      )
    } else if (!owner) {
      const name = ownerNameFrom(text)
      await tool(threadId, runId, 'set_owner_profile', { name }, 'Saved', parts, signal, 500)
      owner = { name, timezone: ownerTz, about: '', matrixUserId: null }
      appEvent({ type: 'profile.changed' })
      await say(`Nice to meet you, ${name}! What would you like help with: mail, your calendar, errands? And what should I be called? If nothing comes to mind, I like **Maple**.`)
    } else if (!agent.name) {
      const name = pickName(text)
      const description = 'Keeps your days on track: mail, calendar and errands.'
      await tool(threadId, runId, 'update_profile', { name, description }, 'Updated', parts, signal, 600)
      rename(agent, name)
      agent.description = description
      selfEdit()
      await say(`**${name}** it is. I’ve updated my profile. Want me to draw myself a picture?`)
    } else if (!agent.avatar) {
      custom(threadId, runId, 'igor.activity', 'Drawing a picture')
      const svg = '<svg …>'
      await tool(threadId, runId, 'update_profile', { avatar: { svg } }, 'Updated', parts, signal, 1400)
      custom(threadId, runId, 'igor.activity', null)
      drawSelf(agent)
      selfEdit()
      await say('There, that’s me. If you’d like a different look, just say so, or upload a picture on the side.\n\nI can do more once I can reach your things. Two to start with:')
      await action({ type: 'action', action: 'open_connector', target: 'calendar', title: 'Connect your calendar', note: 'So I can tell you what’s on and add things for you.' })
      await action({ type: 'action', action: 'connect_matrix', title: 'Chat with me on Matrix', note: 'Talk to me from Element or Beeper. Same conversation as here.' })
      await tool(threadId, runId, 'finish_setup', {}, 'Ready', parts, signal, 300)
      agent.setupReady = true
      appEvent({ type: 'agents.changed' })
      await say('That’s the basics. Tap **Done** whenever you’re ready, or keep tweaking things.')
    } else {
      const instructions = `${data.instructions[agent.id] ?? ''}\n- ${text.trim()}\n`
      await tool(threadId, runId, 'update_instructions', { instructions }, 'Updated', parts, signal, 600)
      data.instructions[agent.id] = instructions
      selfEdit()
      await say('Noted, I added that to my instructions.')
    }
    const message: Message = { id: nid('m'), threadId, role: 'assistant', parts, source: 'web', runId, createdAt: new Date().toISOString() }
    t.messages.push(message)
    custom(threadId, runId, 'igor.message', message)
    emit(threadId, runId, 'RUN_FINISHED', { threadId, runId, outcome: { type: 'success' } })
    custom(threadId, runId, 'igor.run', { runId, status: 'done' })
  } catch {
    emit(threadId, runId, 'RUN_FINISHED', { threadId, runId, outcome: { type: 'cancelled' } })
    custom(threadId, runId, 'igor.run', { runId, status: 'interrupted' })
  } finally {
    if (t.running === ctrl) t.running = null
    custom(threadId, runId, 'igor.activity', null)
    appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP

const app = new Hono()
const agentById = (id: string) => agents.find((a) => a.id === id)

app.post('/__mock/scenario/:name', (c) => {
  reset(c.req.param('name'))
  for (const type of ['agents.changed', 'computer.changed', 'connectors.changed', 'profile.changed']) appEvent({ type })
  return c.json({ ok: true })
})

/** Start a fake run without a user message (screenshots): POST /__mock/run/:threadId {text} */
app.post('/__mock/run/:threadId', async (c) => {
  const threadId = c.req.param('threadId')
  const agent = agents.find((a) => a.mainThreadId === threadId) ?? agents[0]
  const body = (await c.req.json().catch(() => ({}))) as { text?: string }
  void run(threadId, agent, body.text ?? '')
  return c.json({ ok: true })
})

/** The owner with `about` read from shared/USER.md, which memory edits can change too. */
const profile = (): OwnerProfile | null => (owner ? { ...owner, about: memory.get('shared/USER.md')?.content ?? '' } : null)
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
    pid: process.pid,
    background: true,
    startsAtLogin,
    machine: { name: 'Sam’s MacBook Air', os: 'mac', here: !process.env.MOCK_AWAY },
    address: `http://localhost:${PORT}`,
    publicUrl: remote.publicUrl || null,
    viewUrl: '/computer/',
    working,
    busy: working ? 'an assistant is working' : null,
    setUp: agents.some((a) => !a.setup),
  }
}
app.get('/api/service', (c) => c.json(serviceStatus()))
app.get('/api/news', (c) =>
  c.json(
    [...approvals.values()].flatMap(({ approval: a }) => {
      const agent = agents.find((x) => x.id === a.agentId)
      return agent && a.status === 'pending' ? [{ id: a.id, kind: 'approval', from: agent.name, text: a.title, path: `/a/${agent.slug}`, at: a.createdAt } satisfies News] : []
    }),
  ),
)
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
app.get('/api/setup', (c) =>
  c.json({
    ...data.setupState(
      agents.some((a) => !a.setup),
      agents,
      profile(),
      listConnectors(),
    ),
    matrixBots: listMatrix().map((m) => ({ id: m.id, userId: m.userId, inUseBy: m.inUseBy })),
    timezone: owner?.timezone ?? ownerTz,
  }),
)
app.put('/api/profile/timezone', async (c) => {
  const { timezone } = (await c.req.json()) as { timezone?: string }
  if (!timezone?.trim()) return c.json({ error: 'That timezone is not known.' }, 400)
  ownerTz = timezone.trim()
  if (owner) owner.timezone = ownerTz
  appEvent({ type: 'profile.changed' })
  return c.json({ timezone: ownerTz })
})
app.get('/api/profile', (c) => c.json(profile()))
app.put('/api/profile', async (c) => {
  const input = (await c.req.json()) as OwnerProfileInput
  const name = input.name?.trim()
  if (!name) return c.json({ error: 'Tell us what to call you.' }, 400)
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
app.get('/api/agents', (c) => c.json(agents))
app.post('/api/agents', async (c) => {
  const body = (await c.req.json()) as CreateAgentRequest
  if ('setup' in body && body.setup) {
    const brain = data.brains.find((b) => b.id === body.brain)
    if (!brain) return c.json({ error: 'Pick a brain.' }, 400)
    const id = nid('a-')
    const agent: Agent = {
      id,
      slug: `new-${id.slice(2, 8)}`,
      name: '',
      avatar: null,
      description: '',
      brain: brain.id,
      model: body.model ?? brain.defaultModel,
      effort: 'medium',
      approvals: 'smart',
      connectors: connectors.filter((x) => x.state === 'ready').map((x) => x.id),
      mainThreadId: nid('t-'),
      createdAt: new Date().toISOString(),
      setup: true,
      setupReady: false,
      selfEditedAt: null,
      previousSlugs: [],
    }
    data.instructions[agent.id] = DRAFT_INSTRUCTIONS
    if (!owner && body.timezone) ownerTz = body.timezone
    agents.push(agent)
    await sleep(500)
    appEvent({ type: 'agents.changed' })
    // it speaks first (once its brain is ready, like the real server)
    setTimeout(() => greet(agent), 600 * SPEED)
    return c.json(agent, 201)
  }
  const input = body as CreateAgentInput
  if (!input.name?.trim()) return c.json({ error: 'Give them a name.' }, 400)
  const slug = slugify(input.name)
  if (agents.some((a) => a.slug === slug)) return c.json({ error: `There's already an assistant called ${input.name}.` }, 409)
  const agent: Agent = {
    id: nid('a-'),
    slug,
    name: input.name.trim(),
    avatar: input.avatar ?? null,
    description: input.description,
    brain: input.brain,
    model: input.model ?? data.brains.find((b) => b.id === input.brain)!.defaultModel,
    effort: input.effort ?? 'medium',
    approvals: input.approvals ?? 'smart',
    connectors: input.connectors ?? connectors.filter((x) => x.state === 'ready').map((x) => x.id),
    mainThreadId: nid('t-'),
    createdAt: new Date().toISOString(),
    setup: false,
    setupReady: false,
    selfEditedAt: null,
    previousSlugs: [],
  }
  data.instructions[agent.id] = input.instructions || data.instructions['a-juniper']
  agents.push(agent)
  await new Promise((r) => setTimeout(r, 700))
  appEvent({ type: 'agents.changed' })
  // made in one go: it writes first
  if (input.hello) void setupRun(agent.mainThreadId, agent, null)
  return c.json(agent)
})
const detail = (a: Agent) => {
  const m = matrixAccounts.find((x) => x.agentId === a.id)
  return {
    agent: a,
    instructions: data.instructions[a.id] ?? '',
    matrix: m
      ? {
          botUserId: m.userId,
          roomId: a.setup ? null : '!abc:example.org',
          state: a.setup ? ('off' as const) : m.state,
          detail: a.setup ? 'Goes live once setup is done.' : m.detail,
        }
      : null,
  }
}
app.get('/api/agents/:id', (c) => {
  const a = agentById(c.req.param('id'))
  return a ? c.json(detail(a)) : c.json({ error: 'No such assistant.' }, 404)
})
app.patch('/api/agents/:id', async (c) => {
  const a = agentById(c.req.param('id'))
  if (!a) return c.json({ error: 'No such assistant.' }, 404)
  const input = (await c.req.json()) as UpdateAgentInput
  const { instructions, matrixBotId, setup, name, avatar, ...rest } = input
  if (name !== undefined && !name.trim()) return c.json({ error: 'Give your assistant a name.' }, 400)
  if (setup === false && !(name ?? a.name).trim()) return c.json({ error: 'Give your assistant a name first.' }, 400)
  if (matrixBotId) {
    const m = matrixAccounts.find((x) => x.id === matrixBotId)
    if (!m) return c.json({ error: 'No such Matrix account.' }, 404)
    if (m.agentId && m.agentId !== a.id) return c.json({ error: `${m.inUseBy ?? 'Another assistant'} already uses that Matrix account.` }, 409)
  }
  Object.assign(a, rest)
  if (name !== undefined) rename(a, name.trim())
  if (avatar !== undefined) setAvatar(a, avatar, 'uploaded')
  if (instructions !== undefined) data.instructions[a.id] = instructions
  if (matrixBotId !== undefined) {
    for (const m of matrixAccounts) if (m.agentId === a.id) m.agentId = null
    const m = matrixBotId ? matrixAccounts.find((x) => x.id === matrixBotId) : null
    if (m) m.agentId = a.id
  }
  if (setup === false) {
    a.setup = false
    a.setupReady = false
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
app.get('/avatars/:file', (c) => {
  const svg = svgFiles.get(c.req.param('file'))
  if (!svg) return c.json({ error: 'No such picture.' }, 404)
  return new Response(svg, {
    headers: {
      'content-type': 'image/svg+xml',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      'x-content-type-options': 'nosniff',
    },
  })
})
app.get('/api/agents/:id/tasks', (c) => c.json(data.tasks[c.req.param('id')] ?? []))
app.get('/api/agents/:id/schedules', (c) => c.json(schedules.filter((s) => s.agentId === c.req.param('id'))))
app.get('/api/agents/:id/watches', (c) => c.json(watches.filter((s) => s.agentId === c.req.param('id'))))
app.get('/api/agents/:id/todos', (c) => c.json(todos.filter((s) => s.agentId === c.req.param('id'))))
app.delete('/api/schedules/:id', (c) => ((schedules = schedules.filter((s) => s.id !== c.req.param('id'))), c.json({ ok: true })))
app.delete('/api/watches/:id', (c) => ((watches = watches.filter((s) => s.id !== c.req.param('id'))), c.json({ ok: true })))
app.patch('/api/todos/:id', async (c) => {
  const { done } = (await c.req.json()) as { done: boolean }
  const t = todos.find((x) => x.id === c.req.param('id'))
  if (!t) return c.json({ error: 'Gone.' }, 404)
  t.done = done
  t.doneAt = done ? new Date().toISOString() : null
  return c.json(t)
})

app.get('/api/threads/:id', (c) => {
  const id = c.req.param('id')
  const task = Object.values(data.tasks)
    .flat()
    .find((t) => t.id === id)
  if (task) return c.json(task)
  const agent = agents.find((a) => a.mainThreadId === id)
  if (!agent) return c.json({ error: 'No such thread.' }, 404)
  const t = log(id)
  return c.json({
    id,
    agentId: agent.id,
    kind: 'main',
    title: agent.name,
    parentThreadId: null,
    status: t.running ? 'running' : 'idle',
    createdAt: agent.createdAt,
    updatedAt: new Date().toISOString(),
  })
})
app.get('/api/threads/:id/messages', (c) => {
  const t = log(c.req.param('id'))
  const before = c.req.query('before')
  const limit = Number(c.req.query('limit') ?? 40)
  const list = before ? t.messages.filter((m) => m.createdAt < before) : t.messages
  const page = list.slice(-limit)
  // While a run is going, lastSeq points just before it so the client can replay the live turn.
  const runStart = t.running ? [...t.events].reverse().find((e) => e.type === 'RUN_STARTED') : undefined
  return c.json({ messages: page, hasMore: list.length > page.length, running: !!t.running, lastSeq: runStart ? runStart.seq - 1 : seq })
})
app.get('/api/threads/:id/stream', (c) => {
  const t = log(c.req.param('id'))
  const after = Number(c.req.query('after') ?? 0)
  return streamSSE(c, async (stream) => {
    const queue: ThreadEvent[] = t.events.filter((e) => e.seq > after)
    let wake: (() => void) | null = null
    const listener: Listener = (ev) => {
      queue.push(ev)
      wake?.()
    }
    t.listeners.add(listener)
    stream.onAbort(() => {
      t.listeners.delete(listener)
      wake?.()
    })
    let lastPing = Date.now()
    while (!stream.aborted) {
      while (queue.length) {
        const ev = queue.shift()!
        await stream.writeSSE({ id: String(ev.seq), event: 'message', data: JSON.stringify(ev) })
      }
      await new Promise<void>((r) => {
        wake = r
        setTimeout(r, 5000)
      })
      wake = null
      if (Date.now() - lastPing > 20_000) {
        await stream.write(': ping\n\n')
        lastPing = Date.now()
      }
    }
    t.listeners.delete(listener)
  })
})
app.post('/api/threads/:id/messages', async (c) => {
  const id = c.req.param('id')
  const { text, fileIds } = (await c.req.json()) as { text: string; fileIds?: string[] }
  const t = log(id)
  const agent = agents.find((a) => a.mainThreadId === id)
  if (!agent) return c.json({ error: 'No such thread.' }, 404)
  const parts: MessagePart[] = []
  for (const fid of fileIds ?? []) {
    const f = files.get(fid)
    if (f) parts.push({ type: 'file', fileId: fid, name: f.name, mime: f.mime, size: f.bytes.length })
  }
  if (text) parts.push({ type: 'text', text })
  const message: Message = { id: nid('m'), threadId: id, role: 'user', parts, source: 'web', runId: null, createdAt: new Date().toISOString() }
  t.messages.push(message)
  custom(id, null, 'igor.user_message', message)
  const brain = data.brains.find((b) => b.id === agent.brain)
  if (!t.running && brain && brain.state !== 'ready') {
    // like the real server: the turn fails and says why
    const notice: Message = {
      id: nid('m'),
      threadId: id,
      role: 'system',
      parts: [{ type: 'text', text: `${brain.name} is signed out — sign in again in Settings → Brains.` }],
      source: 'system',
      runId: null,
      createdAt: new Date().toISOString(),
    }
    setTimeout(() => {
      t.messages.push(notice)
      custom(id, null, 'igor.message', notice)
    }, 400)
    return c.json(message)
  }
  if (!t.running) void (agent.setup || setupThreads.has(id) ? setupRun(id, agent, text) : run(id, agent, text))
  return c.json(message)
})

/** A draft that hasn't said anything yet says hello, if its brain is ready. */
function greet(agent: Agent): boolean {
  const t = log(agent.mainThreadId)
  const ready = data.brains.find((b) => b.id === agent.brain)?.state === 'ready'
  if (!agent.setup || !ready || t.running || t.messages.some((m) => m.role === 'assistant')) return false
  void setupRun(agent.mainThreadId, agent, null)
  return true
}
app.post('/api/agents/:id/greet', (c) => {
  const a = agents.find((x) => x.id === c.req.param('id'))
  if (!a) return c.json({ error: 'Agent not found.' }, 404)
  if (!a.setup) return c.json({ error: 'Setup is already done.' }, 409)
  return c.json({ started: greet(a) })
})
app.post('/api/threads/:id/interrupt', (c) => {
  log(c.req.param('id')).running?.abort()
  return c.json({ ok: true })
})

app.post('/api/files', async (c) => {
  const body = await c.req.parseBody()
  const file = body.file
  if (!(file instanceof File)) return c.json({ error: 'No file.' }, 400)
  const id = nid('f')
  files.set(id, { name: file.name, mime: file.type || 'application/octet-stream', bytes: new Uint8Array(await file.arrayBuffer()) })
  return c.json({ id, name: file.name, mime: file.type, size: file.size })
})
app.get('/api/files/:id', (c) => {
  const f = files.get(c.req.param('id'))
  if (!f) return c.json({ error: 'No such file.' }, 404)
  return new Response(f.bytes as BodyInit, { headers: { 'content-type': f.mime } })
})
let voiceKey = ''
app.get('/api/voice-notes', (c) => c.json({ isSetUp: !!voiceKey }))
app.put('/api/voice-notes', async (c) => {
  const { key } = (await c.req.json()) as { key: string }
  await new Promise((r) => setTimeout(r, 500 * SPEED))
  if (key && !key.startsWith('gsk_')) return c.json({ error: "Groq doesn't accept this key. Copy it again, or make a new one." }, 400)
  voiceKey = key
  return c.json({ isSetUp: !!voiceKey })
})
app.post('/api/transcribe', async (c) => {
  await new Promise((r) => setTimeout(r, 800))
  return c.json({ text: 'remind me to water the plants tomorrow at nine' })
})

app.get('/api/approvals', (c) => {
  const agentId = c.req.query('agentId')
  return c.json([...approvals.values()].map((a) => a.approval).filter((a) => a.status === 'pending' && (!agentId || a.agentId === agentId)))
})
app.post('/api/approvals/:id', async (c) => {
  const entry = approvals.get(c.req.param('id'))
  if (!entry) return c.json({ error: 'That request is gone.' }, 404)
  const { approved } = (await c.req.json()) as { approved: boolean }
  if (entry.approval.status !== 'pending') return c.json(entry.approval)
  entry.approval = { ...entry.approval, status: approved ? 'approved' : 'denied', resolvedAt: new Date().toISOString(), resolvedVia: 'web' }
  custom(entry.approval.threadId, entry.approval.runId, 'igor.approval', entry.approval)
  appEvent({ type: 'approvals.changed', agentId: entry.approval.agentId })
  entry.resolve?.(approved)
  return c.json(entry.approval)
})

// ---- connectors -------------------------------------------------------------------------------

const connectorById = (id: string) => connectors.find((k) => k.id === id)
const listConnectors = () => connectors.map(data.toInfo)
const changed = () => appEvent({ type: 'connectors.changed' })
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A fake "throwaway connection": decides from the transport whether it works and which tools it has. */
async function fakeConnect(t: CustomTransport): Promise<ConnectorTestResult> {
  await sleep(1400)
  if (t.kind === 'url') {
    if (t.url.includes('fail') || t.url.includes('localhost:9')) return { ok: false, tools: [], error: `Nothing answered at ${new URL(t.url).host}. Is the server running?` }
    if (!Object.keys(t.headers).length && t.url.includes('auth')) return { ok: false, tools: [], error: 'The server said you need to sign in (401). Add the key it gave you as a header.' }
    return {
      ok: true,
      tools: [
        { name: 'search', description: 'Search the web.' },
        { name: 'fetch', description: 'Fetch a page as text.' },
      ],
      error: null,
    }
  }
  if (t.kind === 'npm' && /missing|404/.test(t.package)) return { ok: false, tools: [], error: `There's no package called ${t.package} on npm. Check its name.` }
  const known = ['npx', 'uvx', 'node', 'docker', 'bunx', 'python3']
  if (t.kind === 'command' && !known.includes(t.command)) return { ok: false, tools: [], error: `Couldn't start “${t.command}”: it isn't installed on this Mac.` }
  const words = t.kind === 'npm' ? [t.package, ...t.args] : t.args
  if (words.some((a) => a.includes('server-everything'))) {
    return {
      ok: true,
      tools: ['echo', 'add', 'longRunningOperation', 'printEnv', 'sampleLLM', 'getTinyImage', 'annotatedMessage', 'getResourceReference'].map((name) => ({
        name,
        description: `Demo tool ${name}.`,
      })),
      error: null,
    }
  }
  if (words.some((a) => a.includes('fail'))) return { ok: false, tools: [], error: 'It started but stopped right away: "Error: missing API key". Check its environment variables.' }
  return {
    ok: true,
    tools: [
      { name: 'search_notes', description: 'Search notes.' },
      { name: 'read_note', description: 'Read one note.' },
    ],
    error: null,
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
  const saved = (id && data.customSecrets[id]) || {}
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

app.get('/api/connectors', (c) => c.json(listConnectors()))
app.get('/api/connectors/:id', (c) => {
  const x = connectorById(c.req.param('id'))
  return x ? c.json(x) : c.json({ error: 'No such connector.' }, 404)
})
app.patch('/api/connectors/:id', async (c) => {
  const x = connectorById(c.req.param('id'))
  if (!x) return c.json({ error: 'No such connector.' }, 404)
  const body = (await c.req.json()) as { enabled?: boolean; name?: string; description?: string; transport?: unknown }
  if (!x.custom && (body.name !== undefined || body.description !== undefined || body.transport !== undefined)) {
    return c.json({ error: "Built-in connectors can't be renamed or rewired." }, 400)
  }
  if (body.name !== undefined) {
    if (!body.name.trim()) return c.json({ error: 'Give it a name.' }, 400)
    x.name = body.name.trim()
  }
  if (body.description !== undefined) x.description = body.description.trim()
  if (body.enabled !== undefined) {
    const orig = data.connectors.find((k) => k.id === x.id)
    x.state = body.enabled ? (orig && orig.state !== 'disabled' ? orig.state : 'ready') : 'disabled'
    if (body.enabled && orig) x.stateDetail = orig.stateDetail
    x.found = undefined
  }
  if (body.transport !== undefined) {
    const t = parseTransport(body.transport, true)
    if (typeof t === 'string') return c.json({ error: t }, 400)
    const { run, secrets } = mergeSecrets(x.id, t)
    data.customSecrets[x.id] = secrets
    x.transport = masked(run)
    x.state = x.state === 'disabled' ? 'disabled' : 'starting'
    applyConnectResult(x, await fakeConnect(run))
  }
  changed()
  return c.json(x)
})
app.put('/api/connectors/:id/settings', async (c) => {
  const x = connectorById(c.req.param('id'))
  if (!x) return c.json({ error: 'No such connector.' }, 404)
  if (x.custom) return c.json({ error: 'Connectors you added are set up under Connection.' }, 400)
  const { values } = (await c.req.json()) as { values?: Record<string, string | null> }
  if (!isRecord(values)) return c.json({ error: 'Nothing to save.' }, 400)
  for (const k of Object.keys(values)) if (!x.settings.some((f) => f.key === k)) return c.json({ error: `Unknown setting “${k}”.` }, 400)
  for (const f of x.settings) {
    const v = values[f.key]
    if (f.kind === 'secret') {
      if (v === '') f.isSet = false
      else if (typeof v === 'string') f.isSet = true
    } else if (v !== undefined) {
      f.value = v ? v : null
      f.isSet = !!v
    }
  }
  await sleep(900) // the fresh health check
  const missing = x.settings.find((f) => f.required && !f.isSet)
  if (x.state !== 'disabled') {
    x.state = missing ? 'needs_setup' : 'ready'
    x.stateDetail = missing ? `Add the ${missing.label.toLowerCase()} to connect.` : null
    if (x.id === 'beeper') {
      const connected = x.settings.some((f) => f.key === 'accessToken' && f.isSet)
      Object.assign(x, { state: connected ? 'ready' : 'needs_setup', stateDetail: connected ? null : "Beeper isn't connected yet.", connect: connected ? null : { state: 'needed', error: null } })
    }
  }
  changed()
  return c.json(x)
})
app.put('/api/connectors/:id/tools/:tool', async (c) => {
  const x = connectorById(c.req.param('id'))
  const t = x?.tools.find((k) => k.name === c.req.param('tool'))
  if (!x || !t) return c.json({ error: 'No such tool.' }, 404)
  const { policy } = (await c.req.json()) as { policy: ToolPolicy }
  if (!['default', 'ask', 'allow', 'off'].includes(policy)) return c.json({ error: 'Unknown choice.' }, 400)
  t.policy = policy
  changed()
  return c.json(x)
})
app.post('/api/connectors/test', async (c) => {
  const body = (await c.req.json()) as { id?: string; name?: string; transport?: unknown }
  const t = parseTransport(body.transport, !!body.id)
  if (typeof t === 'string') return c.json({ error: t }, 400)
  if (body.id && !connectorById(body.id)?.custom) return c.json({ error: 'No such connector.' }, 404)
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
  data.customSecrets[id] = secrets
  const x: ConnectorDetail = {
    id,
    name: body.name.trim(),
    description: body.description?.trim() ?? '',
    icon: 'plug',
    state: 'starting',
    stateDetail: null,
    capabilities: [],
    toolCount: 0,
    custom: true,
    configurable: true,
    settings: [],
    setupHint: null,
    tools: [],
    toolsKnown: false,
    transport: masked(run),
  }
  applyConnectResult(x, await fakeConnect(run))
  connectors.push(x)
  changed()
  return c.json(x, 201)
})
app.delete('/api/connectors/:id', (c) => {
  const x = connectorById(c.req.param('id'))
  if (!x) return c.json({ error: 'No such connector.' }, 404)
  if (!x.custom) return c.json({ error: "Built-in connectors can't be removed. Turn it off instead." }, 400)
  connectors = connectors.filter((k) => k.id !== x.id)
  delete data.customSecrets[x.id]
  for (const a of agents) a.connectors = a.connectors.filter((k) => k !== x.id)
  changed()
  appEvent({ type: 'agents.changed' })
  return c.json({ ok: true })
})
// Set up: a fake download that walks through the real steps; the first try of a fresh mock fails once
app.post('/api/connectors/:id/install', async (c) => {
  const x = connectorById(c.req.param('id'))
  if (!x) return c.json({ error: 'No such connector.' }, 404)
  if (!x.installable) return c.json({ error: `${x.name} has nothing to download.` }, 400)
  if (x.install?.state === 'installing') return c.json(x)
  const steps = ['Downloading GoogleFindMyTools', 'Preparing Python', 'Installing its Python packages']
  const set = (install: NonNullable<ConnectorDetail['install']>, patch: Partial<ConnectorDetail> = {}) => {
    Object.assign(x, { install, ...patch })
    changed()
  }
  set({ state: 'installing', step: 'Starting', error: null }, { state: 'starting', stateDetail: 'Setting up: Starting…' })
  void (async () => {
    for (const step of steps) {
      await sleep(1800)
      set({ state: 'installing', step, error: null }, { stateDetail: `Setting up: ${step}…` })
    }
    await sleep(2200)
    if (!installFailedOnce) {
      installFailedOnce = true
      return set(
        { state: 'failed', step: null, error: "Installing its Python packages didn't work: Could not connect to pypi.org." },
        { state: 'needs_setup', stateDetail: `${x.name} needs a one-time download before it can work. Press Set up.` },
      )
    }
    set({ state: 'installed', step: null, error: null }, { state: 'needs_setup', stateDetail: `${x.name} is signed out of Google.`, setupHint: "Signing in to Google can't be done from igor yet." })
  })()
  return c.json(x)
})
// Connect: the OK arrives after a while. Clearing Beeper's access token shows the button again.
let connecting = 0
app.post('/api/connectors/:id/connect', async (c) => {
  const x = connectorById(c.req.param('id'))
  if (!x?.connect) return c.json({ error: 'No such connector.' }, 404)
  const mine = ++connecting
  x.connect = { state: 'waiting', error: null }
  changed()
  void sleep(6000).then(() => {
    if (mine !== connecting) return
    const token = x.settings.find((f) => f.key === 'accessToken')
    if (token) token.isSet = true
    Object.assign(x, { connect: null, state: 'ready', stateDetail: null })
    changed()
  })
  return c.json(x)
})
app.delete('/api/connectors/:id/connect', (c) => {
  const x = connectorById(c.req.param('id'))
  if (!x) return c.json({ error: 'No such connector.' }, 404)
  connecting++
  if (x.connect) x.connect = { state: 'needed', error: null }
  changed()
  return c.json(x)
})
app.post('/api/connectors/:id/check', async (c) => {
  await sleep(1200)
  const x = connectorById(c.req.param('id'))
  return x ? c.json(x) : c.json({ error: 'No such connector.' }, 404)
})
app.get('/api/brains', (c) => c.json(brainsNow()))
// Claude: a link, then any code with a # in it works
app.get('/api/brains/claude/login', (c) => c.json(claudeLogin))
app.post('/api/brains/claude/login', async (c) => {
  await sleep(600)
  claudeLogin ??= { url: 'https://claude.com/cai/oauth/authorize?code=true', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() }
  return c.json(claudeLogin)
})
app.post('/api/brains/claude/login/code', async (c) => {
  const { code } = (await c.req.json()) as { code: string }
  if (!/^[^#\s]+#[^#\s]+$/.test(code)) return c.json({ error: "That isn't the whole code: it has two parts with a # in between. Copy all of it from the page and paste it again." }, 400)
  await sleep(600)
  claudeLogin = null
  Object.assign(claudeBrain(), { state: 'ready', detail: null })
  appEvent({ type: 'brains.changed' })
  for (const a of agents) greet(a)
  return c.json(claudeBrain())
})
app.delete('/api/brains/claude/login', (c) => {
  claudeLogin = null
  return c.json({ ok: true })
})
app.get('/api/brains/chatgpt/login', (c) => c.json(chatgptLogin))
app.post('/api/brains/chatgpt/login', async (c) => {
  if (chatgptBrain().state !== 'signed_out') return c.json({ error: 'ChatGPT is already signed in.' }, 409)
  await sleep(600)
  if (!chatgptLogin) {
    chatgptLogin = { url: 'https://auth.openai.com/codex/device', code: 'Q7RZ-K2M4P', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() }
    Object.assign(chatgptBrain(), { detail: 'Signing in to ChatGPT…' })
    chatgptTimer = setTimeout(() => {
      chatgptLogin = null
      Object.assign(chatgptBrain(), { state: 'ready', detail: null })
      appEvent({ type: 'brains.changed' })
      for (const a of agents) greet(a)
    }, 20_000 * SPEED)
    appEvent({ type: 'brains.changed' })
  }
  return c.json(chatgptLogin)
})

// ---- matrix accounts -------------------------------------------------------------------------

/** The accounts with who uses them; drafts don't count as using one until they're done. */
function listMatrix(): MatrixAccount[] {
  return matrixAccounts.map((m) => {
    const a = m.agentId ? agentById(m.agentId) : undefined
    const ownerId = profile()?.matrixUserId
    return {
      ...m,
      agentId: a ? a.id : null,
      inUseBy: a ? a.name || 'New assistant' : null,
      state: !a || a.setup ? 'off' : !ownerId ? 'error' : m.state,
      detail: a && !a.setup && !ownerId ? 'Add your Matrix ID first, so it knows whom to talk to.' : m.detail,
    }
  })
}
app.get('/api/matrix/accounts', (c) => c.json(listMatrix()))
let matrixApprovals = 0
app.post('/api/matrix/accounts', async (c) => {
  const input = (await c.req.json()) as AddMatrixAccountInput
  const username = input.username?.trim()
  if (!username || !input.password) return c.json({ error: 'Type the username and password.' }, 400)
  let server: URL
  try {
    const hs = (input.homeserver?.trim() || 'https://matrix-client.matrix.org').replace(/\/+$/, '')
    server = new URL(hs.includes('://') ? hs : `https://${hs}`)
  } catch {
    return c.json({ error: 'That homeserver address doesn’t look right.' }, 400)
  }
  await sleep(1500)
  if (server.host.includes('nope') || server.host.includes('offline')) return c.json({ error: `Couldn’t reach ${server.host}. Check the address and try again.` }, 400)
  if (input.password === 'wrong') return c.json({ error: 'That username and password didn’t work. Check them and try again.' }, 400)
  const domain = server.host === 'matrix-client.matrix.org' ? 'matrix.org' : server.host.replace(/^matrix\./, '')
  const userId = username.startsWith('@') ? username : `@${username}:${domain}`
  if (matrixAccounts.some((m) => m.userId === userId)) return c.json({ error: 'That Matrix account is already added.' }, 409)
  // a name with "used" in it has encryption from another app (its recovery key: "right"); starting over wants an OK once
  if (username.includes('used')) {
    const how = input.encryption
    if (!how) return c.json({ error: 'This account was used in another app before, which set up its encryption.', needs: { kind: 'encryption', recoveryKey: !username.includes('nokey') } }, 409)
    if ('recoveryKey' in how && how.recoveryKey !== 'right')
      return c.json({ error: "That isn't the recovery key of this account. Check it and try again.", needs: { kind: 'encryption', recoveryKey: true } }, 409)
    if ('startOver' in how && ++matrixApprovals % 3)
      return c.json({ error: 'The server wants your OK for new encryption keys.', needs: { kind: 'approval', url: 'https://account.matrix.org/account/?action=org.matrix.cross_signing_reset' } }, 409)
  }
  const account: MatrixAccount = { id: nid('mx-'), userId, homeserver: server.origin, agentId: null, inUseBy: null, state: 'off', detail: null }
  matrixAccounts.push(account)
  appEvent({ type: 'agents.changed' })
  return c.json(
    listMatrix().find((m) => m.id === account.id),
    201,
  )
})
app.delete('/api/matrix/accounts/:id', async (c) => {
  const m = matrixAccounts.find((x) => x.id === c.req.param('id'))
  if (!m) return c.json({ error: 'No such Matrix account.' }, 404)
  await sleep(600)
  matrixAccounts = matrixAccounts.filter((x) => x.id !== m.id)
  appEvent({ type: 'agents.changed' })
  return c.json({ ok: true })
})

app.get('/api/computer', (c) => {
  const active = [...takeovers.values()].find((t) => t.status === 'requested' || t.status === 'active') ?? null
  const setup = mockSetup()
  if (setup) return c.json({ state: 'starting', detail: 'Getting the computer ready (first time only)', setup, viewUrl: null, takeover: null, image: mockImageStatus() })
  if (setupAt === 'failed') return c.json({ state: 'stopped', detail: "The computer image isn't ready: couldn't download it (no internet connection).", viewUrl: null, takeover: null })
  if (!mockComputerOn()) return c.json({ state: 'stopped', detail: null, viewUrl: '/computer/', takeover: null, image: mockImageStatus() })
  return c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: active, image: mockImageStatus() })
})
/** screenshots of the computer being off: POST /__mock/computer/off (or on) */
app.post('/__mock/computer/:state', (c) => {
  const state = c.req.param('state')
  setupAt = state === 'failed' ? 'failed' : null
  setMockComputerOn(state !== 'off')
  appEvent({ type: 'computer.changed' })
  return c.json({ ok: true })
})
app.post('/api/computer/start', (c) => {
  setMockComputerOn(true)
  if (setupAt === 'failed') {
    setupAt = Date.now()
    return c.json({ state: 'starting', detail: null, setup: mockSetup(), viewUrl: null, takeover: null })
  }
  return c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: null, image: mockImageStatus() })
})
app.post('/api/computer/rollback', (c) => c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: null, image: mockImageStatus() }))
// Terminal (WebSocket, attached below) · Files · Health · What it sees
registerComputerMock(
  app,
  (id) => agentById(id)?.name ?? null,
  () => appEvent({ type: 'agents.changed' }),
)
app.get('/api/takeovers/:token', (c) => {
  const t = takeovers.get(c.req.param('token'))
  if (t) return c.json(t)
  if (c.req.param('token') === 'demo') {
    const demo: Takeover = {
      id: 'demo',
      agentId: 'a-juniper',
      threadId: 't-juniper',
      reason: 'The train site wants a captcha before showing seats. Solve it and press Done.',
      status: 'requested',
      url: '/takeover/demo',
      createdAt: new Date().toISOString(),
    }
    takeovers.set('demo', demo)
    return c.json(demo)
  }
  return c.json({ error: 'This link has expired.' }, 404)
})
app.post('/api/takeovers/:token/done', async (c) => {
  const t = takeovers.get(c.req.param('token'))
  if (!t) return c.json({ error: 'This link has expired.' }, 404)
  const { outcome } = (await c.req.json()) as { outcome: 'done' | 'cant' }
  t.status = outcome === 'done' ? 'done' : 'cancelled'
  custom(t.threadId, null, 'igor.takeover', t)
  appEvent({ type: 'computer.changed' })
  return c.json(t)
})

app.get('/api/memory', (c) => c.json([...memory.values()].map((m) => m.file)))
app.get('/api/memory/file', (c) => {
  const m = memory.get(c.req.query('path') ?? '')
  return m ? c.json({ path: m.file.path, content: m.content }) : c.json({ error: 'No such note.' }, 404)
})
app.put('/api/memory/file', async (c) => {
  const { path, content } = (await c.req.json()) as { path: string; content: string }
  const title = content.match(/^#\s+(.+)$/m)?.[1] ?? path.split('/').pop()!.replace(/\.md$/, '')
  const file = { path, scope: path.startsWith('shared/') ? ('shared' as const) : ('agent' as const), title, size: content.length, updatedAt: new Date().toISOString() }
  memory.set(path, { file, content })
  return c.json(file)
})
app.delete('/api/memory/file', (c) => {
  memory.delete(c.req.query('path') ?? '')
  return c.json({ ok: true })
})

app.get('/api/events', (c) =>
  streamSSE(c, async (stream) => {
    const queue: unknown[] = []
    let wake: (() => void) | null = null
    const l = (ev: unknown) => {
      queue.push(ev)
      wake?.()
    }
    appListeners.add(l)
    stream.onAbort(() => {
      appListeners.delete(l)
      wake?.()
    })
    while (!stream.aborted) {
      while (queue.length) await stream.writeSSE({ event: 'message', data: JSON.stringify(queue.shift()) })
      await new Promise<void>((r) => {
        wake = r
        setTimeout(r, 20_000)
      })
      wake = null
      if (!queue.length && !stream.aborted) await stream.write(': ping\n\n')
    }
    appListeners.delete(l)
  }),
)

// A stand-in for the live desktop view.
app.get('/computer/*', (c) => c.html(FAKE_DESKTOP))

const FAKE_DESKTOP = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
html,body{margin:0;height:100%;font-family:system-ui,sans-serif;overflow:hidden}
body{background:radial-gradient(120% 90% at 20% 10%,#3b4a6b 0%,#1d2333 55%,#121520 100%)}
.bar{position:absolute;top:0;left:0;right:0;height:28px;background:rgba(15,17,24,.85);color:#cfd3dc;font-size:12px;display:flex;align-items:center;gap:14px;padding:0 12px}
.win{position:absolute;left:8%;top:12%;width:72%;height:72%;background:#f6f6f4;border-radius:10px;box-shadow:0 30px 80px rgba(0,0,0,.5);overflow:hidden}
.chrome{height:38px;background:#e6e5e1;display:flex;align-items:center;gap:8px;padding:0 12px}
.dot{width:11px;height:11px;border-radius:50%}
.url{flex:1;margin-left:16px;height:24px;border-radius:12px;background:#fff;color:#666;font-size:12px;display:flex;align-items:center;padding:0 12px}
.page{padding:32px 40px;color:#222}
.h{font-size:22px;font-weight:600;margin-bottom:18px}
.cap{width:300px;border:1px solid #ccc;border-radius:6px;padding:14px;background:#fff;display:flex;align-items:center;gap:12px;font-size:14px}
.box{width:24px;height:24px;border:2px solid #999;border-radius:3px}
.row{height:12px;border-radius:6px;background:#e3e2de;margin:12px 0;width:60%}
</style></head><body><div class="bar"><b>Activities</b><span>Chromium</span><span style="margin-left:auto">Sun 6 Dec 09:41</span></div>
<div class="win"><div class="chrome"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><div class="url">https://trains.example.com/journeys</div></div>
<div class="page"><div class="h">Porto → Lisbon · 16 Jan</div><div class="row"></div><div class="row" style="width:45%"></div><div class="row" style="width:52%"></div><br><div class="cap"><div class="box"></div>I'm not a robot</div></div></div></body></html>`

const server = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () => {
  console.log(`mock igor API on http://127.0.0.1:${PORT}`)
})
attachMockTerminal(server as unknown as import('node:http').Server)
