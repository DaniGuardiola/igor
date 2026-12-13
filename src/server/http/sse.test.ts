import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { getRequestListener } from '@hono/node-server'
import { Hono } from 'hono'
import { ask, type AskEvent } from '../../cli/ask'
import type { Agent } from '@shared/types'
import { readEvents } from '@shared/sse'
import { frame, sseResponse } from './sse'

test('a stream with nothing to say says so: “ping”, by name', async () => {
  const gone = new AbortController()
  const names: string[] = []
  for await (const { event } of readEvents(sseResponse(gone.signal, () => () => {}, 2).body!)) if (names.push(event) === 3) break
  gone.abort()
  assert.deepEqual(names, ['ping', 'ping', 'ping'])
})

test('igor ask doesn’t mind the pings', async () => {
  const event = (seq: number, type: string, data: object) => frame({ seq, runId: 'r', type, data: { type, ...data } }, { event: 'message', id: seq })
  const custom = (seq: number, name: string, value: object) => event(seq, 'CUSTOM', { name, value })
  const app = new Hono()
  app.get('/api/service', (c) => c.json({ publicUrl: null, address: '' }))
  app.get('/api/threads/t/messages', (c) => c.json({ messages: [], approvals: [], outcomes: {}, hasMore: false, hasNewer: false, lastSeq: 0, running: false }))
  app.post('/api/threads/t/messages', (c) => c.json({ id: 'm' }))
  app.get('/api/threads/t/stream', (c) =>
    sseResponse(
      c.req.raw.signal,
      (to) => {
        const later = setTimeout(() => {
          to.write(custom(1, 'igor.user_message', { id: 'm', role: 'user', parts: [] }))
          to.write(event(2, 'RUN_STARTED', {}) + event(3, 'TEXT_MESSAGE_CONTENT', { messageId: 'x', delta: 'Hi' }))
        }, 30)
        const end = setTimeout(() => to.write(event(4, 'RUN_FINISHED', {}) + custom(5, 'igor.run', { runId: 'r', status: 'done' })), 60)
        return () => (clearTimeout(later), clearTimeout(end))
      },
      2,
    ),
  )
  const server = createServer(getRequestListener(app.fetch)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const said: AskEvent[] = []
    const end = await ask(
      { name: 'x', address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'k' },
      { id: 'a', slug: 'a', name: 'Ana', mainThreadId: 't' } as Agent,
      'hello',
      (e) => said.push(e),
      new AbortController().signal,
    )
    assert.equal(end.text, 'Hi')
    assert.deepEqual(
      said.map((e) => e.type),
      ['text'],
    )
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
