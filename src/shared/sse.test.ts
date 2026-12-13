import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readEvents, type ServerEvent } from './sse'

/** what is read when the bytes arrive in these pieces */
async function read(...pieces: (string | Uint8Array)[]): Promise<ServerEvent[]> {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(typeof p === 'string' ? new TextEncoder().encode(p) : p)
      c.close()
    },
  })
  const events: ServerEvent[] = []
  for await (const e of readEvents(body)) events.push(e)
  return events
}

test('events come whole, however they were cut', async () => {
  const text = 'retry: 3000\n\nid: 7\nevent: message\ndata: {"seq":7,"text":"olé"}\n\n: ping\n\nevent: ready\ndata: {"lastSeq":7}\n\n'
  const whole = [
    { event: 'message', data: { seq: 7, text: 'olé' } },
    { event: 'ready', data: { lastSeq: 7 } },
  ]
  assert.deepEqual(await read(text), whole)
  const bytes = new TextEncoder().encode(text)
  // also between the two bytes of an é
  for (let i = 0; i < bytes.length; i++) assert.deepEqual(await read(bytes.slice(0, i), bytes.slice(i)), whole, `cut at ${i}`)
})

test('CRLF, also when it is cut in two', async () => {
  const text = 'event: reset\r\ndata: {}\r\n\r\ndata: [1,\r\ndata: 2]\r\n\r\n'
  const whole = [
    { event: 'reset', data: {} },
    { event: 'message', data: [1, 2] },
  ]
  for (let i = 0; i < text.length; i++) assert.deepEqual(await read(text.slice(0, i), text.slice(i)), whole, `cut at ${i}`)
})

test('what isn’t JSON is skipped, and half an event at the end', async () => {
  assert.deepEqual(await read('data: {oops\n\ndata: 1\n\ndata: 2\n'), [{ event: 'message', data: 1 }])
})

test('who stops listening ends the response', async () => {
  let ended = false
  const body = new ReadableStream<Uint8Array>({
    start: (c) => c.enqueue(new TextEncoder().encode('data: 1\n\ndata: 2\n\n')),
    cancel: () => void (ended = true),
  })
  for await (const e of readEvents(body)) {
    assert.equal(e.data, 1)
    break
  }
  assert.ok(ended)
})
