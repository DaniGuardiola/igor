import { makeServices, newAgent, sleep, testHome, waitFor } from './threads/testkit'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { PhoneNews } from '@shared/api'
import type { Approval, MessagePart } from '@shared/types'
import { bus } from './bus'
import { getDb, kvDelete, now } from './db'
import { follow, pushKey, startPush } from './push'
import { schedulerStore } from './scheduler/scheduler'

const k = makeServices()
after(() => k.dispose())

interface Sent {
  to: string
  news: PhoneNews
  headers: Record<string, string>
  redirect?: string
}

/** A phone, as its push service and Android see it */
function phone(name: string) {
  const ecdh = createECDH('prime256v1')
  const p256dh = ecdh.generateKeys()
  const auth = Buffer.alloc(16, name)
  const endpoint = `https://push.example.com/${name}`
  getDb()
    .prepare('INSERT INTO phone (id, name, push, created_at, seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, name, JSON.stringify({ endpoint, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } }), now(), now())
  /** RFC 8291 */
  const open = (body: Buffer): PhoneNews => {
    const salt = body.subarray(0, 16)
    const sender = body.subarray(21, 21 + body[20])
    const hkdf = (key: Buffer, salt: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', key, salt, info, n))
    const key = hkdf(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, sender]), 32)
    const d = createDecipheriv('aes-128-gcm', hkdf(key, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(key, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
    d.setAuthTag(body.subarray(-16))
    const text = Buffer.concat([d.update(body.subarray(21 + body[20], -16)), d.final()])
    return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString())
  }
  return { name, endpoint, open, push: () => (getDb().prepare('SELECT push FROM phone WHERE id = ?').get(name) as { push: string | null }).push }
}

beforeEach(() => {
  kvDelete('push.told')
  getDb().exec("DELETE FROM phone; UPDATE thread SET read_at = '2999-01-01' WHERE kind = 'main'")
})

function start(phones: ReturnType<typeof phone>[], o: { wait?: number; waitOpen?: number; retries?: number[]; answer?: () => number } = {}) {
  const sent: Sent[] = []
  const stop = startPush(k.s, {
    wait: 20,
    waitOpen: 200,
    retries: [20, 20],
    ...o,
    post: async (url, init) => {
      const to = phones.find((p) => p.endpoint === url)!
      sent.push({ to: to.name, news: to.open(Buffer.from(init.body as Uint8Array)), headers: init.headers as Record<string, string>, redirect: init.redirect })
      return new Response(null, { status: o.answer?.() ?? 201 })
    },
  })
  const fresh = () => sent.flatMap((x) => ('id' in x.news ? [{ to: x.to, ...x.news }] : []))
  const gone = () => sent.flatMap((x) => ('gone' in x.news ? x.news.gone : []))
  return { sent, fresh, gone, stop }
}

const say = (threadId: string, text: string | MessagePart[], role: 'assistant' | 'system' = 'assistant') =>
  k.s.conversation.deliver(threadId, { role, parts: typeof text === 'string' ? [{ type: 'text', text }] : text, source: 'schedule' })
const read = (threadId: string) => k.s.threads.markRead(threadId, new Date().toISOString())
const settle = () => sleep(150)

test('a message reaches every phone, encrypted and signed, and is gone once it is read', async () => {
  const phones = [phone('one'), phone('two')]
  const a = await newAgent(k.s, 'Juniper')
  const { sent, fresh, gone, stop } = start(phones)
  try {
    const m = say(a.mainThreadId, [
      { type: 'text', text: 'Let me look.' },
      { type: 'tool', id: 't', name: 'get_time', args: {}, status: 'done' } as unknown as MessagePart,
      { type: 'text', text: '## Today\n\n- **Dentist** at 9\n- Call [Ana](https://example.com)' },
    ])
    await waitFor(() => sent.length === 2)
    assert.deepEqual(
      fresh()
        .map((x) => x.to)
        .sort(),
      ['one', 'two'],
    )
    const { to: _, ...news } = fresh()[0]
    assert.deepEqual(news, {
      id: m.id,
      kind: 'message',
      chat: a.mainThreadId,
      from: 'Juniper',
      avatar: null,
      folder: 'juniper',
      text: 'Today\n• Dentist at 9\n• Call Ana',
      path: `/a/${a.slug}?m=${m.id}`,
      at: m.createdAt,
    })

    const { headers, redirect } = sent[0]
    assert.deepEqual([headers.Urgency, redirect], ['high', 'manual'])
    assert.ok(Number(headers.TTL) > 86_000)
    const [, jwt, key] = headers.Authorization.match(/^vapid t=(.+), k=(.+)$/)!
    assert.equal(key, pushKey())
    const [head, claims, sign] = jwt.split('.')
    assert.deepEqual({ ...JSON.parse(Buffer.from(claims, 'base64url').toString()), exp: 0 }, { aud: 'https://push.example.com', exp: 0, sub: 'https://github.com/DaniGuardiola/igor' })
    const raw = Buffer.from(key, 'base64url')
    const jwk = { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }
    assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(sign, 'base64url')))
    assert.equal(fs.statSync(path.join(testHome, 'secrets', 'push.json')).mode & 0o777, 0o600)

    await settle()
    assert.equal(sent.length, 2)
    read(a.mainThreadId)
    await waitFor(() => sent.length === 4)
    assert.deepEqual(gone(), [m.id, m.id])
  } finally {
    stop()
  }
})

test('what is read right away never rings, a problem and the answer to one’s own turn do', async () => {
  const a = await newAgent(k.s)
  const { sent, fresh, gone, stop } = start([phone('one')], { wait: 100 })
  try {
    say(a.mainThreadId, 'Hi!')
    await sleep(20)
    read(a.mainThreadId)
    await sleep(250)
    assert.equal(sent.length, 0)
    await k.s.conversation.post(a.mainThreadId, { text: 'are you there?', source: 'web' })
    await waitFor(() => fresh().length === 1)
    read(a.mainThreadId)
    await waitFor(() => gone().length === 1)
    say(a.mainThreadId, [{ type: 'text', text: 'Claude is signed out.', problem: true }], 'system')
    await waitFor(() => fresh().length === 2)
    assert.deepEqual([fresh()[1].text, fresh()[1].from], ['Claude is signed out.', a.name])
    read(a.mainThreadId)
    await waitFor(() => gone().length === 2)
  } finally {
    stop()
  }
})

test('an approval: as long as it can be answered, later while its chat is open, gone once it is answered', async () => {
  const a = await newAgent(k.s)
  const { pending } = k.s.approvals
  const at = now()
  const asked = { id: 'ok-1', agentId: a.id, title: 'Send an email to Ana', detail: `To: ana@example.com\n\n${'é'.repeat(4000)}`, createdAt: at } as Approval
  const changed = () => bus.publish({ type: 'approvals.changed', agentId: a.id })
  const { sent, fresh, gone, stop } = start([phone('one')])
  const unfollow = follow(a.mainThreadId)
  try {
    k.s.approvals.pending = () => [asked]
    changed()
    await settle()
    assert.equal(sent.length, 0)
    await waitFor(() => sent.length === 1)
    const [news] = fresh()
    assert.deepEqual(
      { ...news, detail: '' },
      {
        to: 'one',
        id: 'ok-1',
        kind: 'approval',
        chat: a.mainThreadId,
        from: a.name,
        avatar: null,
        folder: a.folder,
        text: 'Send an email to Ana?',
        detail: '',
        path: `/a/${a.slug}`,
        at,
        until: new Date(Date.parse(at) + 1_800_000).toISOString(),
      },
    )
    assert.match(news.detail!, /^To: ana@example\.com\n\né+…$/)
    assert.ok(Buffer.byteLength(JSON.stringify(news)) < 3000)
    assert.ok(Number(sent[0].headers.TTL) <= 1800)
    k.s.approvals.pending = () => []
    changed()
    await waitFor(() => gone().length === 1)
    assert.deepEqual(gone(), ['ok-1'])
  } finally {
    unfollow()
    k.s.approvals.pending = pending
    stop()
  }
})

test('tried again while it is news; a phone that is gone from the push service isn’t told anymore', async () => {
  const a = await newAgent(k.s)
  const one = phone('one')
  let status = 503
  const { sent, fresh, stop } = start([one], { answer: () => status })
  try {
    say(a.mainThreadId, 'Hi!')
    await waitFor(() => sent.length === 4)
    read(a.mainThreadId)
    await settle()
    const tries = fresh().length
    await settle()
    assert.equal(fresh().length, tries, 'it was read')
    assert.ok(one.push())
    status = 410
    say(a.mainThreadId, 'Still there?')
    await waitFor(() => one.push() === null)
    const all = sent.length
    say(a.mainThreadId, 'Hello?')
    await settle()
    assert.equal(sent.length, all)
  } finally {
    stop()
  }
})

test('igor starts again: what was told isn’t told twice, what came meanwhile is, and what was read meanwhile is gone', async () => {
  const a = await newAgent(k.s)
  const b = await newAgent(k.s)
  const phones = [phone('one')]
  say(a.mainThreadId, 'From before there were notifications.')
  const first = start(phones)
  const m = say(a.mainThreadId, 'One')
  await waitFor(() => first.fresh().length === 1)
  first.stop()
  say(b.mainThreadId, 'Two')
  read(a.mainThreadId)
  const second = start(phones)
  try {
    await waitFor(() => second.sent.length === 2)
    await settle()
    assert.deepEqual(
      second.fresh().map((n) => n.text),
      ['Two'],
    )
    assert.equal(second.gone().length, 2)
    assert.ok(second.gone().includes(m.id))
  } finally {
    second.stop()
  }
})

test('a todo whose time has come, and gone once it is done', async () => {
  const a = await newAgent(k.s, 'Juniper')
  const { fresh, gone, stop } = start([phone('one')])
  try {
    const due = new Date(Date.now() - 60_000).toISOString()
    const todo = schedulerStore.addTodo(a.id, { text: 'Call the dentist', due })
    bus.publish({ type: 'agents.changed' })
    await waitFor(() => fresh().length === 1)
    const { kind, from, chat, text, path } = fresh()[0]
    assert.deepEqual({ kind, from, chat, text, path }, { kind: 'message', from: 'Juniper', chat: a.mainThreadId, text: 'Call the dentist', path: `/a/${a.slug}?panel=todos` })
    schedulerStore.updateTodo(todo.id, { done: true })
    bus.publish({ type: 'agents.changed' })
    await waitFor(() => gone().length === 1)
  } finally {
    stop()
  }
})

test('an assistant that calls: every phone is told at once, and when it’s over', async () => {
  const p = phone('one')
  const ring = { id: 'r1', chat: 'c', from: 'Juniper', avatar: null, folder: 'juniper', path: '/a/juniper', topic: 'Rain on Saturday', ringtone: 'ripple' as const, isLoud: false }
  const before = k.s.voice.ringing
  let now: typeof ring | null = null
  k.s.voice.ringing = () => now
  const { sent, stop } = start([p], { wait: 5_000 })
  const say = (next: typeof now) => {
    now = next
    bus.publish({ type: 'ring.changed' })
  }
  try {
    say(ring)
    await waitFor(() => sent.length === 1)
    const { isLoud: _, ...told } = ring
    assert.deepEqual(sent[0].news, { ring: told })
    assert.ok(Number(sent[0].headers.TTL) <= 60)
    say({ ...ring, isLoud: true })
    say(null)
    await waitFor(() => sent.length === 2)
    assert.deepEqual(sent[1].news, { gone: ['r1'] })
    assert.equal(sent[1].headers.Urgency, 'high')
  } finally {
    stop()
    k.s.voice.ringing = before
  }
})
