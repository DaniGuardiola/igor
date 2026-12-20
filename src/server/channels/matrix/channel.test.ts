// MatrixChannel behaviour with a fake Matrix client and fake services (no network, no crypto).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'igor-home-'))
process.env.IGOR_HOME = home
const { ensureHome } = await import('../../config')
ensureHome()
const { openDb } = await import('../../db')
const db = openDb(':memory:')
const { bus } = await import('../../bus')
const { MatrixChannel } = await import('./channel')
const { encryptAttachment } = await import('./media')
const { getChannel } = await import('./store')
const { paths } = await import('../../config')
test.after(() => rmSync(home, { recursive: true, force: true }))

const OWNER = '@owner:example.org'
const BOT = '@bot:matrix.org'
const ROOM = '!room:matrix.org'
const OLD_ROOM = '!old:matrix.org'

/** a joined room the fake client knows (encrypted unless listed in `plain`) */
function fakeRoom(roomId: string, opts: { invited?: string[]; name?: string } = {}) {
  return {
    roomId,
    getEventForTxnId: () => undefined,
    getMyMembership: () => 'join',
    getMembersWithMembership: (m: string) => (m === 'invite' ? (opts.invited ?? []).map((userId) => ({ userId })) : []),
    currentState: { getStateEvents: () => (opts.name ? { getContent: () => ({ name: opts.name }) } : null) },
  }
}

type SetupOpts = {
  running?: boolean
  pending?: string | null
  transcribe?: (p: string) => Promise<string>
  keepLinks?: boolean
  /** channel config overrides (e.g. a room of another agent) */
  config?: object
  agent?: { name: string; avatar: string | null }
}

function setup(opts: SetupOpts = {}) {
  if (!opts.keepLinks) db.prepare("DELETE FROM kv WHERE key LIKE 'matrix.approvals%'").run()
  const posts: any[] = []
  const resolved: [string, boolean, string][] = []
  const sent: { room: string; type: string; content: any; txnId: string }[] = []
  const receipts: string[] = []
  const typing: boolean[] = []
  const external = new Set<string>()
  let running = opts.running ?? false
  const s: any = {
    conversation: {
      post: async (threadId: string, m: any) => {
        posts.push({ threadId, ...m })
        external.add(m.externalId)
        return { id: 'm' + posts.length }
      },
      isRunning: () => running,
    },
    threads: { findByExternalId: (id: string) => (external.has(id) ? { id: 'x' } : null) },
    approvals: {
      resolve: (id: string, ok: boolean, via: string) => {
        resolved.push([id, ok, via])
        return { id }
      },
      latestPending: () => (opts.pending ? { id: opts.pending } : null),
      pending: (agentId: string) => db.prepare("SELECT id FROM approval WHERE status = 'pending' AND agent_id = ?").all(agentId),
    },
    transcription: { available: () => !!opts.transcribe, transcribe: (p: string) => opts.transcribe!(p) },
    agents: { get: () => ({ id: 'ag1', mainThreadId: 'main1', ...(opts.agent ?? { name: 'Ada', avatar: null }) }), helloOnMatrix: async () => {} },
  }
  const files: any[] = []
  let n = 0
  const calls: { createRoom: any[]; leave: string[]; accountData: any[]; displayName: string[]; avatarUrl: string[]; uploads: any[]; roomName: string[] } = {
    createRoom: [],
    leave: [],
    accountData: [],
    displayName: [],
    avatarUrl: [],
    uploads: [],
    roomName: [],
  }
  const rooms = new Map<string, any>([
    [ROOM, fakeRoom(ROOM)],
    [OLD_ROOM, fakeRoom(OLD_ROOM)],
  ])
  const unencrypted = new Set<string>()
  let profile: { displayname?: string; avatar_url?: string } = { displayname: 'Old name', avatar_url: 'mxc://matrix.org/old' }
  let direct: Record<string, string[]> = { [OWNER]: [OLD_ROOM] }
  const client: any = {
    decryptEventIfNeeded: async () => {},
    getJoinedRoomMembers: async () => ({ joined: { [BOT]: {}, [OWNER]: {} } }),
    getRoom: (id: string) => rooms.get(id) ?? null,
    getRooms: () => [...rooms.values()],
    getCrypto: () => ({ isEncryptionEnabledInRoom: async (id: string) => rooms.has(id) && !unencrypted.has(id) }),
    createRoom: async (o: any) => {
      calls.createRoom.push(o)
      const roomId = `!new${calls.createRoom.length}:matrix.org`
      rooms.set(roomId, fakeRoom(roomId, { invited: [OWNER], name: o.name }))
      return { room_id: roomId }
    },
    leave: async (id: string) => {
      calls.leave.push(id)
      rooms.delete(id)
      return {}
    },
    getAccountData: (type: string) => (type === 'm.direct' ? { getContent: () => direct } : undefined),
    setAccountData: async (type: string, content: any) => {
      calls.accountData.push([type, content])
      if (type === 'm.direct') direct = content
      return {}
    },
    getProfileInfo: async () => profile,
    setDisplayName: async (name: string) => {
      calls.displayName.push(name)
      profile = { ...profile, displayname: name }
      return {}
    },
    setAvatarUrl: async (url: string) => {
      calls.avatarUrl.push(url)
      profile = { ...profile, avatar_url: url }
      return {}
    },
    setRoomName: async (_room: string, name: string) => void calls.roomName.push(name),
    sendEvent: async (room: string, type: string, content: any, txnId: string) => {
      sent.push({ room, type, content, txnId })
      return { event_id: `$sent${++n}` }
    },
    fetchRoomEvent: async () => ({ content: {} }),
    sendReadReceipt: async (ev: any) => void receipts.push(ev.getId()),
    sendTyping: async (_r: string, t: boolean) => void typing.push(t),
    uploadContent: async (data: Buffer, o: any) => {
      calls.uploads.push({ data, ...o })
      return { content_uri: 'mxc://matrix.org/up' }
    },
    redactEvent: async () => ({}),
  }
  const row = {
    id: 'matrix-test',
    agentId: 'ag1',
    enabled: true,
    config: {
      homeserver: 'https://matrix.org',
      botUserId: BOT,
      ownerUserId: OWNER,
      roomId: ROOM,
      roomAgentId: 'ag1',
      dataDir: join(home, 'channels/matrix-test'),
      ...opts.config,
    } as any,
  }
  const ch: any = new MatrixChannel(
    row,
    { id: 'ag1', mainThreadId: 'main1' },
    {
      s,
      db,
      publicUrl: () => 'https://igor.example.org',
      saveFile: (f) => {
        const path = join(home, `file${files.length}`)
        writeFileSync(path, f.data)
        files.push({ ...f, path })
        return { id: `f${files.length}`, path }
      },
    },
  )
  ch.session = { client, userId: BOT, deviceId: 'D', flush: async () => {}, close: async () => {} }
  ch.state = 'connected'
  ch.token = 'tok'
  return { ch, client, calls, rooms, unencrypted, row, posts, resolved, sent, receipts, typing, files, setRunning: (v: boolean) => (running = v) }
}

const ev = (id: string, content: any, type = 'm.room.message', sender = OWNER) => ({ event_id: id, type, sender, content, origin_server_ts: 1, room_id: ROOM }) as any
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms))

test('text from the owner is posted once to the main thread with a read receipt', async () => {
  const t = setup()
  await t.ch.handle(ev('$1', { msgtype: 'm.text', body: 'hello' }))
  await t.ch.handle(ev('$1', { msgtype: 'm.text', body: 'hello' })) // replay
  await t.ch.handle(ev('$2', { msgtype: 'm.text', body: 'mine' }, 'm.room.message', BOT)) // bot's own
  assert.deepEqual(t.posts, [{ threadId: 'main1', text: 'hello', fileIds: [], source: 'matrix', externalId: '$1' }])
  assert.deepEqual(t.receipts, ['$1'])
  await t.ch.stop()
})

test('yes/no answers a pending approval instead of becoming a message', async () => {
  const t = setup({ pending: 'ap1' })
  await t.ch.handle(ev('$3', { msgtype: 'm.text', body: 'Yes!' }))
  await t.ch.handle(ev('$4', { msgtype: 'm.text', body: 'yes, and also book dinner' }))
  assert.deepEqual(t.resolved, [['ap1', true, 'matrix']])
  assert.equal(t.posts.length, 1)
  await t.ch.stop()
})

test('approval request is sent with reaction hints; a ✅ reaction resolves it; closing edits the message', async () => {
  const t = setup()
  db.prepare(
    "INSERT INTO approval (id, agent_id, thread_id, tool_name, title, detail, effect, status, created_at) VALUES ('ap2','ag1','main1','mail_send','Send an email to Ana','To: ana@x.com','external','pending','now')",
  ).run()
  t.ch.sendApproval({ id: 'ap2', agentId: 'ag1', threadId: 'main1', title: 'Send an email to Ana', detail: 'To: ana@x.com', status: 'pending' })
  await settle()
  assert.equal(t.sent[0].txnId, 'approval-ap2')
  assert.match(t.sent[0].content.body, /^✋ \*\*Needs your OK:\*\* Send an email to Ana/)
  assert.deepEqual(
    t.sent.slice(1).map((x) => [x.type, x.content['m.relates_to'].key]),
    [
      ['m.reaction', '✅'],
      ['m.reaction', '❌'],
    ],
  )
  await t.ch.handle(ev('$5', { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$sent1', key: '✅️' } }, 'm.reaction'))
  assert.deepEqual(t.resolved, [['ap2', true, 'matrix']])
  db.prepare("UPDATE approval SET status = 'approved' WHERE id = 'ap2'").run()
  t.ch.onAppEvent({ type: 'approvals.changed', agentId: 'ag1' })
  await settle()
  const edit = t.sent.at(-1)!
  assert.equal(edit.content['m.relates_to'].rel_type, 'm.replace')
  assert.equal(edit.content['m.relates_to'].event_id, '$sent1')
  assert.match(edit.content['m.new_content'].body, /✅ You said yes$/)
  await t.ch.stop()
})

test('voice note: downloaded, decrypted, saved, transcribed, posted with the audio file', async () => {
  const audio = Buffer.from('OggS fake audio')
  const enc = encryptAttachment(audio)
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response(enc.ciphertext)) as typeof fetch
  try {
    const t = setup({ transcribe: async () => ' buy milk ' })
    await t.ch.handle(ev('$6', { msgtype: 'm.audio', body: 'Voice message', info: { mimetype: 'audio/ogg' }, file: { ...enc.file, url: 'mxc://matrix.org/v' } }))
    assert.deepEqual(t.files[0].data, audio)
    assert.equal(t.files[0].threadId, 'main1')
    assert.deepEqual(t.posts, [{ threadId: 'main1', text: '🎙️ buy milk', fileIds: ['f1'], source: 'matrix', externalId: '$6' }])
    await t.ch.stop()
  } finally {
    globalThis.fetch = original
  }
})

test('video gets a polite refusal; transcription unavailable gets a notice, no post', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response(Buffer.from('x'))) as typeof fetch
  try {
    const t = setup()
    await t.ch.handle(ev('$7', { msgtype: 'm.video', body: 'v.mp4', url: 'mxc://matrix.org/v' }))
    await t.ch.handle(ev('$8', { msgtype: 'm.audio', body: 'voice', url: 'mxc://matrix.org/a' }))
    await settle()
    assert.equal(t.posts.length, 0)
    assert.match(t.sent[0].content.body, /can’t watch videos/)
    assert.match(t.sent[1].content.body, /can’t listen to voice notes/)
    await t.ch.stop()
  } finally {
    globalThis.fetch = original
  }
})

test('a message that keeps failing is retried, then given up with a notice so later ones flow', async () => {
  const t = setup()
  t.ch.deps.s.conversation.post = async () => {
    throw new Error('agent is busy')
  }
  await assert.rejects(t.ch.handle(ev('$9', { msgtype: 'm.text', body: 'hi' })), /agent is busy/)
  t.ch.poison.set('$9', Date.now() - 11 * 60_000)
  await t.ch.handle(ev('$9', { msgtype: 'm.text', body: 'hi' }))
  await settle()
  assert.match(t.sent[0].content.body, /couldn’t take one of your messages/)
  assert.equal(t.ch.seen.has('$9'), true)
  await t.ch.stop()
})

test('outbound: each paragraph is a text of its own, with a txn id of its own', async () => {
  const t = setup()
  const message = { id: 'msg2', threadId: 'main1', role: 'assistant' as const, source: 'web' as const, runId: null, createdAt: '' }
  t.ch.sendMessage({
    agentId: 'ag1',
    threadId: 'main1',
    kind: 'reply',
    message: {
      ...message,
      parts: [
        { type: 'text', text: 'Done.' },
        { type: 'text', text: 'Two options:\n\n- a\n- b' },
      ],
    },
  })
  await settle()
  assert.deepEqual(
    t.sent.map((x) => [x.txnId, x.content.body]),
    [
      ['igor-msg2', 'Done.'],
      ['igor-msg2-t1', 'Two options:\n\n- a\n- b'],
    ],
  )
  await t.ch.stop()
})

test('outbound reply: markdown text with stable txn id, then an encrypted file', async () => {
  const t = setup()
  const path = join(paths.files, 'report.pdf')
  mkdirSync(paths.files, { recursive: true })
  writeFileSync(path, 'PDFDATA')
  db.prepare("INSERT INTO file (id, thread_id, name, mime, size, path, created_at) VALUES ('fo1','main1','report.pdf','application/pdf',7,?,'now')").run(path)
  t.ch.sendMessage({
    agentId: 'ag1',
    threadId: 'main1',
    kind: 'reply',
    message: {
      id: 'msg1',
      threadId: 'main1',
      role: 'assistant',
      source: 'web',
      runId: null,
      createdAt: '',
      parts: [
        { type: 'text', text: 'Here **it** is' },
        { type: 'file', fileId: 'fo1', name: 'report.pdf', mime: 'application/pdf', size: 7 },
      ],
    },
  })
  await settle()
  assert.equal(t.sent[0].txnId, 'igor-msg1')
  assert.equal(t.sent[0].content.formatted_body, '<p>Here <strong>it</strong> is</p>')
  assert.equal(t.sent[1].txnId, 'igor-msg1-f0')
  assert.equal(t.sent[1].content.msgtype, 'm.file')
  assert.equal(t.sent[1].content.file.url, 'mxc://matrix.org/up')
  assert.equal(t.sent[1].content.info.size, 7)

  // a link to what the computer isn't given, put in its place there
  const other = join(home, 'made-up-secret')
  writeFileSync(other, 'SECRET')
  rmSync(path)
  symlinkSync(other, path)
  await assert.rejects(t.ch.sendFile('fo1', 'igor-link'), /missing on disk/)
  assert.equal(t.sent.length, 2)
  await t.ch.stop()
})

const pushMessage = (ch: any, id: string, text: string) =>
  ch.sendMessage({
    agentId: 'ag1',
    threadId: 'main1',
    kind: 'push',
    message: { id, threadId: 'main1', role: 'assistant', source: 'agent', runId: null, createdAt: '', parts: [{ type: 'text', text }] },
  })

test('a message still queued at shutdown is sent once after a restart, never into another room', async () => {
  kvClear()
  const first = setup()
  first.ch.state = 'connecting'
  pushMessage(first.ch, 'msgP', 'Your flight is at 9')
  await first.ch.stop()
  assert.equal(first.sent.length, 0)

  const again = setup()
  again.ch.run = async () => {}
  again.ch.start()
  await settle()
  assert.deepEqual(
    again.sent.map((x) => [x.room, x.txnId, x.content.body]),
    [[ROOM, 'igor-msgP', 'Your flight is at 9']],
  )
  await again.ch.stop()

  const third = setup()
  third.ch.run = async () => {}
  third.ch.start()
  await settle()
  assert.equal(third.sent.length, 0)
  await third.ch.stop()

  const old = setup()
  old.ch.state = 'connecting'
  pushMessage(old.ch, 'msgQ', 'for the old room')
  await old.ch.outbox.stop()
  await old.ch.stop()
  const moved = setup({ config: { roomId: OLD_ROOM } })
  moved.ch.run = async () => {}
  moved.ch.start()
  await settle()
  assert.equal(moved.sent.length, 0)
  assert.equal((db.prepare("SELECT value FROM kv WHERE key = 'matrix.outbox.matrix-test'").get() as any).value, '[]')
  await moved.ch.stop()
})

test('a message queued before any room existed is not resent after a restart (it may be for another assistant)', async () => {
  kvClear()
  const noRoom = { config: { roomId: '', roomAgentId: undefined } }
  const first = setup(noRoom)
  first.ch.state = 'connecting'
  pushMessage(first.ch, 'msgE', 'meant for the one before')
  await first.ch.stop()
  assert.equal(first.sent.length, 0)

  const next = setup(noRoom)
  next.ch.run = async () => {}
  next.ch.start()
  next.ch.room = ROOM // the room this start opens
  await settle()
  assert.equal(next.sent.length, 0)
  assert.equal((db.prepare("SELECT value FROM kv WHERE key = 'matrix.outbox.matrix-test'").get() as any).value, '[]')
  await next.ch.stop()
})

test('typing follows igor.run on the main thread; takeover thread events send nothing (the link comes as a push message)', async () => {
  const t = setup({ running: true })
  const run = (status: string) => bus.publishThread('main1', { seq: 1, runId: 'r', type: 'CUSTOM', data: { type: 'CUSTOM', name: 'igor.run', value: { runId: 'r', status } } })
  run('running')
  await settle()
  assert.deepEqual(t.typing, [true])
  t.setRunning(false)
  run('done')
  await settle()
  assert.deepEqual(t.typing, [true, false])

  t.ch.onAppEvent({ type: 'thread.changed', threadId: 'task9', agentId: 'ag1' })
  const takeover = { id: 'tk1', agentId: 'ag1', threadId: 'task9', reason: 'log in to the bank', status: 'requested', url: '/takeover/abc', createdAt: '' }
  for (let i = 0; i < 2; i++) bus.publishThread('task9', { seq: i, runId: 'r', type: 'CUSTOM', data: { type: 'CUSTOM', name: 'igor.takeover', value: takeover } })
  await settle()
  assert.equal(t.sent.length, 0)
  await t.ch.stop()
  assert.equal(t.ch.taps.size, 0) // after stop, bus taps are gone
})

test('room with someone else in it: nothing is sent', async () => {
  const t = setup()
  t.ch.session.client.getJoinedRoomMembers = async () => ({ joined: { [BOT]: {}, [OWNER]: {}, '@eve:x': {} } })
  t.ch.outbox.stop() // keep the test fast: send directly
  await assert.rejects(t.ch.sendText('secret', 'x1'), /Somebody else is in its chat/)
  assert.equal(t.sent.length, 0)
  await t.ch.stop()
})

const addApproval = (id: string, status = 'pending') =>
  db
    .prepare("INSERT INTO approval (id, agent_id, thread_id, tool_name, title, detail, effect, status, created_at) VALUES (?, 'ag1', 'main1', 'mail_send', ?, '', 'external', ?, 'now')")
    .run(id, `Request ${id}`, status)
const fallbackReply = (to: string, text: string) => ({
  msgtype: 'm.text',
  body: `> <${BOT}> ✋ **Needs your OK:** something\n>\n> ✅ yes · ❌ no\n\n${text}`,
  'm.relates_to': { 'm.in_reply_to': { event_id: to } },
})

test('a reply "yes" with a legacy fallback answers the approval it replies to', async () => {
  const t = setup({ pending: 'other' })
  addApproval('ap3')
  t.ch.sendApproval({ id: 'ap3', agentId: 'ag1', threadId: 'main1', title: 'Request ap3', detail: '', status: 'pending' })
  await settle()
  await t.ch.handle(ev('$10', fallbackReply('$sent1', 'yes')))
  assert.deepEqual(t.resolved, [['ap3', true, 'matrix']])
  assert.equal(t.posts.length, 0)
  assert.deepEqual(t.receipts, ['$10'])
  await t.ch.stop()
})

test('a reply "yes" to a closed approval never approves another pending one', async () => {
  const t = setup({ pending: 'apB' })
  addApproval('apA')
  t.ch.sendApproval({ id: 'apA', agentId: 'ag1', threadId: 'main1', title: 'Request apA', detail: '', status: 'pending' })
  await settle()
  db.prepare("UPDATE approval SET status = 'expired' WHERE id = 'apA'").run() // expired / answered on the web
  t.ch.onAppEvent({ type: 'approvals.changed', agentId: 'ag1' })
  await settle()
  await t.ch.handle(ev('$11', { msgtype: 'm.text', body: 'yes', 'm.relates_to': { 'm.in_reply_to': { event_id: '$sent1' } } }))
  await settle()
  assert.deepEqual(t.resolved, [])
  assert.equal(t.posts.length, 0)
  assert.match(t.sent.at(-1)!.content.body, /There was no answer in time/)
  // a "yes" replying to something that isn't an approval is just a message
  await t.ch.handle(ev('$12', { msgtype: 'm.text', body: 'yes', 'm.relates_to': { 'm.in_reply_to': { event_id: '$someMessage' } } }))
  assert.deepEqual(t.resolved, [])
  assert.equal(t.posts.length, 1)
  assert.equal(t.posts[0].text, 'yes')
  await t.ch.stop()
})

test('after a restart, answers to a stale approval message get a notice and the message is closed', async () => {
  addApproval('apOld')
  const first = setup()
  first.ch.sendApproval({ id: 'apOld', agentId: 'ag1', threadId: 'main1', title: 'Request apOld', detail: '', status: 'pending' })
  await settle()
  await first.ch.stop()
  db.prepare("UPDATE approval SET status = 'expired' WHERE id = 'apOld'").run() // the new process expired it
  const t = setup({ keepLinks: true, pending: 'apNew' }) // link reloaded from kv
  assert.equal(t.ch.approvals.length, 1)
  await t.ch.handle(ev('$13', { msgtype: 'm.text', body: 'yes', 'm.relates_to': { 'm.in_reply_to': { event_id: '$sent1' } } }))
  await settle()
  assert.deepEqual(t.resolved, [])
  assert.equal(t.posts.length, 0)
  const bodies = t.sent.map((x) => x.content.body ?? '')
  assert.ok(bodies.some((b) => /There was no answer in time/.test(b)))
  const edit = t.sent.find((x) => x.content['m.relates_to']?.rel_type === 'm.replace')!
  assert.equal(edit.content['m.relates_to'].event_id, '$sent1')
  assert.match(edit.content['m.new_content'].body, /No answer, so it didn’t$/)
  assert.equal(t.ch.approvals.length, 0)
  // a ✅ on it now also says it is closed instead of doing nothing
  const before = t.sent.length
  await t.ch.handle(ev('$14', { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$sent1', key: '✅' } }, 'm.reaction'))
  await settle()
  assert.deepEqual(t.resolved, [])
  assert.match(t.sent.slice(before).at(-1)!.content.body, /There was no answer in time/)
  await t.ch.stop()
})

test('a reaction from the assistant reaches Matrix on the message it reacted to, only when it came from Matrix', async () => {
  const t = setup()
  db.prepare("INSERT OR IGNORE INTO agent (id, slug, name, model, created_at) VALUES ('ag1', 'ag1', 'Ada', 'm', 'now')").run()
  db.prepare("INSERT OR IGNORE INTO thread (id, agent_id, kind, created_at, updated_at) VALUES ('main1', 'ag1', 'main', 'now', 'now')").run()
  const msg = db.prepare("INSERT INTO message (id, thread_id, role, parts, source, run_id, external_id, created_at) VALUES (?, 'main1', 'user', '[]', ?, NULL, ?, 'now')")
  msg.run('mx1', 'matrix', '$own1')
  msg.run('web1', 'web', null)
  const react = (messageId: string, emoji: string, thread = 'main1') =>
    bus.publishThread(thread, { seq: 1, runId: 'r', type: 'CUSTOM', data: { type: 'CUSTOM', name: 'igor.reaction', value: { messageId, reactions: [{ type: 'reaction', emoji }] } } })
  react('mx1', '👍')
  react('mx1', '👍') // same reaction again: same txn id, Matrix dedupes
  react('web1', '❤️') // from the web: shown there only
  await settle()
  const reactions = t.sent.filter((x) => x.type === 'm.reaction')
  assert.deepEqual(
    reactions.map((x) => [x.content['m.relates_to'].event_id, x.content['m.relates_to'].key]),
    [
      ['$own1', '👍'],
      ['$own1', '👍'],
    ],
  )
  assert.equal(reactions[0].txnId, reactions[1].txnId)
  await t.ch.stop()
})

/** a db channel row matching setup()'s channel id, with the given config overrides */
function storeRow(config: Record<string, unknown>) {
  db.prepare("DELETE FROM channel WHERE id = 'matrix-test'").run()
  const base = { homeserver: 'https://matrix.org', botUserId: BOT, ownerUserId: OWNER, dataDir: join(home, 'channels/matrix-test') }
  db.prepare("INSERT INTO channel (id, kind, agent_id, config, enabled) VALUES ('matrix-test', 'matrix', NULL, ?, 1)").run(JSON.stringify({ ...base, ...config }))
}

test('the first start for an agent opens one new encrypted DM with the owner and leaves the old room; restarts reuse it', async () => {
  storeRow({ roomId: OLD_ROOM }) // a room from before: no roomAgentId
  const t = setup({ config: { roomId: OLD_ROOM, roomAgentId: undefined } })
  assert.equal(t.ch.room, '') // the old room is never used
  await t.ch.ensureRoom()

  assert.equal(t.calls.createRoom.length, 1)
  const opts = t.calls.createRoom[0]
  assert.equal(opts.is_direct, true)
  assert.equal(opts.preset, 'trusted_private_chat')
  assert.equal(opts.name, 'Ada')
  assert.deepEqual(opts.invite, [OWNER])
  assert.deepEqual(opts.initial_state.find((e: any) => e.type === 'm.room.encryption').content, { algorithm: 'm.megolm.v1.aes-sha2' })
  assert.notEqual(opts.initial_state.find((e: any) => e.type === 'm.room.history_visibility').content.history_visibility, 'joined')

  const newRoom = '!new1:matrix.org'
  const stored = getChannel(db, 'matrix-test')!.config
  assert.equal(stored.roomId, newRoom)
  assert.equal(stored.roomAgentId, 'ag1')
  assert.deepEqual(t.ch.config, stored) // in step with the db, so reconcile doesn't restart the channel
  assert.deepEqual(t.calls.leave.sort(), [OLD_ROOM, ROOM].sort()) // every other room the bot was in
  assert.deepEqual(t.calls.accountData, [['m.direct', { [OWNER]: [newRoom] }]])

  // the owner hasn't accepted the invite yet: sending still works, into the new room
  t.client.getJoinedRoomMembers = async () => ({ joined: { [BOT]: {} } })
  t.ch.outbox.stop()
  await t.ch.sendText('hello', 'x1')
  assert.equal(t.sent.at(-1)!.room, newRoom)
  await t.ch.stop()

  // restart: same room, nothing created or left
  const again = setup({ config: stored })
  again.rooms.set(newRoom, fakeRoom(newRoom, { invited: [OWNER] }))
  await again.ch.ensureRoom()
  assert.equal(again.calls.createRoom.length, 0)
  assert.equal(again.calls.leave.length, 0)
  assert.equal(again.ch.room, newRoom)
  await again.ch.stop()
})

test('a room that belongs to another agent is replaced, and its approval messages are forgotten', async () => {
  storeRow({ roomId: ROOM, roomAgentId: 'ag0' })
  kvClear()
  db.prepare("INSERT INTO kv (key, value) VALUES ('matrix.approvals.matrix-test', ?)").run(JSON.stringify([{ approvalId: 'old', eventId: '$e', reactions: [] }]))
  const t = setup({ config: { roomId: ROOM, roomAgentId: 'ag0' }, keepLinks: true })
  assert.equal(t.ch.approvals.length, 1)
  await t.ch.ensureRoom()
  assert.equal(t.calls.createRoom.length, 1)
  assert.equal(t.ch.approvals.length, 0)
  assert.equal(getChannel(db, 'matrix-test')!.config.roomAgentId, 'ag1')
  await t.ch.stop()
})

test('a room made while the owner’s Matrix ID changed is not kept: they could never get into it', async () => {
  storeRow({ roomId: '' })
  const t = setup({ config: { roomId: '', roomAgentId: undefined } })
  const { createRoom } = t.client
  t.client.createRoom = async (o: any) => {
    storeRow({ ownerUserId: '@owner:beeper.com', roomId: '' })
    return createRoom(o)
  }
  await assert.rejects(t.ch.ensureRoom(), /Matrix ID changed/)
  assert.equal(getChannel(db, 'matrix-test')!.config.roomId, '')
  await t.ch.stop()
})

function kvClear() {
  db.prepare("DELETE FROM kv WHERE key LIKE 'matrix.%'").run()
}

test('the bot profile follows the agent: name, avatar uploaded once, room name; no avatar clears the old one', async () => {
  kvClear()
  const dir = join(paths.agents, 'ada')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'avatar.png'), 'PNGDATA')
  const agent = { name: 'Ada', avatar: '/avatars/ada.png?v=1' }
  const t = setup({ agent })
  await t.ch.syncProfile(true)
  assert.deepEqual(t.calls.displayName, ['Ada'])
  assert.equal(t.calls.uploads.length, 1)
  assert.equal(t.calls.uploads[0].type, 'image/png')
  assert.deepEqual(t.calls.uploads[0].data, Buffer.from('PNGDATA'))
  assert.deepEqual(t.calls.avatarUrl, ['mxc://matrix.org/up'])
  assert.deepEqual(t.calls.roomName, ['Ada'])
  await t.ch.syncProfile() // nothing changed
  assert.equal(t.calls.uploads.length, 1)
  assert.equal(t.calls.displayName.length, 1)
  await t.ch.stop()

  // after a restart the same picture isn't uploaded again
  const again = setup({ agent })
  await again.ch.syncProfile(true)
  assert.equal(again.calls.uploads.length, 0)
  assert.deepEqual(again.calls.avatarUrl, ['mxc://matrix.org/up'])
  await again.ch.stop()

  const plain = setup({ agent: { name: 'Ada', avatar: null } })
  await plain.ch.syncProfile(true)
  assert.deepEqual(plain.calls.avatarUrl, [''])
  await plain.ch.stop()
})

test('never sends to a room that is unsynced, unencrypted, or has a stranger invited', async () => {
  const t = setup()
  t.ch.outbox.stop()
  t.unencrypted.add(ROOM)
  await assert.rejects(t.ch.sendText('x', 'u1'), /not encrypted/)
  t.rooms.delete(ROOM)
  await assert.rejects(t.ch.sendText('x', 'u2'), /hasn't synced/)
  t.rooms.set(ROOM, fakeRoom(ROOM, { invited: ['@eve:x'] }))
  t.unencrypted.clear()
  await assert.rejects(t.ch.sendText('x', 'u3'), /Somebody else is in its chat/)
  assert.equal(t.sent.length, 0)
  await t.ch.stop()
})

test('what the owner did with the invite shows, and one who left can be invited again', async () => {
  const t = setup()
  const invited: string[][] = []
  t.client.invite = async (...a: string[]) => void invited.push(a)
  const says = () => t.ch.status()
  assert.deepEqual(says(), { state: 'connected', detail: null })
  t.ch.setMembership('invite')
  assert.deepEqual(says(), { state: 'waiting', detail: 'Accept the invite in your Matrix app.' })
  t.ch.setMembership('leave')
  assert.deepEqual(says(), { state: 'left', detail: 'You left the chat.' })
  await t.ch.inviteOwner()
  assert.deepEqual(invited, [[ROOM, OWNER]])
  assert.equal(says().state, 'waiting')
  t.ch.setState('error', 'Lost it.')
  assert.deepEqual(says(), { state: 'error', detail: 'Lost it.' })
  await t.ch.stop()
})

test('what the owner read on Matrix is read in igor: up to the last message of ours before it', async () => {
  const t = setup()
  const read: [string, string][] = []
  const known = new Map(['a', 'b-f0', 'c'].map((id, i) => [id, { id, threadId: 'main1', createdAt: `2026-12-01T10:00:0${i}.000Z` }]))
  Object.assign(t.ch.deps.s.threads, { findMessage: (id: string) => known.get(id) ?? null, markRead: (id: string, at: string) => read.push([id, at]) })
  // ours, one with a file, the owner's, an approval
  const events = (
    [
      ['$1', 'igor-a'],
      ['$2', 'igor-b-f0'],
      ['$3', 'igor-c-f1'],
      ['$4', undefined],
      ['$5', 'approval-x'],
    ] as const
  ).map(([id, transaction_id]) => ({ getId: () => id, getUnsigned: () => ({ transaction_id }), getTxnId: () => undefined }))
  const room = { getLiveTimeline: () => ({ getEvents: () => events }) }
  const receipt = (id: string, who = OWNER, type = 'm.read') => t.ch.onReceipt({ [id]: { [type]: { [who]: { ts: 1 } } } }, room)
  receipt('$1')
  receipt('$2')
  receipt('$5')
  assert.deepEqual(
    read.map(([, at]) => at),
    ['2026-12-01T10:00:00.000Z', '2026-12-01T10:00:01.000Z', '2026-12-01T10:00:02.000Z'],
  )
  // its own, and one it doesn't know
  receipt('$3', BOT)
  receipt('$9')
  assert.equal(read.length, 3)
  await t.ch.stop()
})

test("a background task's question, which the chat shows as well, is one Matrix message, closed once", async () => {
  const t = setup()
  const { createApprovals } = await import('../../tools/approvals')
  let seq = 0
  Object.assign(t.ch.deps.s.threads, {
    appendEvent: (threadId: string, runId: string | null, ev: any) => bus.publishThread(threadId, { seq: ++seq, runId, type: ev.type, data: ev }),
  })
  t.ch.deps.s.connectors = { words: () => null }
  // as matrix.ts does
  const approvals = createApprovals(t.ch.deps.s)
  approvals.onRequested((a) => t.ch.sendApproval(a))
  const off = bus.on((e) => t.ch.onAppEvent(e))
  t.ch.onAppEvent({ type: 'thread.changed', threadId: 'task1', agentId: 'ag1' })
  const answer = approvals.request(
    { agentId: 'ag1', threadId: 'task1', mainThreadId: 'main1', runId: 'r1', trigger: 'schedule', userInitiated: false, signal: new AbortController().signal, markSent() {}, activity() {} },
    { toolName: 'mail_send', title: 'Email Wren', detail: '', effect: 'external' },
  )
  await settle()
  const messages = () =>
    t.sent.filter((x) => x.type === 'm.room.message').map((x) => [x.content['m.relates_to']?.rel_type ?? 'new', x.content.body.replace(/^\* /, '').split('\n')[0], /You said yes/.test(x.content.body)])
  assert.deepEqual(messages(), [['new', '✋ **Needs your OK:** Email Wren', false]])
  // answered in the app
  approvals.resolve(approvals.latestPending('ag1')!.id, true, 'web')
  assert.equal(await answer, 'approved')
  await settle()
  assert.deepEqual(messages().slice(1), [['m.replace', '✋ **Needs your OK:** Email Wren', true]])
  off()
  await t.ch.stop()
})
