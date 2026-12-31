import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { RESERVED_IDS } from '@shared/plugin'
import type { Agent } from '@shared/types'
import { makeCtx, prepareHome, stubServices, testAgent } from '../brains/smoke-harness'
import type { AguiEvent } from '../brains/types'
import type { ToolResult } from './types'

const { home } = await prepareHome()
const { openDb, getDb } = await import('../db')
const { igorTools, memoryPathFor, askBudget } = await import('./igor-tools')
const { readMemory, writeMemory } = await import('../memory')
const { createThreads } = await import('../threads/threads')
openDb()

const agent = testAgent()
const other: Agent = { ...agent, id: 'agent-otto', slug: 'otto', name: 'Otto', mainThreadId: 'thread-otto' }
const events: { threadId: string; ev: AguiEvent }[] = []
const s = stubServices(agent, home, events)
s.agents.list = () => [agent, other]
const { findByRef, latestOfOwner, react } = createThreads(s)
Object.assign(s.threads, { findByRef, latestOfOwner, react })
const delivered: { threadId: string; m: any }[] = []
const posted: { threadId: string; msg: any }[] = []
const tasks: any[] = []
let isOnThePhone = true
const said: [string, string][] = []
s.conversation = {
  deliver: (threadId: string, m: any) => (delivered.push({ threadId, m }), { id: `msg-${delivered.length}`, threadId, ...m }),
  post: async (threadId: string, msg: any) => (posted.push({ threadId, msg }), { id: 'p1' }),
  sayInCall: (threadId: string, words: string) => isOnThePhone && !!said.push([threadId, words]),
  startTask: async (agentId: string, opts: any) => (tasks.push({ agentId, ...opts }), 'task-thread-1'),
} as any
s.threads.recall = ((agentId: string, q: string) => (q.includes('sushi') ? [{ threadId: 't', messageId: 'm', snippet: 'we talked about sushi', createdAt: '2026-12-01T10:00:00Z' }] : [])) as any

const tools = igorTools(s, agent)
const byName = (n: string) => tools.find((t) => t.name === n)!
let sent = 0
const ctx = () => ({ ...makeCtx(agent, 'run-1', new AbortController().signal), threadId: 'task-thread-x', trigger: 'schedule' as const, markSent: () => void sent++ })
const call = (n: string, args: any) => byName(n).run(args, ctx())
const txt = (r: ToolResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('')

test('tool names, effects and schemas are well-formed', () => {
  assert.deepEqual(
    tools.map((t) => t.name),
    ['send_to_user', 'say_in_call', 'react', 'remember', 'forget', 'recall', 'delegate', 'hand_over', 'hang_up', 'ask_agent', 'update_profile', 'set_owner_profile', 'show_action'],
  )
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object')
    assert.ok(RESERVED_IDS.has(t.name.split('_')[0]), `no plugin can have a tool by the name ${t.name}`)
    assert.ok(t.description.length < 600, `${t.name} description is short`)
  }
  assert.equal(byName('recall').effect, 'read')
  assert.equal(byName('send_to_user').effect, 'external')
  assert.equal(byName('say_in_call').effect, 'external')
})

test('send_to_user delivers into the main thread with push and marks the run as sent', async () => {
  const r = await call('send_to_user', { text: 'Your parcel arrived.' })
  assert.equal(r.isError, undefined)
  const d = delivered.at(-1)!
  assert.equal(d.threadId, agent.mainThreadId)
  assert.equal(d.m.push, true)
  assert.equal(d.m.source, 'schedule')
  assert.deepEqual(d.m.parts, [{ type: 'text', text: 'Your parcel arrived.' }])
  assert.equal(sent, 1)
  assert.equal((await call('send_to_user', { text: 'x', files: ['missing'] })).isError, true)
  assert.equal((await call('send_to_user', { text: '  ' })).isError, true)
})

test('say_in_call is heard in the call, or is in the chat when they hung up', async () => {
  const say = (words: string, threadId = agent.mainThreadId) => byName('say_in_call').run({ text: words }, { ...ctx(), threadId, trigger: 'call' })
  const before = { sent, delivered: delivered.length }
  assert.match(txt(await say(' There is one at ten. ')), /^They hear it in the call/)
  assert.deepEqual(said, [[agent.mainThreadId, 'There is one at ten.']])
  assert.deepEqual([sent, delivered.length], [before.sent + 1, before.delivered])
  assert.equal((await say('  ')).isError, true)
  assert.equal((await say('From a helper.', 'task-thread-x')).isError, true)
  assert.deepEqual([sent, said.length, delivered.length], [before.sent + 1, 1, before.delivered])

  isOnThePhone = false
  assert.match(txt(await say('It is booked.')), /hung up, so it's in the chat/)
  assert.equal(said.length, 1)
  assert.deepEqual([sent, delivered.length], [before.sent + 2, before.delivered + 1])
  assert.partialDeepStrictEqual(delivered.at(-1), { threadId: agent.mainThreadId, m: { push: true, parts: [{ type: 'text', text: 'It is booked.' }] } })
})

test('what a call would say in another language goes back once in a turn, and then through', async () => {
  isOnThePhone = true
  const voice = s.voice
  s.voice = { ...voice, spokenIn: () => 'Spanish', isForeign: () => true } as typeof s.voice
  try {
    const run = (tool: string, runId: string) => byName(tool).run({ text: 'It is booked.' }, { ...ctx(), runId, threadId: agent.mainThreadId, trigger: 'schedule' })
    const before = { sent, said: said.length, delivered: delivered.length }
    for (const tool of ['say_in_call', 'send_to_user']) {
      const r = await run(tool, `run-${tool}`)
      assert.equal(r.isError, true)
      assert.match(txt(r), /in Spanish/)
    }
    assert.deepEqual({ sent, said: said.length, delivered: delivered.length }, before)
    for (const tool of ['say_in_call', 'send_to_user']) assert.equal((await run(tool, `run-${tool}`)).isError, undefined)
    assert.deepEqual([said.length, delivered.length], [before.said + 1, before.delivered + 1])
  } finally {
    s.voice = voice
  }
})

const db = getDb()
const day = '2026-12-06T10:00:0'
db.prepare("INSERT OR IGNORE INTO agent (id, slug, name, model, created_at) VALUES ('ag-react', 'ag-react', 'R', 'm', ?)").run(day + '0Z')
const addThread = (id: string) => db.prepare("INSERT INTO thread (id, agent_id, kind, created_at, updated_at) VALUES (?, 'ag-react', 'main', ?, ?)").run(id, day + '0Z', day + '0Z')
const add = (threadId: string, id: string, role: string, source: string, at: string) =>
  db
    .prepare('INSERT INTO message (id, thread_id, role, parts, source, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, threadId, role, JSON.stringify([{ type: 'text', text: `this is ${id}` }]), source, day + at + 'Z')
const partsOf = (id: string) => JSON.parse((db.prepare('SELECT parts FROM message WHERE id = ?').get(id) as { parts: string }).parts)

test("react stores the reaction on the message of Sam's that's named, and says which it has now", async () => {
  addThread('task-thread-x')
  add('task-thread-x', 'user-one', 'user', 'web', '1')
  add('task-thread-x', 'user-two', 'user', 'matrix', '2')
  add('task-thread-x', 'assistant-one', 'assistant', 'matrix', '3')
  add('task-thread-x', 'schedule-one', 'user', 'schedule', '4') // not Sam
  const before = events.length
  const react = (emoji: string, message = '#user-t') => call('react', { emoji, message })
  assert.equal((await react('👍')).isError, undefined)
  assert.equal(events.length, before + 1)
  assert.equal(events.at(-1)!.threadId, 'task-thread-x')
  assert.deepEqual([events.at(-1)!.ev.name, events.at(-1)!.ev.value], ['igor.reaction', { messageId: 'user-two', reactions: [{ type: 'reaction', emoji: '👍' }] }])
  await react('👍') // same emoji again: stored and said once
  assert.equal(events.length, before + 1)
  await react('❤')
  assert.deepEqual(partsOf('user-two'), [
    { type: 'text', text: 'this is user-two' },
    { type: 'reaction', emoji: '👍' },
    { type: 'reaction', emoji: '❤️' },
  ])
  for (const emoji of ['thumbs up please', 'a', '👍👍', '']) assert.equal((await react(emoji)).isError, true, emoji)

  await react('😂', '#user-o')
  assert.deepEqual(partsOf('user-one').at(-1), { type: 'reaction', emoji: '😂' })
  for (const message of ['#nobody', '#assist', '#schedu', '#user', '']) assert.equal((await react('😂', message)).isError, true, message)
  assert.equal((await call('react', { emoji: '😂' })).isError, true, 'it has to say which')
})

test('send_to_user answers a message of the main chat, and sends nothing when there is no such message', async () => {
  addThread(agent.mainThreadId)
  add(agent.mainThreadId, 'k3J9xa-_77', 'user', 'web', '5')
  add(agent.mainThreadId, 'Qm2v8cxxxx', 'assistant', 'web', '6')
  add(agent.mainThreadId, 'Zz1y2xwwww', 'user', 'web', '7')
  await call('send_to_user', { text: 'Yes.', reply_to: '#k3J9xa' })
  assert.deepEqual(delivered.at(-1)!.m.parts, [
    { type: 'reply', messageId: 'k3J9xa-_77', mine: true, text: 'this is k3J9xa-_77' },
    { type: 'text', text: 'Yes.' },
  ])
  await call('send_to_user', { text: 'About this:', reply_to: 'Qm2v8c' })
  assert.deepEqual(delivered.at(-1)!.m.parts[0], { type: 'reply', messageId: 'Qm2v8cxxxx', mine: false, text: 'this is Qm2v8cxxxx' })
  await call('send_to_user', { text: 'Sure.', reply_to: '#Zz1y2x' })
  assert.deepEqual(delivered.at(-1)!.m.parts, [{ type: 'text', text: 'Sure.' }], 'to what they wrote last, it’s plain')
  const before = delivered.length
  const r = await call('send_to_user', { text: 'Hm', reply_to: '#user-o' })
  assert.match(txt(r), /no message #user-o .*Nothing was sent/)
  assert.equal(r.isError, true)
  assert.equal(delivered.length, before)
})

test('memory paths: own memory, shared memory, never another agent', () => {
  assert.equal(memoryPathFor(agent, 'travel'), 'agents/smoke/memory/travel.md')
  assert.equal(memoryPathFor(agent, 'people/ana.md'), 'agents/smoke/memory/people/ana.md')
  assert.equal(memoryPathFor(agent, 'key-facts', 'shared'), 'shared/memory/key-facts.md')
  assert.equal(memoryPathFor(agent, 'USER.md'), 'shared/USER.md')
  assert.throws(() => memoryPathFor(agent, 'agents/otto/memory/x.md'))
})

test('remember: append, replace_section, rewrite', async () => {
  await call('remember', { file: 'travel', content: '# Travel' })
  await call('remember', { file: 'travel', content: '- window seat (Sam said, 6 Dec)' })
  assert.equal(readMemory('agents/smoke/memory/travel.md'), '# Travel\n- window seat (Sam said, 6 Dec)\n')
  await call('remember', { file: 'travel', mode: 'replace_section', section: 'Flights', content: 'Vueling preferred' })
  assert.match(readMemory('agents/smoke/memory/travel.md'), /## Flights\n\nVueling preferred\n$/)
  await call('remember', { file: 'travel', mode: 'rewrite', content: 'fresh' })
  assert.equal(readMemory('agents/smoke/memory/travel.md'), 'fresh\n')
  assert.equal((await call('remember', { file: 'travel', mode: 'replace_section', content: 'x' })).isError, true)
  // thrown errors become isError results in the registry
  await assert.rejects(call('remember', { file: '../../secrets/x', content: 'x' }), /may not contain/)
})

test('forget: lines or the whole file; USER.md is never deleted', async () => {
  writeMemory('agents/smoke/memory/people.md', 'Ana: +1 555 0100\nLuis: +1 555 0101\n')
  const r = await call('forget', { file: 'people', text: 'ana' })
  assert.match(txt(r), /Removed 1 line/)
  assert.equal(readMemory('agents/smoke/memory/people.md'), 'Luis: +1 555 0101\n')
  await call('forget', { file: 'people' })
  assert.equal(fs.existsSync(path.join(home, 'agents/smoke/memory/people.md')), false)
  writeMemory('shared/USER.md', 'Sam\n')
  assert.equal((await call('forget', { file: 'USER.md' })).isError, true)
})

test('recall searches memory notes and past messages', async () => {
  writeMemory('agents/smoke/memory/food.md', '# Food\nLoves sushi from Kiku\n')
  const { updateSettings } = await import('../config')
  updateSettings({ owner: { timezone: 'Europe/Madrid' } })
  const r = txt(await call('recall', { query: 'sushi' }))
  assert.match(r, /agents\/smoke\/memory\/food\.md: Loves sushi/)
  assert.match(r, / 11:00: we talked about sushi/, "in the owner's time")
  assert.match(txt(await call('recall', { query: 'zebra' })), /Nothing found/)
})

test('delegate starts a task thread with the brief and returns at once', async () => {
  const r = await call('delegate', { title: 'Find flights', brief: 'Find MAD→LHR flights on 12 Dec' })
  assert.match(txt(r), /Helper started \(task-thread-1\)/)
  assert.deepEqual(tasks.at(-1), { agentId: agent.id, title: 'Find flights', task: 'Find MAD→LHR flights on 12 Dec', from: { kind: 'helper', id: null }, parentThreadId: 'task-thread-x' })
})

test('delegate with a helper id adds to one of its own helpers, as the assistant that started it, and refuses any other thread', async () => {
  const threads: Record<string, any> = {
    'helper-1': { id: 'helper-1', kind: 'task', agentId: agent.id, from: { kind: 'helper', id: null } },
    'helper-otto': { id: 'helper-otto', kind: 'task', agentId: other.id, from: { kind: 'helper', id: null } },
    'sched-1': { id: 'sched-1', kind: 'task', agentId: agent.id, from: { kind: 'schedule', id: 's' } },
    [agent.mainThreadId]: { id: agent.mainThreadId, kind: 'main', agentId: agent.id, from: null },
  }
  s.threads.get = ((id: string) => threads[id] ?? null) as any
  try {
    const r = await call('delegate', { helper: 'helper-1', brief: 'Also say which are refundable' })
    assert.match(txt(r), /Sent to the helper/)
    assert.deepEqual(posted.at(-1), {
      threadId: 'helper-1',
      msg: { text: 'Also say which are refundable', context: '[from the assistant that started you: more for your brief]', source: 'agent' },
    })
    const count = posted.length
    for (const id of ['helper-otto', 'sched-1', agent.mainThreadId, 'nope']) {
      const bad = await call('delegate', { helper: id, brief: 'x' })
      assert.equal(bad.isError, true)
      assert.match(txt(bad), /not one of your helpers/)
    }
    assert.equal((await call('delegate', { helper: 'helper-1', brief: ' ' })).isError, true)
    assert.equal(posted.length, count)

    const stopped: string[] = []
    s.conversation.interrupt = async (id: string) => void stopped.push(id)
    assert.match(txt(await call('delegate', { helper: 'helper-1', stop: true })), /Helper stopped/)
    assert.equal((await call('delegate', { helper: 'sched-1', stop: true })).isError, true)
    assert.deepEqual(stopped, ['helper-1'])
  } finally {
    s.threads.get = (() => null) as any
  }
})

test("ask_agent posts into the other agent's main thread as its own words, and says who it is beside them", async () => {
  const r = await call('ask_agent', { agent: 'otto', message: 'Any mail from the clinic?' })
  assert.match(txt(r), /Delivered to Otto/)
  assert.equal(posted.at(-1)!.threadId, 'thread-otto')
  assert.deepEqual(posted.at(-1)!.msg, { text: 'Any mail from the clinic?', context: "[message from Smoke, another of the user's agents]", fromAgent: agent.id, source: 'agent' })
  const bad = await call('ask_agent', { agent: 'smoke', message: 'me?' })
  assert.equal(bad.isError, true)
  assert.match(txt(bad), /Otto \(otto\)/)
})

test('send_to_user sends igor files (by path inside files/ or by id), text optional, refuses other paths', async () => {
  const dir = path.join(home, 'files', 'thread-smoke')
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, 'ticket.pdf')
  fs.writeFileSync(f, '%PDF-1.4 test')
  const r = await call('send_to_user', { text: 'Your ticket', files: [f] })
  assert.equal(r.isError, undefined, txt(r))
  const parts = delivered.at(-1)!.m.parts
  assert.equal(parts[0].text, 'Your ticket')
  assert.equal(parts[1].type, 'file')
  assert.equal(parts[1].mime, 'application/pdf')
  const row = getDb().prepare('SELECT id FROM file WHERE id = ?').get(parts[1].fileId)
  assert.ok(row, 'file row registered')
  const count = delivered.length
  const again = await call('send_to_user', { files: [parts[1].fileId] })
  assert.equal(again.isError, undefined)
  assert.deepEqual(delivered.at(-1)!.m.parts, [parts[1]])
  assert.equal((await call('send_to_user', { files: [f, '/etc/hosts'] })).isError, true)
  assert.equal((await call('send_to_user', { files: [path.join(home, 'settings.json')] })).isError, true)
  assert.equal(delivered.length, count + 1, 'nothing sent when a file is refused')
})

test('delegate refuses inside a helper; ask_agent is capped per direction', async () => {
  s.threads.get = ((id: string) => (id === 'task-thread-x' ? { id, kind: 'task' } : null)) as any
  const helperCtx = { ...ctx(), trigger: 'agent' as const }
  const r = await byName('delegate').run({ title: 't', brief: 'b' }, helperCtx)
  assert.equal(r.isError, true)
  s.threads.get = (() => null) as any
  const t0 = 1_000_000
  for (let i = 0; i < 5; i++) assert.equal(askBudget('a>b', t0 + i), true)
  assert.equal(askBudget('a>b', t0 + 10), false)
  assert.equal(askBudget('b>a', t0 + 10), true)
  assert.equal(askBudget('a>b', t0 + 11 * 60_000), true)
})
