// Threads: their messages, and what happens in them as it does.
import type { Hono } from 'hono'
import { z } from 'zod'
import type { MessagesPage } from '@shared/api'
import type { ThreadEvent } from '@shared/types'
import { bus } from '../../bus'
import { errMsg } from '../../connectors/common'
import { getFile } from '../../files'
import { follow } from '../../push'
import { ReactionError, type Services, type Span } from '../../services'
import { runStartSeq } from '../../threads/threads'
import { frame, sseResponse } from '../sse'
import { agentOr404, HttpError, json, madeId, threadOr404 } from './common'

const partSchema = z.number().int().min(0).optional()
const postMessageSchema = z.object({
  id: madeId.optional(),
  text: z.string().max(100_000, 'That’s too long for one message.').default(''),
  fileIds: z.array(z.string().max(64)).max(16).optional(),
  replyTo: z.object({ id: z.string().max(64), part: partSchema }).optional(),
})

export function threadRoutes(api: Hono, s: Services) {
  api.get('/agents/:id/tasks', (c) => {
    agentOr404(s, c.req.param('id'))
    return c.json(s.threads.listTasks(c.req.param('id'), c.req.query('of') || undefined))
  })

  api.get('/threads/:id', (c) => c.json(threadOr404(s, c.req.param('id'))))
  api.get('/threads/:id/messages', (c) => {
    const thread = threadOr404(s, c.req.param('id'))
    const { id } = thread
    const limit = Number(c.req.query('limit') ?? 50) || 50
    const { before, after, around } = c.req.query()
    if (around && s.threads.findMessage(around)?.threadId !== id) throw new HttpError(404, 'That message is gone.')
    // The seq first, then the messages: whatever lands in between is replayed (the client dedupes
    // by id) instead of being missed. While a run is going its turn isn't stored yet, so point just
    // before its first event and the client's stream replays the whole live turn.
    const running = s.conversation.isRunning(id)
    const start = running ? runStartSeq(id) : null
    const lastSeq = start != null ? start - 1 : s.threads.lastSeq(id)
    const page = s.threads.messages(id, { before, after, around, limit })
    const span: Span = {
      from: after ?? ((page.hasMore && page.messages[0]?.createdAt) || ''),
      to: before ?? ((page.hasNewer && page.messages.at(-1)?.createdAt) || '9999'),
      runIds: page.messages.flatMap((m) => m.runId ?? []),
    }
    const body: MessagesPage = { ...page, approvals: s.approvals.over(thread, span), outcomes: s.threads.outcomes(id, span), running, lastSeq, readAt: s.threads.readAt(id) }
    return c.json(body)
  })
  api.get('/threads/:id/sent', (c) => c.json(s.threads.sent(threadOr404(s, c.req.param('id')).id)))
  api.post('/threads/:id/messages', async (c) => {
    const { id, kind } = threadOr404(s, c.req.param('id'))
    if (kind === 'call') throw new HttpError(400, 'That was a call. Write in the chat instead.')
    const input = await json(c.req, postMessageSchema)
    if (!input.text.trim() && !input.fileIds?.length) throw new HttpError(400, 'The message is empty.')
    for (const f of input.fileIds ?? []) if (!getFile(f)) throw new HttpError(400, 'An attachment is missing; upload it again.')
    return c.json(await s.conversation.post(id, { ...input, source: 'web' }))
  })
  api.put('/threads/:id/messages/:messageId/reaction', async (c) => {
    const { id } = threadOr404(s, c.req.param('id'))
    const { emoji, on, part } = await json(c.req, z.object({ emoji: z.string().max(64), on: z.boolean(), part: partSchema }))
    const messageId = c.req.param('messageId')
    if (s.threads.findMessage(messageId)?.threadId !== id) throw new HttpError(400, 'That message is gone.')
    try {
      return c.json(s.conversation.react(messageId, emoji, on, 'web', part))
    } catch (e) {
      if (e instanceof ReactionError) throw new HttpError(400, e.message)
      throw e
    }
  })
  api.post('/threads/:id/interrupt', async (c) => {
    await s.conversation.interrupt(threadOr404(s, c.req.param('id')).id)
    return c.json({ ok: true })
  })
  api.post('/threads/:id/read', async (c) => {
    const { at } = await json(c.req, z.object({ at: z.iso.datetime() }))
    s.threads.markRead(threadOr404(s, c.req.param('id')).id, at)
    return c.json({ ok: true })
  })
  api.post('/threads/:id/retry', (c) => {
    const { id } = threadOr404(s, c.req.param('id'))
    try {
      s.conversation.retry(id)
    } catch (e) {
      throw new HttpError(409, errMsg(e))
    }
    return c.json({ ok: true })
  })
  api.get('/threads/:id/stream', (c) => {
    const id = threadOr404(s, c.req.param('id')).id
    const fromHeader = Number(c.req.header('last-event-id'))
    const fromQuery = Number(c.req.query('after'))
    let after = Number.isFinite(fromHeader) && c.req.header('last-event-id') ? fromHeader : Number.isFinite(fromQuery) ? fromQuery : 0
    return sseResponse(c.req.raw.signal, (sink) => {
      // ahead of the log (the db was reset), or what came next is gone: whoever this is has to read the messages again
      if (after > s.threads.lastSeq(id) || after + 1 < (s.threads.firstSeq(id) ?? 0)) {
        sink.write(frame({}, { event: 'reset' }))
        after = 0
      }
      let last = after
      let replaying = true
      const buffered: ThreadEvent[] = []
      const write = (e: ThreadEvent) => {
        if (e.seq <= last) return
        last = e.seq
        sink.write(frame(e, { id: e.seq, event: 'message' }))
      }
      const off = bus.onThread(id, (e) => (replaying ? buffered.push(e) : write(e)))
      for (let page = s.threads.eventsAfter(id, last); page.length; page = s.threads.eventsAfter(id, last)) {
        page.forEach(write)
        if (page.length < 5000) break
      }
      replaying = false
      buffered.splice(0).forEach(write)
      sink.write(frame({ lastSeq: last }, { event: 'ready' }))
      const unfollow = follow(id)
      return () => {
        off()
        unfollow()
      }
    })
  })
}
