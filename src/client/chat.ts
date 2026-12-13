// A chat as this device has it. It outlives the page that shows it, so going back to one shows it at once; only while it
// is shown does it follow igor. useThread is how a component gets one.
import { emptyThread, LIVE_PREFIX, threadReducer, type ThreadAction, type ThreadState } from '@shared/thread-reducer'
import type { ReplyTo } from '@shared/api'
import { reactionsOf, toggled } from '@shared/reactions'
import type { Agent, ReplyPart, ThreadEvent } from '@shared/types'
import { api, ApiError, humanError, isUnreachable, newId } from './api'
import { tryAgain, whenBack } from './connection'
import { host } from './host'
import { bring, letGo, withResult, type KeptFile } from './kept'
import { openStream, type Stream } from './stream'

const PAGE = 40
/** away for longer: the messages are read again, instead of everything that happened meanwhile */
const AWAY = 60_000
const KEPT = 10

export interface PendingMessage {
  /** the message's, from the start */
  id: string
  text: string
  files: KeptFile[]
  reply: ReplyPart | null
  /** 'waiting': igor couldn't be reached; it goes by itself as soon as it can. 'failed': igor doesn't take it */
  status: 'sending' | 'waiting' | 'failed' | 'sent'
  error?: string
  /** igor doesn't take it like this: the same again won't do */
  refused?: boolean
  createdAt: string
}

export interface ChatView {
  state: ThreadState
  /** the message that was looked for, or one of its texts, and is here now; a new object every time */
  found: ReplyTo | null
  /** on its way to igor, or not back from it yet */
  pending: PendingMessage[]
  loadError: string | null
  loadingOlder: boolean
  loadingNewer: boolean
  /** until when the owner has seen it; null: never, or it isn't a main chat */
  readAt: string | null
}

/** An emoji that was pressed, and igor hasn't said yet that it has it. */
interface Wish {
  messageId: string
  emoji: string
  part?: number
  on: boolean
}

const withWish = (s: ThreadState, { messageId, emoji, part, on }: Wish): ThreadState => {
  const message = s.messages.find((m) => m.id === messageId)
  return message ? threadReducer(s, { type: 'react', messageId, reactions: toggled(reactionsOf(message.parts), emoji, part, on) }) : s
}

export interface ChatOptions {
  agentId?: string
  /** the agent's main chat: it also shows the open takeovers its tasks asked for */
  isMain?: boolean
}

export class Chat {
  private view: ChatView = { state: emptyThread, found: null, pending: [], loadError: null, loadingOlder: false, loadingNewer: false, readAt: null }
  /** where it was read when it was left, if that wasn't its end: the message at the top, and how far it was scrolled out */
  readonly place: { current: { key: string; by: number } | null } = { current: null }
  private watchers = new Set<() => void>()
  private stream: Stream | null = null
  /** one per time it's shown: what an earlier one asked for doesn't count any more */
  private visit = {}
  /** the messages are being read anew: more of the ones that are here has no use */
  private isLoading = false
  private leftAt = 0
  /** the message to open at */
  private target: ReplyTo | null = null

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
  private isDelivering = false
  /** what this device has kept of it */
  private keptState: ThreadState | null = null

  constructor(
    readonly id: string,
    private o: ChatOptions,
  ) {
    this.view.pending = readUnsent(id)
    this.recall()
  }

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
    const state = this.wishes.reduce(withWish, actions.reduce(threadReducer, this.view.state))
    // what igor has isn't on its way any more
    const here = new Set(state.messages.map((m) => m.id))
    this.set({ ...change, state })
    if (this.view.pending.some((p) => here.has(p.id))) this.setPending(this.view.pending.filter((p) => !here.has(p.id)))
  }

  private setPending(pending: PendingMessage[]) {
    this.set({ pending })
    const unsent = pending.filter((p) => p.status !== 'sent')
    host.store.set(unsentKey(this.id), unsent.length ? JSON.stringify(unsent) : null)
  }

  // ---- what this device keeps, for the first moment after a start ----------------------------------

  private recall() {
    if (!this.o.isMain) return
    try {
      const state = JSON.parse(host.cache?.get(cacheKey(this.id)) ?? 'null') as ThreadState | null
      if (!state) return
      this.view.state = this.keptState = state
      this.isStale = true
    } catch {
      // then it's read from igor
    }
  }
  /** The newest messages and the turn that's going. Never an OK that waits: it may have been answered since. */
  keep = () => {
    const { state } = this.view
    if (!host.cache || !this.o.isMain || !state.loaded || state.hasNewer || state === this.keptState) return
    this.keptState = state
    const messages = state.messages.slice(-PAGE)
    host.cache.set(cacheKey(this.id), JSON.stringify({ ...state, messages, hasMore: state.hasMore || messages.length < state.messages.length, approvals: [], takeovers: [] }))
  }

  // ---- following igor -----------------------------------------------------------------------------

  private enter() {
    this.visit = {}
    void this.deliver()
    const { state } = this.view
    if (this.target && this.has(this.target.id)) this.find(this.target)
    // what was open last time was long ago in the chat
    else if (this.target || !state.loaded || state.hasNewer) return void this.load()
    if (state.hasNewer) return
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
    this.isLoading = false
    // it opens at its end the next time
    this.view = { ...this.view, found: null }
    this.keep()
  }

  /** the newest messages, or the ones around the target */
  private load = async (): Promise<void> => {
    const visit = (this.visit = {})
    const target = this.target
    this.stream?.close()
    this.stream = null
    this.queue = []
    this.isLoading = true
    this.set({ loadError: null })
    void this.askWaiting()
    try {
      const page = await api.messages(this.id, target ? { around: target.id } : { limit: PAGE })
      if (visit !== this.visit) return
      this.isLoading = false
      this.apply([{ type: 'reset', page }], { readAt: page.readAt })
      if (target) this.find(target)
      this.seq = page.lastSeq
      if (!page.hasNewer) this.follow()
    } catch (e) {
      if (visit !== this.visit) return
      this.isLoading = false
      if (target && e instanceof ApiError && e.status === 404) {
        this.target = null
        host.error('That message is gone.')
        return this.load()
      }
      this.set({ loadError: humanError(e) })
      whenBack(() => visit === this.visit && this.view.loadError && this.reload())
    }
  }
  reload = () => void this.load()

  private has = (id: string) => this.view.state.messages.some((m) => m.id === id)
  private find(target: ReplyTo) {
    this.target = null
    this.set({ found: { ...target } })
  }
  /** Shows a message, however long ago it was. Before the chat is shown: that's where it opens. */
  goTo = (id: string, part?: number) => {
    this.target = { id, part }
    if (!this.isShown) return
    if (this.has(id)) this.find(this.target)
    else void this.load()
  }
  /** back to now, from an earlier part */
  latest = async () => {
    if (this.view.state.hasNewer) await this.load()
  }

  private async readAgain() {
    const visit = this.visit
    const page = await api.messages(this.id, { limit: PAGE })
    if (visit !== this.visit) return
    this.queue = [{ type: 'reset', page }]
    if (page.readAt && page.readAt > (this.view.readAt ?? '')) this.set({ readAt: page.readAt })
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
          // the main chat also has the ones its background tasks wait for
          const open = isMain ? all : all.filter((a) => a.threadId === this.id)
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
    if (this.isLoading || loadingOlder || !state.hasMore || !state.messages.length) return
    const visit = this.visit
    this.set({ loadingOlder: true })
    try {
      const page = await api.messages(this.id, { before: state.messages[0].createdAt, limit: PAGE })
      if (visit !== this.visit) return this.set({ loadingOlder: false })
      this.apply([{ type: 'prepend', page }], { loadingOlder: false })
    } catch (e) {
      this.set({ loadingOlder: false })
      host.error(humanError(e))
    }
  }

  loadNewer = async () => {
    const { state, loadingNewer } = this.view
    if (this.isLoading || loadingNewer || !state.hasNewer) return
    const visit = this.visit
    this.set({ loadingNewer: true })
    try {
      const page = await api.messages(this.id, { after: state.messages.at(-1)!.createdAt, limit: PAGE })
      if (visit !== this.visit) return this.set({ loadingNewer: false })
      this.apply([{ type: 'append', page }], { loadingNewer: false })
      this.seq = page.lastSeq
      // that was all of it: from here it goes on as always
      if (!page.hasNewer) this.follow()
    } catch (e) {
      this.set({ loadingNewer: false })
      host.error(humanError(e))
    }
  }

  /** the owner looks at the end of it */
  markRead = () => {
    const { messages, hasNewer } = this.view.state
    const at = messages.findLast((m) => m.role !== 'user' && m.parts.length && !m.id.startsWith(LIVE_PREFIX))?.createdAt ?? ''
    const { readAt } = this.view
    if (!this.o.isMain || hasNewer || at <= (readAt ?? '')) return
    this.set({ readAt: at })
    // not told: again with the next one
    api.markRead(this.id, at).catch(() => this.set({ readAt }))
  }

  private change(id: string, change: Partial<PendingMessage>) {
    this.setPending(this.view.pending.map((p) => (p.id === id ? { ...p, ...change } : p)))
  }

  /** One after the other, so they arrive as they were written. */
  deliver = async (): Promise<void> => {
    if (this.isDelivering) return
    this.isDelivering = true
    for (let p; (p = this.view.pending.find((x) => x.status === 'sending' || x.status === 'waiting'));) {
      try {
        const kept = p.files.find((f) => f.uri)
        if (kept) {
          this.change(p.id, withResult(p, kept, await bring(kept)))
          continue
        }
        const replyTo = p.reply ? { id: p.reply.messageId, part: p.reply.part } : undefined
        const message = await api.postMessage(this.id, { id: p.id, text: p.text, fileIds: p.files.map((f) => f.id), replyTo })
        this.change(p.id, { status: 'sent' })
        // While a turn is live, wait for the stream so the message lands where it was written. An earlier part isn't where it goes.
        if (!this.view.state.live && !this.view.state.hasNewer) this.apply([{ type: 'upsertMessage', message }])
      } catch (e) {
        if (isUnreachable(e)) {
          this.wait()
          break
        }
        this.change(p.id, { status: 'failed', error: humanError(e), refused: e instanceof ApiError && (e.status === 400 || e.status === 413) })
      }
    }
    this.isDelivering = false
  }
  private wait() {
    this.setPending(this.view.pending.map((p) => (p.status === 'sending' ? { ...p, status: 'waiting' } : p)))
    tryAgain(() => void this.deliver())
  }

  /** `id`: when it has one already, from a notification it couldn't be sent from */
  send = (text: string, files: KeptFile[] = [], reply: ReplyPart | null = null, id = newId()) => {
    const p: PendingMessage = { id, text, files, reply, status: 'sending', createdAt: new Date().toISOString() }
    this.setPending([...this.view.pending, p])
    void this.latest()
    void this.deliver()
  }
  /** the same message again: igor has it once, also when only its answer was lost */
  retry = (id: string) => {
    this.change(id, { status: 'sending', error: undefined, refused: undefined })
    void this.deliver()
  }
  discard = (id: string) => {
    this.view.pending.find((p) => p.id === id)?.files.forEach(letGo)
    this.setPending(this.view.pending.filter((p) => p.id !== id))
  }

  private wishes: Wish[] = []
  /** one after the other, as they were pressed */
  private reacting = Promise.resolve()
  /** Puts an emoji on something the assistant said, or takes it off. */
  react = (messageId: string, emoji: string, part?: number) => {
    const message = this.view.state.messages.find((m) => m.id === messageId)
    // it has no name yet
    if (!message || messageId.startsWith(LIVE_PREFIX)) return
    const before = reactionsOf(message.parts)
    const on = toggled(before, emoji, part).length > before.length
    const wish = { messageId, emoji, part, on }
    this.wishes = [...this.wishes, wish]
    this.apply([])
    const over = () => void (this.wishes = this.wishes.filter((w) => w !== wish))
    this.reacting = this.reacting
      .then(() => api.react(this.id, messageId, { emoji, part, on }))
      .then(over, (e) => {
        over()
        this.set({ state: withWish(this.view.state, { ...wish, on: !on }) })
        host.error(humanError(e))
      })
  }

  interrupt = async () => {
    try {
      await api.interrupt(this.id)
    } catch (e) {
      host.error(humanError(e))
    }
  }

  resolveApproval = async (id: string, approved: boolean, always = false) => {
    try {
      const approval = await api.resolveApproval(id, approved, always)
      this.apply([{ type: 'upsertApproval', approval }])
    } catch (e) {
      host.error(humanError(e))
    }
  }
}

// ---- what isn't sent yet: this device keeps it until it is, or is thrown away ----------------------

const cacheKey = (threadId: string) => `chat.${threadId}`
const unsentKey = (threadId: string) => `igor.unsent.${threadId}`

function readUnsent(threadId: string): PendingMessage[] {
  try {
    const kept = JSON.parse(host.store.get(unsentKey(threadId)) ?? '[]') as PendingMessage[]
    return kept.map((p) => ({ ...p, reply: p.reply ?? null, status: p.status === 'failed' ? p.status : 'waiting' }))
  } catch {
    return []
  }
}

/** Sends what is still here from before a restart, in chats nobody has opened yet. */
export function sendUnsent(agents: Agent[]) {
  for (const a of agents) if (readUnsent(a.mainThreadId).length) void chatFor(a.mainThreadId, { agentId: a.id, isMain: true }).deliver()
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

/** Before the app goes to the back, from where it may not return. */
export function keepChats() {
  for (const chat of chats.values()) chat.keep()
}
