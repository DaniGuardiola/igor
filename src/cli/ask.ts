// `igor ask`: writes to an assistant like the web app does, and prints what it says when it says it. What the
// thread's events mean is the web app's own code (shared/thread-reducer.ts).
import type { MessagesPage } from '@shared/api'
import { NotRunningError, request, stream, type Connection } from '@shared/client'
import { closed } from '@shared/fold'
import { emptyThread, isHiddenTool, threadReducer, type ThreadState } from '@shared/thread-reducer'
import { describeTool, isInChat } from '@shared/tool-labels'
import { actionPath, IgorEvent, type ActionPart, type Agent, type Approval, type Message, type MessagePart, type ServiceStatus, type ThreadEvent } from '@shared/types'
import { askYesNo, canAsk, CliError, dim, plain } from './terminal'

/** What `--json` prints, one object per line; "end" is the last. */
export type AskEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; label: string; detail: string | null; status: 'done' | 'error' | 'denied' }
  | { type: 'approval'; id: string; title: string; detail: string; effect: string; status: Approval['status'] }
  | { type: 'file'; id: string; name: string; mime: string; size: number; url: string }
  | { type: 'link'; title: string; url: string }
  | { type: 'notice'; text: string }
  | { type: 'end'; status: 'done' | 'error' | 'interrupted'; assistant: { id: string; name: string }; text: string }

export type Emit = (event: AskEvent) => void

/** what the turn itself did, without where others' messages came into it */
const own = (parts: MessagePart[]) => parts.filter((p) => p.type !== 'interjection')

/** how many letters have to change to make one word of the other */
function mistakes(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/** Which assistant, and what to ask: `igor ask Ana "…"`, `igor ask "…"` and `igor ask what is on today` all work. */
export function pickAssistant(agents: Agent[], words: string[], piped: boolean): { agent: Agent; text: string } {
  if (!agents.length) throw new CliError('There is no assistant yet. Open igor and set one up first.')
  const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0
  const named = words.length > 1 || piped ? agents.find((a) => same(a.name, words[0] ?? '') || a.slug === words[0]?.toLowerCase()) : undefined
  // a name with a mistake in it: the question may be for nobody else
  const name = (words[0] ?? '').toLowerCase()
  const quoted = words.length === 2 && !/\s/.test(name) && /\s/.test(words[1].trim())
  if (!named && words.length > 1 && (quoted || agents.some((a) => mistakes(name, a.name.toLowerCase()) <= (a.name.length > 5 ? 2 : 1))))
    throw new CliError(`There’s no assistant called ${words[0]}. You have: ${agents.map((a) => a.name).join(', ')}.\nNothing was sent. If that is part of the question, put all of it in quotes.`, 2)
  return {
    agent: named ?? agents[0],
    text: words
      .slice(named ? 1 : 0)
      .join(' ')
      .trim(),
  }
}

/** Turns a thread's events into what to print, from the moment `message` is in it. */
export class Answer {
  private state: ThreadState
  private arrived = false
  /** a run that was already going when the message came: it may answer it, or leave it for the next one */
  private joined: string | null = null
  private run: string | null = null
  private part = 0
  private chars = 0
  private approvals = new Map<string, Approval['status']>()
  /** everything it wrote */
  text = ''
  ended: { run: string; status: 'done' | 'error' | 'interrupted'; joined: boolean } | null = null

  constructor(
    private messageId: string,
    page: MessagesPage,
    private web: string,
    private slug: string,
    private emit: Emit,
  ) {
    this.state = threadReducer(emptyThread, { type: 'reset', page })
  }

  get lastSeq() {
    return this.state.lastSeq
  }
  /** the run that is answering was started by this message: stopping it stops nothing else */
  get isOurs() {
    return this.run !== null && this.run !== this.joined
  }

  add(event: ThreadEvent) {
    const before = this.state
    if (event.seq <= before.lastSeq) return
    this.state = threadReducer(before, { type: 'events', events: [event] })
    const custom = event.type === 'CUSTOM' ? { name: event.data.name, value: event.data.value as any } : null
    if (!this.arrived) {
      if (custom?.name !== IgorEvent.userMessage || custom.value?.id !== this.messageId) return
      this.arrived = true
      this.ended = null
      if (before.live?.status === 'running') {
        this.joined = this.run = before.live.runId
        this.part = own(before.live.parts).length
      }
      return
    }
    const live = this.state.live
    if (live?.runId && live.runId !== this.run) {
      this.run = live.runId
      this.part = this.chars = 0
    }
    if (live) this.say(own(live.parts), live.status !== 'running')
    // the whole turn, stored: what streamed is said already
    if (custom?.name === IgorEvent.message && custom.value.role === 'assistant' && custom.value.runId === this.run) {
      if (before.live?.runId === this.run) this.say(own(closed(before.live.parts, true)), true)
    } else if (custom?.name === IgorEvent.message || custom?.name === IgorEvent.sent) this.message(custom.value)
    if (custom?.name === IgorEvent.approval) this.approval(custom.value)
    if (custom?.name === IgorEvent.takeover && custom.value?.status === 'requested')
      this.emit({ type: 'link', title: `Needs your hands on the computer: ${custom.value.reason}`, url: this.web + custom.value.url })
    if (custom?.name === IgorEvent.run && custom.value?.status !== 'running') this.ended = { run: custom.value.runId, status: custom.value.status, joined: custom.value.runId === this.joined }
  }

  /** what is new in a turn's parts: they only ever grow at the end */
  private say(parts: MessagePart[], finished: boolean) {
    for (; this.part < parts.length; this.part++, this.chars = 0) {
      const p = parts[this.part]
      const isLast = this.part === parts.length - 1
      if (p.type === 'text') {
        // a note of its own: what it tells them it sends
        if (p.private) continue
        if (p.text.length > this.chars) this.write(p.text.slice(this.chars), this.chars === 0)
        this.chars = p.text.length
        // it may go on
        if (isLast && !finished) return
      } else if (p.type === 'tool') {
        if (p.status === 'running') return
        if (isHiddenTool(p.name) || isInChat(p)) continue
        const { label, detail } = describeTool(p)
        this.emit({ type: 'tool', name: p.name, label, detail, status: p.status })
      } else if (p.type === 'action') this.link(p)
    }
  }

  private link(p: ActionPart) {
    this.emit({ type: 'link', title: p.title, url: this.web + actionPath(p, this.slug) })
  }

  private write(text: string, isNew: boolean) {
    const all = isNew && this.text ? `\n\n${text}` : text
    this.text += all
    this.emit({ type: 'text', text: all })
  }

  private message(m: Message) {
    // what a background task says meanwhile is no answer; and a takeover has an event of its own
    if (m.taskId || m.parts.some((p) => p.type === 'action' && p.action === 'take_over')) return
    const text = m.parts
      .map((p) => (p.type === 'text' && !p.private ? p.text : ''))
      .filter(Boolean)
      .join('\n\n')
    if (m.role === 'system') {
      if (text) this.emit({ type: 'notice', text })
      for (const p of m.parts) if (p.type === 'action') this.link(p)
      return
    }
    if (m.role !== 'assistant') return
    if (text) this.write(text, true)
    for (const p of m.parts) if (p.type === 'action') this.link(p)
    for (const p of m.parts) if (p.type === 'file') this.emit({ type: 'file', id: p.fileId, name: p.name, mime: p.mime, size: p.size, url: `${this.web}/api/files/${p.fileId}` })
  }

  private approval(a: Approval) {
    // a background task's asks in the chat, too
    if (a.runId !== this.run) return
    if (this.approvals.get(a.id) === a.status) return
    this.approvals.set(a.id, a.status)
    this.emit({ type: 'approval', id: a.id, title: a.title, detail: a.detail, effect: a.effect, status: a.status })
  }
}

/** Ask, and follow until it's answered. Returns the last event. */
export async function ask(c: Connection, agent: Agent, text: string, emit: Emit, stop: AbortSignal): Promise<Extract<AskEvent, { type: 'end' }>> {
  const thread = `/api/threads/${encodeURIComponent(agent.mainThreadId)}`
  const service = await request<ServiceStatus>(c, '/api/service')
  const page = await request<MessagesPage>(c, `${thread}/messages?limit=1`)
  const message = await request<Message>(c, `${thread}/messages`, { body: { text } })
  const answer = new Answer(message.id, page, service.publicUrl ?? service.address, agent.slug, emit)
  const stillRunning = async () => (await request<MessagesPage>(c, `${thread}/messages?limit=1`)).running
  const end = (status: 'done' | 'error' | 'interrupted') => ({ type: 'end' as const, status, assistant: { id: agent.id, name: agent.name }, text: answer.text })

  for (let lost = 0; ;) {
    try {
      for await (const { event, data } of stream(c, `${thread}/stream?after=${answer.lastSeq}`, stop)) {
        // back after a restart: was anything left to wait for?
        if (event === 'ready' && lost && !answer.ended && !(await stillRunning())) {
          emit({ type: 'notice', text: 'igor was restarted before the answer was finished. Ask again if it still matters.' })
          return end('interrupted')
        }
        if (event !== 'message') continue
        answer.add(data as ThreadEvent)
        if (!answer.ended) continue
        // a message that came in the middle of another turn may have been left for one of its own
        if (answer.ended.joined && (await stillRunning())) answer.ended = null
        else return end(answer.ended.status)
      }
    } catch (e) {
      if (stop.aborted) {
        if (answer.isOurs) await request(c, `${thread}/interrupt`, { method: 'POST', body: {} }).catch(() => {})
        return end('interrupted')
      }
      if (!(e instanceof NotRunningError) && !(e instanceof TypeError)) throw e
    }
    // the connection was cut: igor restarts, or the network went away for a moment
    if (++lost > 30) throw new NotRunningError('igor stopped answering. The assistant’s answer will be in igor when it is back.')
    await new Promise((r) => setTimeout(r, 1_000))
  }
}

/** Prints an answer for a person: the words on stdout, everything else on stderr. */
export class Printer {
  private column = 0
  private waiting = new Map<string, AbortController>()
  private queue = Promise.resolve()

  constructor(
    private c: Connection,
    private out: NodeJS.WriteStream = process.stdout,
    private err: NodeJS.WriteStream = process.stderr,
  ) {}

  emit: Emit = (e) => {
    switch (e.type) {
      case 'text': {
        const text = plain(e.text)
        this.out.write(text)
        this.column = text.includes('\n') ? text.length - text.lastIndexOf('\n') - 1 : this.column + text.length
        return
      }
      case 'tool':
        // what it sent is printed already
        if (e.name.endsWith('send_to_user') && e.status === 'done') return
        return this.aside(dim(`· ${plain(e.label)}${e.detail ? `: ${plain(e.detail)}` : ''}${e.status === 'error' ? ' (failed)' : e.status === 'denied' ? ' (not allowed)' : ''}`, this.err))
      case 'file':
        return this.line(`${plain(e.name)}: ${e.url}`)
      case 'link':
        return this.line(`${plain(e.title)}: ${e.url}`)
      case 'notice':
        return this.aside(plain(e.text))
      case 'approval':
        return this.approval(e)
      case 'end':
        this.newline()
        for (const w of this.waiting.values()) w.abort()
    }
  }

  private newline() {
    if (this.column) this.out.write('\n')
    this.column = 0
  }
  private line(text: string) {
    this.newline()
    this.out.write(`${text}\n`)
  }
  private aside(text: string) {
    // only where both end up on one screen
    if (this.out.isTTY) this.newline()
    this.err.write(`${text}\n`)
  }

  private approval(e: Extract<AskEvent, { type: 'approval' }>) {
    if (e.status !== 'pending') {
      const open = this.waiting.get(e.id)
      this.waiting.delete(e.id)
      open?.abort()
      if (open) this.aside(e.status === 'approved' ? 'You said yes.' : e.status === 'denied' ? 'You said no.' : 'No answer, so it didn’t.')
      return
    }
    const closed = new AbortController()
    this.waiting.set(e.id, closed)
    const detail = plain(e.detail).trim()
    this.aside(`\nNeeds your OK: ${plain(e.title)}${detail ? `\n${detail.replace(/^/gm, '  ')}` : ''}`)
    if (!canAsk()) return this.aside('Answer it in igor, in the app or in a browser.')
    // one question at a time
    this.queue = this.queue.then(async () => {
      if (closed.signal.aborted) return
      const yes = await askYesNo('OK?', closed.signal)
      if (yes === null || closed.signal.aborted) return
      await request(this.c, `/api/approvals/${encodeURIComponent(e.id)}`, { body: { approved: yes } }).catch((err) => this.aside(String(err.message)))
    })
  }
}
