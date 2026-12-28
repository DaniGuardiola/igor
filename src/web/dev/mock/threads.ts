// Chats and background tasks, and turns that are only made up. The text of a message picks one:
//   contains "email" or "send" → tool steps, then an approval card that waits for an answer
//   contains "captcha" or "book" → asks for your hands (takeover)
//   contains "thanks" → a reaction to it, and no words
//   contains "weekend" → a few short messages, with work between them
//   anything else → thinking, two tool steps, streamed answer
// 👍 (or another yes or no) on the last thing it said starts a turn too.
// What was said before is in talk.ts; background tasks are in tasks.ts.
import type { Hono } from 'hono'
import { SEARCH_PAGE } from '../../../shared/api'
import type { MessagesPage, PostMessageInput, ReactionInput, TurnOutcome } from '../../../shared/api'
import { asEmoji, isAnswer } from '../../../shared/emoji'
import { asPieces } from '../../../shared/pieces'
import { reactionsOf, toggled, withReactions } from '../../../shared/reactions'
import { findThings } from '../../../server/things'
import { excerpt, oneLine, replyPart, searchText, searchWords } from '../../../server/threads/visible'
import type { Agent, Message, MessagePart, News, SearchHit, SearchResult, Thread, ThreadEvent } from '../../../shared/types'
import { agents } from './agents'
import { answeredIn, approvals, askFor } from './approvals'
import { brainById } from './brains'
import { CAPTCHA, requestTakeover } from './computer'
import { wordsOf } from './connectors'
import { files } from './files'
import { notesOf } from './memory'
import { plansOf } from './plans'
import { profile } from './settings'
import { appEvent, eventStream, nid, sleep } from './state'
import { CALL, message, READ, said } from './talk'
import { taskById, taskChanged, tasks, taskSent, taskTalk } from './tasks'

type Listener = (ev: ThreadEvent) => void
interface ThreadLog {
  events: ThreadEvent[]
  listeners: Set<Listener>
  messages: Message[]
  outcomes: Record<string, TurnOutcome>
  /** the turn that's going, and what it has so far */
  running: { runId: string; abort(): void; parts: MessagePart[]; quiet?: boolean } | null
}

export let threads = new Map<string, ThreadLog>()

/** when the owner last looked at a main chat */
let readAt: Record<string, string> = {}

export function resetThreads() {
  for (const t of threads.values()) t.running?.abort()
  threads = new Map()
  readAt = { ...READ }
}

function log(threadId: string): ThreadLog {
  let t = threads.get(threadId)
  if (!t) {
    const task = taskById(threadId)
    t = { events: [], listeners: new Set(), messages: task ? taskTalk(task) : said(threadId), outcomes: {}, running: null }
    // one that was going when the mock started: until it's stopped
    if (task?.lastRun?.status === 'running') t.running = { runId: `r-${task.id}`, parts: [], abort: () => stopped(task) }
    threads.set(threadId, t)
  }
  return t
}

function interrupted(threadId: string, runId: string) {
  const at = new Date().toISOString()
  log(threadId).outcomes[runId] = { status: 'interrupted', error: null, at }
  custom(threadId, runId, 'igor.run', { runId, status: 'interrupted', at })
}

function stopped(task: Thread) {
  log(task.id).running = null
  Object.assign(task, { status: 'idle', lastRun: { ...task.lastRun, status: 'stopped', waitingFor: null, endedAt: new Date().toISOString() } })
  interrupted(task.id, `r-${task.id}`)
  taskChanged(task)
}

/** the assistant a main chat or a task belongs to */
const agentOf = (threadId: string) => agents.find((a) => a.mainThreadId === threadId || a.id === taskById(threadId)?.agentId)

const unreadOf = (threadId: string) => log(threadId).messages.filter((m) => m.role === 'assistant' && m.createdAt > (readAt[threadId] ?? '') && oneLine(m.parts))

function main(agent: Agent): Thread {
  const id = agent.mainThreadId
  const t = log(id)
  const last = t.messages.findLast((m) => m.role !== 'system' && oneLine(m.parts))
  return {
    id,
    agentId: agent.id,
    kind: 'main',
    title: agent.name,
    parentThreadId: null,
    status: t.running ? 'running' : 'idle',
    unread: unreadOf(id).length,
    working: tasks.filter((t) => t.agentId === agent.id && t.status === 'running').length,
    quiet: !!t.running?.quiet,
    last: last ? { text: oneLine(last.parts), at: last.createdAt, role: last.role === 'user' ? 'user' : 'assistant' } : null,
    from: null,
    lastRun: null,
    createdAt: agent.createdAt,
    updatedAt: t.messages.at(-1)?.createdAt ?? agent.createdAt,
  }
}

/** Put a message in a chat, as it comes there. */
export function say(threadId: string, m: Message, isEnd = false) {
  const { messages, running } = log(threadId)
  messages.push(m)
  // sent on the way by the turn that goes, as opposed to what that comes to
  const isSent = m.role === 'assistant' && running?.runId === m.runId && !isEnd
  if (isSent) running.parts.push({ type: 'interjection', messageId: m.id })
  custom(threadId, m.runId, m.role === 'user' ? 'igor.user_message' : isSent ? 'igor.sent' : 'igor.message', m)
  const agent = agentOf(threadId)
  if (agent) appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
}

function react(threadId: string, messageId: string, emoji: string, on: boolean, part?: number): Message {
  const { messages, running } = log(threadId)
  const at = messages.findIndex((m) => m.id === messageId)
  const before = reactionsOf(messages[at]!.parts)
  const reactions = toggled(before, emoji, part, on)
  if (reactions === before) return messages[at]!
  messages[at] = withReactions(messages[at]!, reactions)
  custom(threadId, running?.runId ?? null, 'igor.reaction', { messageId, reactions })
  return messages[at]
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

async function tool(threadId: string, runId: string, name: string, args: unknown, result: string, parts: MessagePart[], signal: AbortSignal, ms = 700) {
  const toolCallId = nid('tc')
  const words = wordsOf(name)
  emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: name, words })
  emit(threadId, runId, 'TOOL_CALL_ARGS', { toolCallId, delta: JSON.stringify(args) })
  emit(threadId, runId, 'TOOL_CALL_END', { toolCallId })
  // it's there from its start, as the real one stores it: what the owner writes meanwhile comes after it
  const part: MessagePart = { type: 'tool', toolCallId, name, words, args: JSON.stringify(args), result: 'Stopped', status: 'error' }
  parts.push(part)
  await sleep(ms, signal)
  emit(threadId, runId, 'TOOL_CALL_RESULT', { toolCallId, messageId: nid('tr'), content: result, role: 'tool' })
  Object.assign(part, { result, status: 'done' })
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

/** the owner answered with a reaction */
async function answered({ threadId, runId, agent, parts, signal, text }: Script) {
  await sleep(1200, signal)
  log(threadId).running!.quiet = false
  custom(threadId, runId, 'igor.run', { runId, status: 'running' })
  appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  await streamText(threadId, runId, text.startsWith('👎') ? 'Ok, I’ll leave it.' : 'On it. I’ll tell you when it’s done.', parts, signal)
}

async function work({ threadId, runId, agent, parts, signal, text }: Script) {
  const lower = text.toLowerCase()
  await sleep(500, signal)
  if (lower.includes('thanks')) {
    const theirs = log(threadId).messages.findLast((m) => m.role === 'user')
    if (theirs) react(threadId, theirs.id, '❤️', true)
    return tool(threadId, runId, 'react', { emoji: '❤️' }, 'Done', parts, signal, 300)
  }
  if (lower.includes('weekend')) {
    await streamText(threadId, runId, 'Let me look.', parts, signal)
    await tool(threadId, runId, 'calendar_list_events', { query: 'the weekend' }, '1 event: tennis, Sunday 10:00', parts, signal, 1500)
    await streamText(threadId, runId, 'Saturday is free!', parts, signal)
    await streamText(threadId, runId, 'On Sunday there’s only tennis at **10:00**.', parts, signal)
    await tool(threadId, runId, 'web_search', { query: 'weather this weekend' }, 'Sunny, 17°', parts, signal, 1500)
    return streamText(threadId, runId, 'And it’s going to be sunny, 17°.', parts, signal)
  }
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
  await tool(threadId, runId, 'mail_search', { query: 'from:riley dinner friday' }, '2 mails from Riley, latest yesterday 21:14: "Is Friday still on?"', parts, signal, 1100)
  custom(threadId, runId, 'igor.activity', 'Looking at your calendar')
  await tool(threadId, runId, 'calendar_list_events', { query: 'Friday evening' }, 'Free after 19:00. Tennis 18:00–19:00.', parts, signal, 900)

  if (lower.includes('email') || lower.includes('send')) {
    const toolCallId = nid('tc')
    const args = { to: 'riley@example.com', subject: 'Re: Friday', body: 'Sure! Friday at 21:00 works. I booked Corner Bistro for two, see you there.' }
    const words = wordsOf('mail_send')
    emit(threadId, runId, 'TOOL_CALL_START', { toolCallId, toolCallName: 'mail_send', words })
    emit(threadId, runId, 'TOOL_CALL_ARGS', { toolCallId, delta: JSON.stringify(args) })
    emit(threadId, runId, 'TOOL_CALL_END', { toolCallId })
    custom(threadId, runId, 'igor.activity', 'Waiting for your OK')
    const ok = await askFor(agent, threadId, { runId, signal })
    const result = ok ? `Sent.\nMessage-ID <${crypto.randomUUID()}@example.com>` : 'Declined'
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
    await tool(threadId, runId, 'computer_request_human', { reason: CAPTCHA }, 'Link sent', parts, signal, 300)
    requestTakeover(agent, threadId, runId)
    await streamText(threadId, runId, 'The train site is asking for a captcha. I sent you a link; tap it, solve it, and I’ll finish the booking.', parts, signal)
  } else if (lower.includes('long')) {
    custom(threadId, runId, 'igor.activity', null)
    await streamText(threadId, runId, LONG, parts, signal)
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

const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  .map(
    (day) =>
      `## ${day}\n\nThe morning is **free until 10:00**, so that’s when the long things fit: the report, the taxes, or an hour on the bike along the river before it gets warm.\n\n- 10:00, a call with Jordan about the flat\n- 13:30, lunch at [Corner Bistro](https://example.com/bistro)\n- 18:00, tennis, if it doesn’t rain\n\n\`\`\`bash\nopen -a Calendar\n\`\`\``,
  )
  .join('\n\n')

/** a task: a look around, and a message to the owner */
async function errand({ threadId, runId, agent, parts, signal }: Script) {
  await tool(threadId, runId, 'calendar_list_events', { day: 'today' }, '2 events', parts, signal, 1500)
  await tool(threadId, runId, 'mail_search', { query: 'is:unread newer_than:1d' }, '9 unread, 1 important', parts, signal, 1500)
  const said = 'Two things today: the dentist at **10:00** and lunch with Riley at **13:30**.'
  await tool(threadId, runId, 'send_to_user', { text: said }, 'Sent', parts, signal, 300)
  const task = taskById(threadId)
  if (task?.lastRun) task.lastRun.sentToUser = true
  say(
    agent.mainThreadId,
    message(agent.mainThreadId, { role: 'assistant', source: task?.from?.kind === 'watch' ? 'watch' : 'schedule', runId, taskId: threadId, parts: [{ type: 'text', text: said }] }),
  )
  parts.push({ type: 'text', text: 'Sent.', private: true })
}

/** `text`: null when it's just made, and says hello; `quiet`: it's the owner's reaction */
export async function run(threadId: string, agent: Agent, text: string | null, quiet = false) {
  const t = log(threadId)
  const task = taskById(threadId)
  t.running?.abort()
  const ctrl = new AbortController()
  const { signal } = ctrl
  const runId = nid('r')
  const parts: MessagePart[] = []
  const turn = (t.running = { runId, parts, quiet, abort: () => ctrl.abort() })
  const came = (status: 'running' | 'done' | 'stopped') => {
    if (!task) return
    const now = new Date().toISOString()
    const { sentToUser = false, startedAt = now } = (status !== 'running' && task.lastRun) || {}
    Object.assign(task, {
      status: status === 'running' ? 'running' : 'idle',
      updatedAt: now,
      lastRun: { status, waitingFor: null, error: null, sentToUser, acted: false, startedAt, endedAt: status === 'running' ? null : now },
    })
  }
  const finish = (how: 'done' | 'interrupted') => {
    if (parts.length) say(threadId, message(threadId, { role: 'assistant', parts: asPieces(parts), source: task?.from?.kind === 'schedule' ? 'schedule' : 'web', runId }), true)
    emit(threadId, runId, 'RUN_FINISHED', { threadId, runId, outcome: { type: how === 'done' ? 'success' : 'cancelled' } })
    if (how === 'done') custom(threadId, runId, 'igor.run', { runId, status: how })
    else interrupted(threadId, runId)
    came(how === 'done' ? 'done' : 'stopped')
  }
  came('running')
  emit(threadId, runId, 'RUN_STARTED', { threadId, runId })
  custom(threadId, runId, 'igor.run', { runId, status: 'running', ...(task && { private: true }), ...(quiet && { quiet }) })
  appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  try {
    await (task ? errand : text === null ? hello : quiet ? answered : work)({ threadId, runId, agent, parts, signal, text: text ?? '' })
    finish('done')
  } catch {
    finish('interrupted')
  } finally {
    if (t.running === turn) t.running = null
    custom(threadId, runId, 'igor.activity', null)
    appEvent({ type: 'thread.changed', threadId, agentId: agent.id })
  }
}

/** messages of the main chats with all these words in them; the last one may be the start of a word */
function search(query: string, after?: string): SearchHit[] {
  const words = searchWords(query)
  const all = agents
    .flatMap((a) =>
      log(a.mainThreadId).messages.flatMap((m): SearchHit[] => {
        const found = m.role === 'system' ? null : excerpt(searchText(m.parts), words)
        return found ? [{ threadId: m.threadId, agentId: a.id, messageId: m.id, role: m.role as 'user' | 'assistant', at: m.createdAt, excerpt: found }] : []
      }),
    )
    .sort((a, b) => (a.at < b.at ? 1 : -1))
  const from = all.findIndex((h) => h.messageId === after) + 1
  return all.slice(from, from + SEARCH_PAGE)
}

function pageOf(list: Message[], o: { before?: string; after?: string; around?: string; limit: number }): Pick<MessagesPage, 'messages' | 'hasMore' | 'hasNewer'> {
  let [from, to] = [list.length - o.limit, list.length]
  if (o.around) {
    const at = list.findIndex((m) => m.id === o.around)
    ;[from, to] = [at - 30, at + 31]
  } else if (o.after) {
    from = list.findIndex((m) => m.createdAt > o.after!)
    if (from < 0) from = list.length
    to = from + o.limit
  } else if (o.before) {
    to = list.findIndex((m) => m.createdAt >= o.before!)
    if (to < 0) to = list.length
    from = to - o.limit
  }
  return { messages: list.slice(Math.max(0, from), to), hasMore: from > 0, hasNewer: !o.before && to < list.length }
}

export function threadRoutes(app: Hono) {
  /** start a fake run without a message: POST /__mock/run/:threadId {text} */
  app.post('/__mock/run/:threadId', async (c) => {
    const threadId = c.req.param('threadId')
    const body = (await c.req.json().catch(() => ({}))) as { text?: string }
    void run(threadId, agentOf(threadId) ?? agents[0]!, body.text ?? '')
    return c.json({ ok: true })
  })
  /** something new for the owner, by itself: POST /__mock/unread/:agentId {text} */
  app.post('/__mock/unread/:agentId', async (c) => {
    const agent = agents.find((a) => a.id === c.req.param('agentId'))
    if (!agent) return c.json({ error: 'No such assistant.' }, 404)
    const body = (await c.req.json().catch(() => ({}))) as { text?: string }
    const words = body.text ?? 'Reminder: take the bins out tonight.'
    say(agent.mainThreadId, message(agent.mainThreadId, { role: 'assistant', source: 'schedule', runId: nid('r'), parts: [{ type: 'text', text: words }] }))
    return c.json({ ok: true })
  })
  app.get('/api/news', (c) => {
    const news = agents.flatMap((agent): News[] => {
      const from = agent.name
      const waiting = [...approvals.values()].filter(({ approval: a }) => a.agentId === agent.id && a.status === 'pending')
      const wrote = unreadOf(agent.mainThreadId).filter((m) => m.source !== 'web' && m.source !== 'matrix')
      return [
        ...waiting.map(({ approval: a }) => ({ id: a.id, kind: 'approval' as const, from, text: a.title, path: `/a/${agent.slug}`, at: a.createdAt })),
        ...wrote.map((m) => ({ id: m.id, kind: 'message' as const, from, text: oneLine(m.parts, 300), path: `/a/${agent.slug}?m=${m.id}`, at: m.createdAt })),
      ]
    })
    return c.json(news.sort((a, b) => (a.at < b.at ? -1 : 1)))
  })
  app.get('/api/search', (c) => {
    const q = (c.req.query('q') ?? '').trim().slice(0, 100)
    const after = c.req.query('after')
    const has = agents.map((agent) => ({ agent, ...plansOf(agent.id), tasks: tasks.filter((t) => t.agentId === agent.id), notes: notesOf(agent.id, q) }))
    return c.json((q.length < 2 ? { things: [], messages: [] } : { things: after ? [] : findThings(q, has), messages: search(q, after) }) satisfies SearchResult)
  })
  app.get('/api/threads/:id', (c) => {
    const agent = agents.find((a) => a.mainThreadId === c.req.param('id'))
    const call = c.req.param('id') === CALL ? { ...main(agents[0]!), id: CALL, kind: 'call' as const, title: 'Voice chat', parentThreadId: 't-juniper', createdAt: said(CALL)[0]!.createdAt } : null
    const thread = agent ? main(agent) : (call ?? taskById(c.req.param('id')))
    return thread ? c.json(thread) : c.json({ error: 'No such thread.' }, 404)
  })
  app.get('/api/threads/:id/messages', (c) => {
    const t = log(c.req.param('id'))
    const { before, after, around, limit } = c.req.query()
    if (around && !t.messages.some((m) => m.id === around)) return c.json({ error: 'That message is gone.' }, 404)
    // While a run is going, lastSeq points just before it so the client can replay the live turn.
    const runStart = t.running ? t.events.findLast((e) => e.type === 'RUN_STARTED') : undefined
    const page: MessagesPage = {
      ...pageOf(t.messages, { before, after, around, limit: Number(limit ?? 40) }),
      approvals: answeredIn(c.req.param('id')),
      outcomes: t.outcomes,
      running: !!t.running,
      lastSeq: runStart ? runStart.seq - 1 : seq,
      readAt: readAt[c.req.param('id')] ?? null,
    }
    return c.json(page)
  })
  app.get('/api/threads/:id/sent', (c) => {
    const task = taskById(c.req.param('id'))
    if (!task) return c.json([])
    const sent = log(agentOf(task.id)!.mainThreadId).messages.filter((m) => m.taskId === task.id)
    return c.json(sent.length ? sent : taskSent(task))
  })
  app.post('/api/threads/:id/read', async (c) => {
    const id = c.req.param('id')
    const agent = agents.find((a) => a.mainThreadId === id)
    if (!agent) return c.json({ error: 'No such thread.' }, 404)
    const { at } = (await c.req.json()) as { at: string }
    const before = unreadOf(id).length
    if (at > (readAt[id] ?? '')) readAt[id] = at
    if (unreadOf(id).length !== before) appEvent({ type: 'thread.changed', threadId: id, agentId: agent.id })
    return c.json({ ok: true })
  })
  app.get('/api/threads/:id/stream', (c) => {
    const t = log(c.req.param('id'))
    const after = Number(c.req.query('after') ?? 0)
    return eventStream(c, (send) => {
      const listener: Listener = (ev) => send({ id: String(ev.seq), event: 'message', data: JSON.stringify(ev) })
      // the mock was started again: like the real one when its log doesn't go on from there
      if (after > seq) send({ event: 'reset', data: '{}' })
      for (const ev of t.events) if (ev.seq > after) listener(ev)
      send({ event: 'ready', data: JSON.stringify({ lastSeq: seq }) })
      t.listeners.add(listener)
      return () => t.listeners.delete(listener)
    })
  })
  app.post('/api/threads/:id/messages', async (c) => {
    const id = c.req.param('id')
    const { id: messageId, text, fileIds, replyTo } = (await c.req.json()) as PostMessageInput
    if (text.length > 100_000) return c.json({ error: 'That’s too long for one message.' }, 400)
    const t = log(id)
    const before = t.messages.find((m) => m.id === messageId)
    if (before) return c.json(before)
    const agent = agentOf(id)
    if (!agent) return c.json({ error: 'No such thread.' }, 404)
    const answers = t.messages.find((m) => m.id === replyTo?.id)
    const reply = answers && replyPart(answers, replyTo?.part)
    const parts: MessagePart[] = reply ? [reply] : []
    for (const fid of fileIds ?? []) {
      const f = files.get(fid)
      if (f) parts.push({ type: 'file', fileId: fid, name: f.name, mime: f.mime, size: f.bytes.length })
    }
    if (text) parts.push({ type: 'text', text })
    const mine = message(id, { id: messageId ?? nid('m'), role: 'user', parts })
    say(id, mine)
    // writing reads everything before it
    readAt[id] = mine.createdAt
    if (t.running) {
      // before the turn has said anything it's simply one more message for it
      if (t.running.parts.length) t.running.parts.push({ type: 'interjection', messageId: mine.id })
      return c.json(mine)
    }
    const brain = brainById(agent.brain)
    if (brain && brain.state !== 'ready') {
      // like the real server: the turn fails and says why
      const notice = message(id, {
        role: 'system',
        source: 'system',
        parts: [
          { type: 'text', text: `${brain.name} is signed out.`, problem: true, retry: id },
          { type: 'action', action: 'sign_in_brain', target: brain.id, title: `Sign in to ${brain.name}` },
        ],
      })
      setTimeout(() => say(id, notice), 400)
      return c.json(mine)
    }
    void run(id, agent, text)
    return c.json(mine)
  })

  app.put('/api/threads/:id/messages/:messageId/reaction', async (c) => {
    const { id, messageId } = c.req.param()
    const { emoji, on, part } = (await c.req.json()) as ReactionInput
    const { messages, running } = log(id)
    const before = messages.find((m) => m.id === messageId)
    const one = asEmoji(emoji)
    if (before?.role !== 'assistant') return c.json({ error: before ? 'Only what an assistant said can get a reaction.' : 'That message is gone.' }, 400)
    if (!one) return c.json({ error: 'That isn’t one emoji.' }, 400)
    const after = react(id, messageId, one, on, part)
    const agent = agentOf(id)
    const isLatest = !messages.some((m) => m.role === 'user' && m.createdAt > before.createdAt)
    if (agent && !running && on && after !== before && isLatest && isAnswer(one)) void run(id, agent, one, true)
    return c.json(after)
  })

  app.post('/api/threads/:id/interrupt', (c) => {
    const t = log(c.req.param('id'))
    const task = taskById(c.req.param('id'))
    if (t.running) t.running.abort()
    else if (task?.lastRun?.status === 'waiting') stopped(task)
    return c.json({ ok: true })
  })
}
