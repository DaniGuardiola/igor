// Replies and reactions between a chat and its Matrix room: the real conversation, a fake room (no network, no crypto).
import { makeServices, newAgent, testHome, waitFor } from '../../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { MatrixError } from 'matrix-js-sdk'
import type { Message } from '@shared/types'
import { reactionsOf } from '@shared/reactions'
import { bus } from '../../bus'
import { getDb, kvGet } from '../../db'
import { saveFile } from '../../files'
import type { FakeStep } from '../../threads/fake-brain'
import { MatrixChannel } from './channel'
import { encryptAttachment } from './media'
import { messageRecovery } from './recovery'

const OWNER = '@owner:example.org'
const BOT = '@bot:example.org'
const ROOM = '!room:example.org'

type Content = Record<string, any>
interface RoomEvent {
  event_id: string
  type: string
  sender: string
  content: Content
  redacts?: string
  unsigned: { transaction_id?: string; redacted_because?: object }
  origin_server_ts: number
}

const inReplyTo = (event_id: string) => ({ 'm.relates_to': { 'm.in_reply_to': { event_id } } })
const isOf = (type: string) => (e: RoomEvent) => e.sender === BOT && e.type === type

/** An assistant with a Matrix room. `say`: what it does when it's told something that ends so; nothing otherwise */
async function setup(say: Record<string, FakeStep[]> = {}) {
  const k = makeServices({
    brain: { script: (t) => Object.entries(say).find(([end]) => t.input.text.endsWith(end))?.[1] ?? [] },
  })
  const agent = await newAgent(k.s)
  const thread = agent.mainThreadId
  const events: RoomEvent[] = []
  const typing: boolean[] = []
  let n = 0
  const add = (sender: string, type: string, content: Content, more: Partial<RoomEvent> = {}) => {
    const event = { event_id: `$${thread}-${++n}`, type, sender, content, unsigned: {}, origin_server_ts: n, ...more }
    events.push(event)
    return event
  }
  const client = {
    decryptEventIfNeeded: async () => {},
    getJoinedRoomMembers: async () => ({ joined: { [BOT]: {}, [OWNER]: {} } }),
    getRoom: () => ({ getEventForTxnId: () => undefined, getMembersWithMembership: () => [] }),
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => true }),
    sendEvent: async (_room: string, type: string, content: Content, txn: string) =>
      events.find((e) => e.unsigned.transaction_id === txn) ?? add(BOT, type, content, { unsigned: { transaction_id: txn } }),
    fetchRoomEvent: async (_room: string, id: string) => {
      const event = events.find((e) => e.event_id === id)
      if (!event) throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404)
      return event
    },
    uploadContent: async () => ({ content_uri: 'mxc://example.org/up' }),
    sendReadReceipt: async () => {},
    sendTyping: async (_room: string, on: boolean) => void typing.push(on),
  }
  const open = () => {
    const ch: any = new MatrixChannel(
      {
        id: `matrix-${thread}`,
        agentId: agent.id,
        enabled: true,
        config: { homeserver: 'https://example.org', botUserId: BOT, ownerUserId: OWNER, roomId: ROOM, roomAgentId: agent.id, dataDir: join(testHome, 'm') },
      },
      { id: agent.id, mainThreadId: thread },
      { s: k.s, db: getDb(), saveFile, publicUrl: () => 'https://igor.example.org' },
    )
    ch.session = { client, userId: BOT, flush: async () => {}, close: async () => {} }
    ch.state = 'connected'
    return ch
  }
  const t = {
    ...k,
    agent,
    thread,
    events,
    typing,
    client,
    ch: open(),
    /** another start of igor, on the same room */
    async restart() {
      await t.ch.stop()
      t.ch = open()
      t.ch.run = async () => {}
      t.ch.start()
    },
    /** the owner does something in the room; igor gets it */
    async owner(content: Content, type = 'm.room.message', more: Partial<RoomEvent> = {}) {
      const event = add(OWNER, type, content, more)
      await t.ch.handle(event)
      await t.idle()
      return event.event_id
    },
    add,
    write: (body: string, relates: Content = {}) => t.owner({ msgtype: 'm.text', body, ...relates }),
    react: (target: string, key: string) => t.owner({ 'm.relates_to': { rel_type: 'm.annotation', event_id: target, key } }, 'm.reaction'),
    redact: (redacts: string) => t.owner({}, 'm.room.redaction', { redacts }),
    async idle() {
      await waitFor(() => !k.s.conversation.isRunning(thread) && !t.ch.outbox.size(), 3000, 'the turn')
    },
    sent: () => events.filter(isOf('m.room.message')),
    messages: () => k.s.threads.messages(thread).messages.filter((m) => m.parts.length),
    /** … that's to be seen: a turn's own message has only its steps and notes */
    last: (role: Message['role']) => t.messages().findLast((m) => m.role === role && m.parts.some((p) => (p.type === 'text' && !p.private) || p.type === 'file'))!,
    told: () => k.brain.stats.inputs.map((i) => i.text),
    async end() {
      await t.ch.stop()
      await k.dispose()
    },
  }
  k.s.conversation.onOutbound((o) => t.ch.sendMessage(o))
  return t
}
const short = (m: Message) => `#${m.id.slice(0, 6)}`
const replies = (m: Message) => m.parts.filter((p) => p.type === 'reply')
const emojis = (m: Message) => reactionsOf(m.parts).map((r) => r.emoji)
const said = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
const rows = (m: Message) => getDb().prepare('SELECT event_id, emoji FROM channel_event WHERE message_id = ? ORDER BY rowid').all(m.id)

const ASKS = { hi: [{ say: 'Want me to **book** it?' }] }

test('a reply to what the assistant said, and to what they wrote, names the message', async () => {
  const t = await setup(ASKS)
  const hi = await t.write('hi')
  const [asked] = t.sent()
  const message = t.last('assistant')
  assert.deepEqual(
    rows(message).map((r) => ({ ...r })),
    [{ event_id: asked.event_id, emoji: null }],
  )

  await t.write('for two', inReplyTo(asked.event_id))
  assert.deepEqual(replies(t.last('user')), [{ type: 'reply', messageId: message.id, mine: false, text: 'Want me to book it?' }])
  assert.equal(said(t.last('user')), 'for two')
  assert.match(t.told().at(-1)!, new RegExp(`\\n\\[answers your message ${short(message)}: "Want me to book it\\?"\\]\\nfor two$`))

  // an app from before Matrix 1.13 puts the words in front
  await t.write(`> <${BOT}> Want me to **book** it?\n\nor three`, inReplyTo(asked.event_id))
  assert.equal(said(t.last('user')), 'or three')
  assert.equal(replies(t.last('user')).length, 1)

  await t.write('I meant hello', inReplyTo(hi))
  assert.deepEqual(replies(t.last('user')), [{ type: 'reply', messageId: t.messages()[0].id, mine: true, text: 'hi' }])
  await t.end()
})

test('a picture and a voice note answer a message, too', async () => {
  const t = await setup(ASKS)
  Object.assign(t.s.transcription, { available: () => true, transcribe: async () => 'yes, at eight' })
  const data = encryptAttachment(Buffer.from('data'))
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response(data.ciphertext)) as unknown as typeof fetch
  try {
    await t.write('hi')
    const [asked] = t.sent()
    const file = { ...data.file, url: 'mxc://example.org/f' }
    await t.owner({ msgtype: 'm.image', body: 'table.jpg', file, ...inReplyTo(asked.event_id) })
    assert.deepEqual(
      t.last('user').parts.map((p) => p.type),
      ['reply', 'file'],
    )
    await t.owner({ msgtype: 'm.audio', body: 'voice.ogg', file, ...inReplyTo(asked.event_id) })
    assert.equal(said(t.last('user')), '🎙️ yes, at eight')
    assert.equal(replies(t.last('user')).length, 1)
  } finally {
    globalThis.fetch = original
    await t.end()
  }
})

test('a reply to something that is no message of the chat (an approval, a notice) says its words', async () => {
  const t = await setup()
  const notice = t.add(BOT, 'm.room.message', { msgtype: 'm.text', body: '✋ **Needs your OK:** Book a table\n\n✅ yes · ❌ no' }, { unsigned: { transaction_id: 'approval-1' } })
  await t.write('make it 8 pm', inReplyTo(notice.event_id))
  assert.equal(said(t.last('user')), '(replying to: "✋ **Needs your OK:** Book a table ✅ yes · ❌ no")\nmake it 8 pm')
  assert.equal(replies(t.last('user')).length, 0)
  // nor is there anything to know of it
  await t.write('and this', inReplyTo('$gone'))
  assert.equal(said(t.last('user')), 'and this')
  await t.write(`> <${BOT}> Something old\n\nwhat was that?`, inReplyTo('$gone'))
  assert.equal(said(t.last('user')), '(replying to: "Something old")\nwhat was that?')
  await t.end()
})

test('while the server can’t say what a reply answers, the message waits; it goes in once', async () => {
  const t = await setup()
  const { fetchRoomEvent } = t.client
  t.client.fetchRoomEvent = async () => {
    throw new MatrixError({ errcode: 'M_UNKNOWN' }, 502)
  }
  const old = t.add(BOT, 'm.room.message', { msgtype: 'm.text', body: 'Hello there' })
  await assert.rejects(t.write('hi!', inReplyTo(old.event_id)))
  assert.equal(t.messages().length, 0)
  t.client.fetchRoomEvent = fetchRoomEvent
  const event = t.events.at(-1)
  await t.ch.handle(event)
  await t.ch.handle(event)
  await t.idle()
  assert.deepEqual(t.messages().map(said), ['(replying to: "Hello there")\nhi!'])
  await t.end()
})

test('a reaction on Matrix is one in the app, written the same; taking it back takes it off', async () => {
  const t = await setup(ASKS)
  await t.write('hi')
  const [asked] = t.sent()
  const now = () => emojis(t.last('assistant'))

  const heart = await t.react(asked.event_id, '❤')
  assert.deepEqual(now(), ['❤️'])
  assert.equal(t.told().length, 1, 'it hears of it with the next turn')
  // another app of theirs writes the same one differently: it's still there until both are gone
  const other = await t.react(asked.event_id, '❤️')
  assert.deepEqual(now(), ['❤️'])
  await t.redact(heart)
  assert.deepEqual(now(), ['❤️'])
  await t.redact(other)
  assert.deepEqual(now(), [])
  assert.equal(rows(t.last('assistant')).length, 1)

  // only an emoji, and only on what the assistant said
  const hi = t.events[0].event_id
  await t.react(asked.event_id, 'mxc://example.org/party')
  await t.react(asked.event_id, 'ok')
  await t.react(hi, '👍')
  await t.react('$gone', '👍')
  assert.ok(t.messages().every((m) => !emojis(m).length))
  assert.equal(t.sent().length, 1, 'and nothing is said about it')
  await t.end()
})

test('each paragraph is an event, and a reaction or a reply to one is to that one', async () => {
  const t = await setup({ hi: [{ say: 'Booked the table for 8.\n\nWant a reminder at 7?' }] })
  await t.write('hi')
  const [booked, asks] = t.sent()
  assert.deepEqual([booked.content.body, asks.content.body], ['Booked the table for 8.', 'Want a reminder at 7?'])
  await t.react(booked.event_id, '😮')
  assert.deepEqual(reactionsOf(t.last('assistant').parts), [{ type: 'reaction', emoji: '😮', part: 0 }])
  await t.end()
})

test('👍 on what it asked is the answer: a turn of theirs from Matrix', async () => {
  const t = await setup({ ...ASKS, 'book it?"': [{ say: 'Booked!' }], 'Booked!"': [] })
  await t.write('hi')
  const up = await t.react(t.sent()[0].event_id, '👍️')
  assert.deepEqual(emojis(t.messages()[1]), ['👍'])
  assert.match(t.told().at(-1)!, /^\[matrix · [^#]*\]\nreacted 👍 to your message #\S+: "Want me to book it\?"$/)
  assert.deepEqual(
    t.sent().map((e) => e.content.body),
    ['Want me to **book** it?', 'Booked!'],
  )
  assert.equal(t.typing.filter(Boolean).length, 2)
  // that one ends in silence, and looks like it
  await t.react(t.sent()[1].event_id, '👍')
  assert.equal(t.told().length, 3)
  assert.equal(t.sent().length, 2)
  assert.equal(t.typing.filter(Boolean).length, 2)
  // taken back after the turn: told with the next one, nothing starts
  await t.redact(up)
  assert.equal(t.told().length, 3)
  await t.write('hm')
  assert.match(t.told().at(-1)!, /took back their 👍 on your message/)
  await t.end()
})

test('typing in a turn that a reaction started begins with the first thing it does, not with its thoughts or notes', async () => {
  const t = await setup({ ...ASKS, 'book it?"': [{ thinking: 'Right.' }, { text: 'For two.' }, { wait: 50 }, { say: 'On it.' }] })
  await t.write('hi')
  const seen: string[] = []
  t.client.sendTyping = async (_room, on) => void seen.push(on ? 'typing' : 'done')
  const off = bus.onThread(t.thread, (e) => void (/^((REASONING|TEXT)_MESSAGE_CONTENT|TOOL_CALL_START)$/.test(e.type) && seen.push(e.type)))
  await t.react(t.sent()[0].event_id, '👍')
  off()
  assert.deepEqual(seen, ['REASONING_MESSAGE_CONTENT', 'TEXT_MESSAGE_CONTENT', 'TOOL_CALL_START', 'typing', 'done'])
  await t.end()
})

/** what igor gets when it's back: the room's history since it was last here, twice when it stopped before it could note that */
async function catchUp(t: Awaited<ReturnType<typeof setup>>, from: number) {
  let cursor = String(from)
  const recovery = messageRecovery<RoomEvent>({
    checkpoint: { load: async () => cursor, save: async (c) => void (cursor = c) },
    hasSeenAny: () => true,
    page: async (at) => ({ start: at!, end: String(t.events.length), chunk: t.events.slice(Number(at)) }),
    seen: (e) => t.ch.seen.has(e.event_id),
    receive: (e) => t.ch.handle(e),
  })
  await recovery.poll()
  await t.idle()
}

test('back after being offline: reactions, and their redactions, whatever is left of them', async () => {
  const t = await setup(ASKS)
  await t.write('hi')
  const [asked] = t.sent()
  const now = () => emojis(t.messages()[1])
  const annotates = (key: string) => ({ 'm.relates_to': { rel_type: 'm.annotation', event_id: asked.event_id, key } })
  const laugh = await t.react(asked.event_id, '😂')
  assert.deepEqual(now(), ['😂'])

  const from = t.events.length
  // the one from before was taken back; one stays; one came and went (the server keeps no content), and one whose content is still there
  t.add(OWNER, 'm.room.redaction', {}, { redacts: laugh })
  t.add(OWNER, 'm.reaction', annotates('😮'))
  const gone = t.add(OWNER, 'm.reaction', {}, { unsigned: { redacted_because: {} } })
  t.add(OWNER, 'm.room.redaction', { redacts: gone.event_id })
  const there = t.add(OWNER, 'm.reaction', annotates('🙏'))
  t.add(OWNER, 'm.room.redaction', { redacts: there.event_id })
  await catchUp(t, from)
  assert.deepEqual(now(), ['😮'])
  await catchUp(t, from)
  assert.deepEqual(now(), ['😮'])

  // stopped after it was taken in, before it was seen: the same again changes nothing
  getDb().prepare('DELETE FROM matrix_seen WHERE channel_id = ?').run(t.ch.id)
  await catchUp(t, from)
  assert.deepEqual(now(), ['😮'])
  assert.equal(t.told().length, 1)
  await t.write('so?')
  const told = t.told().at(-1)!
  assert.match(told, /reacted 😮/)
  assert.doesNotMatch(told, /😂|🙏/)
  await t.end()
})

test('messages from before their events were noted are found by what they were sent as', async () => {
  const t = await setup(ASKS)
  await t.write('hi')
  const [asked] = t.sent()
  const message = t.last('assistant')
  getDb().prepare('DELETE FROM channel_event').run()
  const heart = await t.react(asked.event_id, '❤️')
  assert.deepEqual(emojis(t.last('assistant')), ['❤️'])
  assert.equal(rows(message).length, 2)
  await t.redact(heart)
  assert.deepEqual(emojis(t.last('assistant')), [])
  getDb().prepare('DELETE FROM channel_event').run()
  await t.write('for two', inReplyTo(asked.event_id))
  assert.equal(replies(t.last('user'))[0].messageId, message.id)
  await t.end()
})

const deliver = (t: Awaited<ReturnType<typeof setup>>, parts: Message['parts']) => t.s.conversation.deliver(t.thread, { role: 'assistant', parts, source: 'schedule', push: true })
const answer = (m: Message, text: string) => ({ type: 'reply' as const, messageId: m.id, mine: m.role === 'user', text })
const pdf = () => {
  const { id: fileId, name, mime, size } = saveFile({ name: 'menu.pdf', mime: 'application/pdf', data: Buffer.from('PDF') })
  return { type: 'file' as const, fileId, name, mime, size }
}

test('what the assistant answers stands in its first event, or in front of it when it isn’t on Matrix', async () => {
  const t = await setup(ASKS)
  const hi = await t.write('hi')
  const [mine, asked] = t.messages()
  await t.s.conversation.post(t.thread, { text: 'from the app', source: 'web' })
  await t.idle()
  const web = t.last('user')
  const send = async (parts: Message['parts']) => {
    const before = t.sent().length
    const message = deliver(t, parts)
    await t.idle()
    const sent = t.sent().slice(before)
    assert.deepEqual(
      rows(message).map((r) => r.event_id),
      sent.map((e) => e.event_id),
      'each event is the message',
    )
    return sent.map((e) => [e.content.msgtype, e.content.body, e.content['m.relates_to']])
  }
  const to = (id: string) => inReplyTo(id)['m.relates_to']
  assert.deepEqual(await send([answer(mine, 'hi'), { type: 'text', text: 'Hi again' }, pdf()]), [
    ['m.text', 'Hi again', to(hi)],
    ['m.file', 'menu.pdf', undefined],
  ])
  assert.deepEqual(await send([answer(asked, 'Want me to book it?'), pdf()]), [['m.file', 'menu.pdf', to(t.sent()[0].event_id)]])
  assert.deepEqual(await send([answer(web, 'from the app'), { type: 'text', text: 'Got it' }]), [['m.text', '> from the app\n\nGot it', undefined]])
  assert.match(t.sent().at(-1)!.content.formatted_body, /^<blockquote>\n<p>from the app<\/p>\n<\/blockquote>\n<p>Got it<\/p>$/)
  assert.deepEqual(await send([answer(web, 'from the app'), pdf()]), [
    ['m.text', '> from the app', undefined],
    ['m.file', 'menu.pdf', undefined],
  ])
  // the room it was in is another one by now
  t.events.splice(0, 1)
  assert.deepEqual(await send([answer(mine, 'hi'), { type: 'text', text: 'Still here' }]), [['m.text', '> hi\n\nStill here', undefined]])
  // answers to any of a message's events are answers to it
  const file = t.sent().find((e) => e.content.msgtype === 'm.file')!
  await t.write('thanks', inReplyTo(file.event_id))
  assert.equal(replies(t.last('user'))[0].text, 'Hi again')
  await t.end()
})

test('send_to_user with reply_to in their own turn: Matrix gets that message, once, and nothing else', async () => {
  const t = await setup()
  const refs: string[] = []
  t.brain.o.script = ({ input, turn }) => (refs.push(/#\S{6}/.exec(input.text)![0]), turn === 1 ? [] : [{ tool: 'send_to_user', args: { text: 'Hello!', reply_to: refs[0] } }])
  const hi = await t.write('hi')
  await t.write('are you there?')
  assert.deepEqual(
    t.sent().map((e) => [e.content.body, e.content['m.relates_to']]),
    [['Hello!', { 'm.in_reply_to': { event_id: hi } }]],
  )
  assert.equal(t.told().length, 2)
  await t.end()
})

test('once it has answered, its 👀 for a slow answer isn’t due any more', async () => {
  const t = await setup({ slow: [{ wait: 60 }, { say: 'Here.' }, { wait: 150 }] })
  const writing = t.write('slow')
  await waitFor(() => t.ch.eyes)
  await waitFor(() => t.sent().length === 1)
  assert.equal(t.ch.eyes, null)
  await writing
  await t.end()
})

test('a reply that didn’t get out before a restart is still one after it', async () => {
  const t = await setup()
  const hi = await t.write('hi')
  t.ch.state = 'connecting'
  deliver(t, [answer(t.last('user'), 'hi'), { type: 'text', text: 'Late' }])
  await t.restart()
  await t.idle()
  assert.deepEqual(
    t.sent().map((e) => [e.content.body, e.content['m.relates_to']]),
    [['Late', { 'm.in_reply_to': { event_id: hi } }]],
  )
  assert.equal(rows(t.last('assistant')).length, 1)
  assert.deepEqual(kvGet(`matrix.outbox.${t.ch.id}`), [])
  await t.end()
})

test('the assistant reacts to any message of theirs from Matrix; what they react with in the app stays there', async () => {
  const t = await setup(ASKS)
  const hi = await t.write('hi')
  await t.write('later')
  const [first, asked] = t.messages()
  t.s.threads.react(t.s.threads.react(first, '👋', true), '❤️', true)
  t.s.conversation.react(asked.id, '😂', true, 'web')
  await t.idle()
  assert.deepEqual(
    t.events.filter(isOf('m.reaction')).map((e) => e.content['m.relates_to']),
    ['👋', '❤️'].map((key) => ({ rel_type: 'm.annotation', event_id: hi, key })),
  )
  await t.end()
})

test('a message that’s gone takes its events with it, and a reaction on them is nothing', async () => {
  const t = await setup(ASKS)
  await t.write('hi')
  const [asked] = t.sent()
  const message = t.last('assistant')
  const heart = await t.react(asked.event_id, '❤️')
  getDb().prepare('DELETE FROM message WHERE id = ?').run(message.id)
  assert.deepEqual(rows(message), [])
  await t.redact(heart)
  await t.react(asked.event_id, '👍')
  assert.equal(t.told().length, 1)
  await t.end()
})
