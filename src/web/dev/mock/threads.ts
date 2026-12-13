// Chats and background tasks, and turns that are only made up. The text of a message picks one:
//   contains "email" or "send" → tool steps, then an approval card that waits for an answer
//   contains "captcha" or "book" → asks for your hands (takeover)
//   anything else → thinking, two tool steps, streamed answer
import type { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { PostMessageInput } from '../../../shared/api'
import { toolWords } from '../../../shared/tool-labels'
import type { Agent, Approval, Message, MessagePart, News, Takeover, Thread, ThreadEvent } from '../../../shared/types'
import { agents } from './agents'
import { approvals } from './approvals'
import { brainById } from './brains'
import { takeovers } from './computer'
import { connectors } from './connectors'
import { files } from './files'
import { profile } from './settings'
import { ago, appEvent, nid, sleep } from './state'

type Listener = (ev: ThreadEvent) => void
interface ThreadLog {
  events: ThreadEvent[]
  listeners: Set<Listener>
  messages: Message[]
  running: AbortController | null
}

export let threads = new Map<string, ThreadLog>()

export function resetThreads() {
  for (const t of threads.values()) t.running?.abort()
  threads = new Map()
}

let msgSeq = 0
const mid = () => `m${++msgSeq}`

function seedMessages(threadId: string): Message[] {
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

const tasks: Record<string, Thread[]> = {
  'a-juniper': [
    { id: 'tt-1', agentId: 'a-juniper', kind: 'task', title: 'Watching for the headphones refund', parentThreadId: 't-juniper', status: 'running', createdAt: ago(90), updatedAt: ago(2) },
    { id: 'tt-2', agentId: 'a-juniper', kind: 'task', title: 'Morning briefing', parentThreadId: 't-juniper', status: 'idle', createdAt: ago(60 * 9), updatedAt: ago(60 * 9 - 2) },
    { id: 'tt-3', agentId: 'a-juniper', kind: 'task', title: 'Compare flights to Lisbon for January', parentThreadId: 't-juniper', status: 'idle', createdAt: ago(60 * 30), updatedAt: ago(60 * 29) },
  ],
}

function taskMessages(threadId: string): Message[] {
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

function log(threadId: string): ThreadLog {
  let t = threads.get(threadId)
  if (!t) {
    const messages = threadId.startsWith('tt-') ? taskMessages(threadId) : seedMessages(threadId)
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
export const custom = (threadId: string, runId: string | null, name: string, value: unknown) => emit(threadId, runId, 'CUSTOM', { name, value })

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

/** how a call of one of the connectors' tools reads, as igor says it when the call starts */
function wordsOf(name: string) {
  const [from, ...rest] = name.split('_')
  const c = connectors.find((c) => c.id === from)
  return c && { ...toolWords(rest.join('_'), c.name), from }
}

async function tool(threadId: string, runId: string, name: string, args: unknown, result: string, parts: MessagePart[], signal: AbortSignal, ms = 700) {
  const toolCallId = nid('tc')
  const words = wordsOf(name)
  emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: name, words })
  emit(threadId, runId, 'TOOL_CALL_ARGS', { toolCallId, delta: JSON.stringify(args) })
  emit(threadId, runId, 'TOOL_CALL_END', { toolCallId })
  await sleep(ms, signal)
  emit(threadId, runId, 'TOOL_CALL_RESULT', { toolCallId, messageId: nid('tr'), content: result, role: 'tool' })
  parts.push({ type: 'tool', toolCallId, name, words, args: JSON.stringify(args), result, status: 'done' })
}

interface Script {
  threadId: string
  runId: string
  agent: Agent
  parts: MessagePart[]
  signal: AbortSignal
  text: string
}

/** a new assistant's first words */
async function hello({ threadId, runId, agent, parts, signal }: Script) {
  await sleep(700, signal)
  await streamText(threadId, runId, `Hi ${profile()?.name ?? 'there'}, I’m ${agent.name}. Want me to look at your week and tell you what needs a bit of preparation?`, parts, signal)
}

async function work({ threadId, runId, agent, parts, signal, text }: Script) {
  const lower = text.toLowerCase()
  await sleep(500, signal)
  const thinkId = nid('th')
  emit(threadId, runId, 'REASONING_MESSAGE_START', { messageId: thinkId, role: 'reasoning' })
  const thought = `${profile()?.name ?? 'The user'} wants this handled end to end. Check mail first, then the calendar, then answer in one short message.`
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
    const words = { doing: 'Sending an email', done: 'Sent an email', from: 'mail' }
    emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: 'mail_send', words })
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
    parts.push({ type: 'tool', toolCallId, name: 'mail_send', words, args: JSON.stringify(args), result, status: ok ? 'done' : 'denied' })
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
}

/** `text`: null when it's just made, and says hello */
export async function run(threadId: string, agent: Agent, text: string | null) {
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
  try {
    await (text === null ? hello : work)({ threadId, runId, agent, parts, signal, text: text ?? '' })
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

export function threadRoutes(app: Hono) {
  /** start a fake run without a message: POST /__mock/run/:threadId {text} */
  app.post('/__mock/run/:threadId', async (c) => {
    const threadId = c.req.param('threadId')
    const agent = agents.find((a) => a.mainThreadId === threadId) ?? agents[0]
    const body = (await c.req.json().catch(() => ({}))) as { text?: string }
    void run(threadId, agent, body.text ?? '')
    return c.json({ ok: true })
  })
  app.get('/api/news', (c) =>
    c.json(
      [...approvals.values()].flatMap(({ approval: a }) => {
        const agent = agents.find((x) => x.id === a.agentId)
        return agent && a.status === 'pending' ? [{ id: a.id, kind: 'approval', from: agent.name, text: a.title, path: `/a/${agent.slug}`, at: a.createdAt } satisfies News] : []
      }),
    ),
  )
  app.get('/api/agents/:id/tasks', (c) => c.json(tasks[c.req.param('id')] ?? []))
  app.get('/api/threads/:id', (c) => {
    const id = c.req.param('id')
    const task = Object.values(tasks)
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
      // the mock was started again: like the real one when its log doesn't go on from there
      if (after > seq) await stream.writeSSE({ event: 'reset', data: '{}' })
      let lastPing = Date.now()
      let ready = false
      while (!stream.aborted) {
        while (queue.length) {
          const ev = queue.shift()!
          await stream.writeSSE({ id: String(ev.seq), event: 'message', data: JSON.stringify(ev) })
        }
        if (!ready) await stream.writeSSE({ event: 'ready', data: JSON.stringify({ lastSeq: seq }) })
        ready = true
        await new Promise<void>((r) => {
          wake = r
          setTimeout(r, 5000)
        })
        wake = null
        if (Date.now() - lastPing > 20_000) {
          await stream.writeSSE({ event: 'ping', data: '{}' })
          lastPing = Date.now()
        }
      }
      t.listeners.delete(listener)
    })
  })
  app.post('/api/threads/:id/messages', async (c) => {
    const id = c.req.param('id')
    const { id: messageId, text, fileIds } = (await c.req.json()) as PostMessageInput
    const t = log(id)
    const before = t.messages.find((m) => m.id === messageId)
    if (before) return c.json(before)
    const agent = agents.find((a) => a.mainThreadId === id)
    if (!agent) return c.json({ error: 'No such thread.' }, 404)
    const parts: MessagePart[] = []
    for (const fid of fileIds ?? []) {
      const f = files.get(fid)
      if (f) parts.push({ type: 'file', fileId: fid, name: f.name, mime: f.mime, size: f.bytes.length })
    }
    if (text) parts.push({ type: 'text', text })
    const message: Message = { id: messageId ?? nid('m'), threadId: id, role: 'user', parts, source: 'web', runId: null, createdAt: new Date().toISOString() }
    t.messages.push(message)
    custom(id, null, 'igor.user_message', message)
    const brain = brainById(agent.brain)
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
    if (!t.running) void run(id, agent, text)
    return c.json(message)
  })

  app.post('/api/threads/:id/interrupt', (c) => {
    log(c.req.param('id')).running?.abort()
    return c.json({ ok: true })
  })
}
