// A chat as this device has it. It outlives the page that shows it, so going back to one shows it at once; only while it
// is shown does it follow igor. useThread is how a component gets one.
import type { UploadedFile } from '@shared/api'
import { emptyThread, threadReducer, type ThreadAction, type ThreadState } from '@shared/thread-reducer'
import type { ThreadEvent } from '@shared/types'
import { api, humanError } from './api'
import { whenBack } from './connection'
import { host } from './host'
import { openStream, type Stream, type StreamStatus } from './stream'

const PAGE = 40
/** away for longer: the messages are read again, instead of everything that happened meanwhile */
const AWAY = 60_000
const KEPT = 10

export interface PendingMessage {
  /** the message's, from the start */
  id: string
  text: string
  files: UploadedFile[]
  status: 'sending' | 'failed' | 'sent'
  error?: string
  createdAt: string
}

export interface ChatView {
  state: ThreadState
  /** on its way to igor, or not back from it yet */
  pending: PendingMessage[]
  streamStatus: StreamStatus
  loadError: string | null
  loadingOlder: boolean
}

export interface ChatOptions {
  agentId?: string
  /** the agent's main chat: it also shows the open takeovers its tasks asked for */
  isMain?: boolean
}

export class Chat {
  private view: ChatView = { state: emptyThread, pending: [], streamStatus: 'connecting', loadError: null, loadingOlder: false }
  private watchers = new Set<() => void>()
  private stream: Stream | null = null
  /** one per time it's shown: what an earlier one asked for doesn't count any more */
  private visit = {}
  private leftAt = 0

  /** what came and isn't shown yet */
  private queue: ThreadAction[] = []
  /** the last event that came */
  private seq = 0
  /** igor's log doesn't go on from `seq`, or it's long ago: the messages have to be read again */
  private isStale = false
  /** they were, and all that happened since is still coming: shown together, so nothing jumps */
  private isCatchingUp = false
  private frame: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    readonly id: string,
    private o: ChatOptions,
  ) {}

  look = () => this.view

  watch = (fn: () => void) => {
    this.watchers.add(fn)
    if (this.watchers.size === 1) this.enter()
    return () => {
      this.watchers.delete(fn)
      if (!this.watchers.size) this.leave()
    }
  }
  get isShown() {
    return this.watchers.size > 0
  }

  private set(change: Partial<ChatView>) {
    this.view = { ...this.view, ...change }
    for (const fn of this.watchers) fn()
  }

  private apply(actions: ThreadAction[], change: Partial<ChatView> = {}) {
    const state = actions.reduce(threadReducer, this.view.state)
    // what igor has isn't on its way any more
    const here = new Set([...state.messages, ...(state.live?.interjections ?? []).map((i) => i.message)].map((m) => m.id))
    const pending = this.view.pending.some((p) => here.has(p.id)) ? this.view.pending.filter((p) => !here.has(p.id)) : this.view.pending
    this.set({ ...change, state, pending })
  }

  // ---- following igor -----------------------------------------------------------------------------

  private enter() {
    this.visit = {}
    if (!this.view.state.loaded) return void this.load()
    this.isStale ||= Date.now() - this.leftAt > AWAY
    this.seq = this.view.state.lastSeq
    this.follow()
  }

  private leave() {
    this.stream?.close()
    this.stream = null
    if (this.isCatchingUp) {
      this.isCatchingUp = false
      this.isStale = true
      this.queue = []
    }
    this.show()
    this.leftAt = Date.now()
    this.visit = {}
  }

  /** the first time */
  private load = async () => {
    const visit = this.visit
    this.set({ loadError: null })
    void this.askWaiting()
    try {
      const page = await api.messages(this.id, { limit: PAGE })
      if (visit !== this.visit) return
      this.apply([{ type: 'reset', page }])
      this.seq = page.lastSeq
      this.follow()
    } catch (e) {
      if (visit !== this.visit) return
      this.set({ loadError: humanError(e) })
      whenBack(() => visit === this.visit && this.view.loadError && this.reload())
    }
  }
  reload = () => void this.load()

  private async readAgain() {
    const visit = this.visit
    const page = await api.messages(this.id, { limit: PAGE })
    if (visit !== this.visit) return
    this.queue = [{ type: 'reset', page }]
    this.seq = page.lastSeq
    this.isStale = false
    this.isCatchingUp = true
    void this.askWaiting()
  }

  private follow() {
    this.stream = openStream({
      path: async (away) => {
        if (this.isStale || away > AWAY) await this.readAgain()
        return api.streamPath(this.id, this.seq)
      },
      onStatus: (streamStatus) => this.set({ streamStatus }),
      onEvent: (data, name) => {
        if (name === 'reset') {
          this.isStale = true
          this.stream?.again()
        } else if (name === 'ready') {
          this.isCatchingUp = false
          this.showSoon()
        } else if (name === 'message') {
          const event = data as ThreadEvent
          this.seq = Math.max(this.seq, event.seq)
          this.queue.push({ type: 'events', events: [event] })
          this.showSoon()
        }
      },
      restWhenHidden: true,
    })
  }

  /** Once per frame, however many words came. Nothing is drawn while nobody looks, and frames don't come then. */
  private showSoon() {
    if (this.isCatchingUp || this.frame !== null || this.timer !== null) return
    if (host.awake()) this.frame = requestAnimationFrame(this.show)
    else this.timer = setTimeout(this.show, 100)
  }
  private show = () => {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    if (this.timer !== null) clearTimeout(this.timer)
    this.frame = this.timer = null
    const queue = this.queue
    if (!queue.length || this.isCatchingUp) return
    this.queue = []
    this.apply(queue)
  }

  /** What waits for the person here. It may be older than the page, or have been answered while nobody listened. */
  private async askWaiting() {
    const { state } = this.view
    const { agentId, isMain } = this.o
    if (agentId)
      void api
        .approvals(agentId)
        .then((all) => {
          const open = all.filter((a) => a.threadId === this.id)
          const ids = state.approvals.map((a) => a.id).filter((id) => !open.some((a) => a.id === id))
          this.apply([{ type: 'answered', ids }, ...open.map((approval) => ({ type: 'upsertApproval' as const, approval }))])
        })
        .catch(() => {})
    void api
      .computer()
      .then(({ takeover: t }) => {
        const isOpen = t?.status === 'requested' || t?.status === 'active'
        const isHere = t?.threadId === this.id || (isMain && !!agentId && t?.agentId === agentId && isOpen)
        const ids = state.takeovers.map((x) => x.id).filter((id) => id !== t?.id)
        this.apply([{ type: 'answered', ids }, ...(t && isHere ? [{ type: 'upsertTakeover' as const, takeover: { ...t, threadId: this.id } }] : [])])
      })
      .catch(() => {})
  }

  // ---- what the person does -----------------------------------------------------------------------

  loadOlder = async () => {
    const { state, loadingOlder } = this.view
    if (loadingOlder || !state.hasMore || !state.messages.length) return
    this.set({ loadingOlder: true })
    try {
      const page = await api.messages(this.id, { before: state.messages[0].createdAt, limit: PAGE })
      this.apply([{ type: 'prepend', messages: page.messages, hasMore: page.hasMore }], { loadingOlder: false })
    } catch (e) {
      this.set({ loadingOlder: false })
      host.error(humanError(e))
    }
  }

  private change(id: string, change: Partial<PendingMessage>) {
    this.set({ pending: this.view.pending.map((p) => (p.id === id ? { ...p, ...change } : p)) })
  }

  private async deliver(p: PendingMessage) {
    this.change(p.id, { status: 'sending', error: undefined })
    try {
      const message = await api.postMessage(this.id, { id: p.id, text: p.text, fileIds: p.files.map((f) => f.id) })
      this.change(p.id, { status: 'sent' })
      // While a turn is live, wait for the stream so the message lands where the agent took it.
      if (this.view.state.live?.status !== 'running') this.apply([{ type: 'upsertMessage', message }])
    } catch (e) {
      this.change(p.id, { status: 'failed', error: humanError(e) })
    }
  }

  send = (text: string, files: UploadedFile[] = []) => {
    const p: PendingMessage = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, text, files, status: 'sending', createdAt: new Date().toISOString() }
    this.set({ pending: [...this.view.pending, p] })
    void this.deliver(p)
  }
  /** the same message again: igor has it once, also when only its answer was lost */
  retry = (id: string) => {
    const p = this.view.pending.find((x) => x.id === id)
    if (p) void this.deliver(p)
  }
  discard = (id: string) => this.set({ pending: this.view.pending.filter((p) => p.id !== id) })

  interrupt = async () => {
    try {
      await api.interrupt(this.id)
    } catch (e) {
      host.error(humanError(e))
    }
  }

  resolveApproval = async (id: string, approved: boolean) => {
    try {
      this.apply([{ type: 'upsertApproval', approval: await api.resolveApproval(id, approved) }])
    } catch (e) {
      host.error(humanError(e))
    }
  }
}

/** the last ones that were shown, newest last, and those with something that isn't sent yet */
const chats = new Map<string, Chat>()

export function chatFor(id: string, o: ChatOptions): Chat {
  const chat = chats.get(id) ?? new Chat(id, o)
  chats.delete(id)
  chats.set(id, chat)
  for (const [old, c] of chats) if (chats.size > KEPT && !c.isShown && !c.look().pending.length && c !== chat) chats.delete(old)
  return chat
}
