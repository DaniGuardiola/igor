import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ConnectorEvent } from '@server/services'
import { copyDownload, newMessageEvents, pollMessages, type BeeperCheckpoint, type BeeperSearchPage } from '.'

test('beeper events skip own, deleted, reactions, seen and old messages', () => {
  const since = Date.parse('2026-12-06T10:00:00Z')
  const page = {
    items: [
      { id: '1', chatID: 'c1', senderName: 'Mum', timestamp: '2026-12-06T10:05:00Z', type: 'TEXT', text: 'Hi' },
      { id: '2', chatID: 'c1', senderName: 'Sam', timestamp: '2026-12-06T10:06:00Z', type: 'TEXT', text: 'mine', isSender: true },
      { id: '3', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T10:07:00Z', type: 'REACTION', text: '👍' },
      { id: '4', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T10:07:00Z', type: 'TEXT', text: 'seen before' },
      { id: '5', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T09:00:00Z', type: 'TEXT', text: 'too old' },
      { id: '6', chatID: 'c2', senderName: 'Pablo', timestamp: '2026-12-06T10:08:00Z', type: 'IMAGE', text: '', attachments: [{ type: 'img', fileName: 'a.jpg' }] },
    ],
    chats: { c1: { title: 'Mum', type: 'single', network: 'WhatsApp' }, c2: { title: 'Family', type: 'group' } },
  }
  const evs = newMessageEvents(page, new Set(['4']), since)
  assert.deepEqual(
    evs.map((e) => e.data.messageId),
    ['1', '6'],
  )
  assert.equal(evs[0].summary, 'Message from Mum: Hi')
  assert.equal(evs[0].data.chatName, 'Mum')
  assert.equal(evs[1].summary, 'Message from Pablo in Family: [image]')
  assert.equal((evs[1].data.attachments as unknown[]).length, 1)
})

test('beeper downloads are copied into igor files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-bp-'))
  const src = path.join(dir, 'cache-blob')
  fs.writeFileSync(src, 'jpegbytes')
  const out = path.join(dir, 'out')
  fs.mkdirSync(out)
  const r = copyDownload(
    {
      content: [
        { type: 'text', text: `Saved to: ${src}\nFile name: photo 1.jpg\nType: image/jpeg` },
        { type: 'image', data: 'AA', mimeType: 'image/jpeg' },
      ],
    },
    () => out,
  )
  const text = (r.content[0] as { text: string }).text
  assert.match(text, new RegExp(`Saved to: ${path.join(out, 'photo 1.jpg')}`))
  assert.equal(fs.readFileSync(path.join(out, 'photo 1.jpg'), 'utf8'), 'jpegbytes')
  assert.equal(r.content[1].type, 'image')
  assert.deepEqual(copyDownload({ content: [{ type: 'text', text: 'no file here' }] }, () => out).content, [{ type: 'text', text: 'no file here' }])
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Fake Beeper search: filters by dateAfter/dateBefore, pages newest-first with an offset cursor. */
function fakeBeeper(all: { id: string; timestamp: string }[]) {
  const calls: URLSearchParams[] = []
  const fetchPage = async (q: URLSearchParams): Promise<BeeperSearchPage> => {
    calls.push(q)
    const after = Date.parse(q.get('dateAfter')!)
    const before = q.get('dateBefore') ? Date.parse(q.get('dateBefore')!) : Infinity
    const hits = all.filter((m) => Date.parse(m.timestamp) > after && Date.parse(m.timestamp) < before).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    const start = q.get('cursor') ? Number(q.get('cursor')) : 0
    const items = hits.slice(start, start + 20).map((m) => ({ ...m, chatID: 'c1', senderName: 'Mum', type: 'TEXT', text: m.id }))
    const end = start + items.length
    return { items, chats: { c1: { title: 'Mum', type: 'single' } }, hasMore: end < hits.length, oldestCursor: String(end) }
  }
  return { fetchPage, calls }
}

test('beeper catches up across polls when more than 100 messages arrived while it was away', async () => {
  const t0 = Date.parse('2026-12-06T08:00:00Z')
  const msgs = Array.from({ length: 230 }, (_, i) => ({ id: `m${i}`, timestamp: new Date(t0 + i * 60_000).toISOString() }))
  const { fetchPage } = fakeBeeper(msgs)
  const got: string[] = []
  const emit = (e: ConnectorEvent) => got.push(String(e.data.messageId))
  let cp: BeeperCheckpoint = { since: new Date(t0 - 60_000).toISOString(), seen: [] }
  let now = t0 + 230 * 60_000
  cp = await pollMessages(cp, now, fetchPage, emit)
  assert.equal(got.length, 100, 'first poll reads the page cap')
  assert.equal(got.at(-1), 'm229', 'newest last')
  assert.ok(cp.backfill?.length, 'remembers the stretch it could not read')
  for (let i = 0; i < 3 && cp.backfill; i++) {
    now += 30_000
    cp = await pollMessages(cp, now, fetchPage, emit)
  }
  assert.equal(cp.backfill, undefined, 'backfill finished')
  assert.equal(new Set(got).size, 230, 'every message once')
  assert.equal(got.length, 230, 'no duplicates')
})

test('beeper poll without a backlog keeps the plain checkpoint', async () => {
  const t0 = Date.parse('2026-12-06T08:00:00Z')
  const { fetchPage, calls } = fakeBeeper([{ id: 'a', timestamp: new Date(t0 + 1000).toISOString() }])
  const got: string[] = []
  const cp = await pollMessages({ since: new Date(t0).toISOString(), seen: [] }, t0 + 30_000, fetchPage, (e) => got.push(String(e.data.messageId)))
  assert.deepEqual(got, ['a'])
  assert.equal(calls.length, 1)
  assert.equal(cp.backfill, undefined)
  assert.deepEqual(cp.seen, ['a'])
})
