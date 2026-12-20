// What the built-ins' folders say has to fit their code, and how the manager goes by it.
import { makeServices, waitFor } from '../threads/testkit'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { effectIn, Manifest } from '@shared/plugin'
import { paths } from '../config'
import { builtin, json, readLinked, ready, writeLinked, writeValues, type ConnectorDef, type NativeTool } from '../connectors/common'
import { createConnectors } from '../connectors/connectors'
import { childEnv } from '../connectors/proc'
import { getDb, kvSet, now } from '../db'
import { BUILTINS, builtinById } from './builtin'

const FOLDERS = path.join(paths.repo, 'plugins')
const FIXTURE = path.resolve(import.meta.dirname, '../connectors/test-fixtures/mcp-fixture.mjs')

for (const def of BUILTINS)
  test(`${def.id}: its tools are the manifest's`, () => {
    const listed = Object.keys(def.manifest!.tools)
    // of an MCP server igor can't know them here, only that nothing is said about others
    if (def.native && !def.mcp)
      assert.deepEqual(
        def.native.tools().map((t) => t.name),
        listed,
      )
    for (const t of def.native?.tools() ?? []) assert.ok(listed.includes(t.name), t.name)
    for (const said of [def.mcp?.descriptions, def.mcp?.describe, def.mcp?.transform]) for (const name of Object.keys(said ?? {})) assert.ok(listed.includes(name), name)
    assert.equal(!!def.events, !!def.manifest!.watch)

    const dir = path.join(FOLDERS, def.id)
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'igor.json'), 'utf8'))
    assert.ok(isDeepStrictEqual(Manifest.parse(written), written), 'nothing in it that igor doesn’t know')
    assert.equal(written.id, def.id)
    assert.ok(fs.existsSync(path.join(dir, 'README.md')))
    assert.ok(def.icon!.length < 10_000)
    assert.doesNotMatch(def.icon!, /<script|<image|<foreignObject|<a[ >]|href=|\son\w+=/i)
    const [, , w, h] = /viewBox="([^"]+)"/.exec(def.icon!)![1].split(' ')
    assert.equal(w, h, 'square')
  })

test('both mail plugins say the same about the mailbox they share', () => {
  const [mail, email] = ['mail', 'email'].map((id) => builtinById.get(id)!.manifest!)
  assert.deepEqual([email.tools, email.watch], [mail.tools, mail.watch])
})

test('what speaks for the owner or is gone for good says so', () => {
  const asks = {
    mail: { send: 'external', reply: 'external', forward: 'external' },
    email: { send: 'external', reply: 'external', forward: 'external' },
    beeper: { send_message: 'external', edit_message: 'external', start_chat: 'external', react: 'external', delete_message: 'destructive' },
    calendar: { delete_event: 'destructive', delete_calendar: 'off' },
    drive: { share: 'external', share_link: 'external' },
  }
  for (const [id, tools] of Object.entries(asks)) {
    const is = builtinById.get(id)!.manifest!
    assert.deepEqual(Object.fromEntries(Object.keys(tools).map((name) => [name, effectIn(is, name)])), tools, id)
  }
})

/** a built-in of the test's own, gone when it ends */
function plugin(t: TestContext, id: string, code: Partial<ConnectorDef>, more: object = {}): ConnectorDef {
  const def = builtin(
    { id, version: '1.0.0', api: 1, name: 'Fixture', about: 'A fixture.', category: 'other', builtin: true, tools: {}, ...more },
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>',
    { health: async () => ready, connect: async () => ({ account: 'sam' }), ...code },
  )
  BUILTINS.push(def)
  builtinById.set(id, def)
  t.after(() => {
    BUILTINS.splice(BUILTINS.indexOf(def), 1)
    builtinById.delete(id)
  })
  return def
}

function manager(t: TestContext) {
  const k = makeServices()
  const connectors = createConnectors(k.s)
  t.after(async () => {
    await connectors.stop()
    await k.dispose()
  })
  return connectors
}

const native = (name: string): NativeTool => ({ name, description: `${name}.`, inputSchema: { type: 'object' }, run: async () => json('here') })

test('tools of a server and of igor stand side by side, as the manifest has them', async (t) => {
  plugin(
    t,
    'fixture',
    {
      native: { tools: () => [native('local'), native('unlisted'), native('wipe')] },
      mcp: { launch: () => ({ transport: 'stdio', command: process.execPath, args: [FIXTURE], env: childEnv() }) },
    },
    {
      noun: 'fixtures',
      tools: {
        local: 'read',
        fail: { effect: 'write', about: 'Fail at it.', line: 'Fail: {what}', said: ['Failing', 'Failed'] },
        ask: 'off',
        wipe: { effect: 'destructive', said: ['Wiping a disk', 'Wiped a disk'] },
      },
    },
  )
  const c = manager(t)
  assert.deepEqual(
    (await c.detail('fixture'))!.tools.map((x) => [x.name, x.effect]),
    [
      ['local', 'read'],
      ['fail', 'write'],
      ['wipe', 'destructive'],
    ],
    'before connecting, what the manifest promises',
  )
  writeLinked('fixture', { account: null })
  const tools = await c.tools(['fixture'])
  const of = (name: string) => tools.find((x) => x.name === `fixture_${name}`)
  assert.deepEqual([of('local')!.effect, of('unlisted')!.effect, of('echo')!.effect, of('crash')!.effect, of('ask')], ['read', 'destructive', 'read', 'destructive', undefined])
  assert.deepEqual([of('fail')!.effect, of('fail')!.description, of('fail')!.describe!({ what: 'now' })], ['write', 'Fail at it.', 'Fail: now'])
  assert.deepEqual(
    ['wipe', 'local'].map((name) => of(name)!.describe!({ name: 'Home' })),
    ['Fixture: wiping a disk (Home)', 'Fixture: local (Home)'],
  )
  const ctx = { agentId: 'a', threadId: 't', mainThreadId: 't', runId: 'r', trigger: 'web' as const, userInitiated: true, signal: new AbortController().signal, markSent() {}, activity() {} }
  assert.deepEqual((await of('local')!.run({}, ctx)).content, [{ type: 'text', text: '"here"' }])
  assert.deepEqual((await of('echo')!.run({ text: 'hi' }, ctx)).content, [{ type: 'text', text: 'echo: hi' }])

  assert.deepEqual(c.words('fixture_fail'), { doing: 'Failing', done: 'Failed', from: 'fixture' })
  assert.deepEqual(of('fail')!.words, c.words('fixture_fail'))
})

test('how a call reads, under both brains’ names', (t) => {
  const c = manager(t)
  assert.deepEqual(c.words('mail_search'), { doing: 'Searching mail', done: 'Searched mail', from: 'mail' })
  assert.deepEqual(c.words('mcp__igor__mail_send'), { doing: 'Sending an email', done: 'Sent an email', from: 'mail' })
  assert.deepEqual(c.words('calendar_create_event'), { doing: 'Adding an event', done: 'Added an event', from: 'calendar' })
  assert.equal(c.words('findhub_list_devices')!.done, 'Checked Find Hub')
  for (const name of ['send_to_user', 'web_search', 'computer_request_human', 'remember', 'mail', 'nothere_search']) assert.equal(c.words(name), null, name)

  getDb().prepare('INSERT INTO custom_connector (id, name, created_at) VALUES (?, ?, ?)').run('mynotes', 'My Notes', now())
  kvSet('connector.tools.mynotes', [{ name: 'searchPages', description: '', inputSchema: { type: 'object' } }])
  assert.deepEqual(c.words('mynotes_searchpages'), { doing: 'Searching My Notes', done: 'Searched My Notes', from: 'mynotes' })
  assert.equal(c.words('mynotes_ping')!.done, 'Used My Notes: ping')
})

test('what can be watched for, of what is connected', (t) => {
  const c = manager(t)
  assert.deepEqual(c.watchable(['mail', 'drive', 'nope']), [])
  writeLinked('mail', { account: null })
  writeLinked('drive', { account: null })
  assert.deepEqual(c.watchable(['mail', 'drive', 'nope']), [{ id: 'mail', watch: builtinById.get('mail')!.manifest!.watch }])
  writeLinked('mail', null)
  writeLinked('drive', null)
})

test('looking for news starts with connecting and ends with disconnecting', async (t) => {
  const real = setTimeout
  t.mock.method(globalThis, 'setTimeout', ((fn: () => void, ms?: number) => real(fn, Math.min(ms ?? 0, 10))) as typeof setTimeout)
  let looks = 0
  let going = 0
  plugin(
    t,
    'fixture',
    {
      events: {
        intervalMs: 60_000,
        async poll() {
          looks++
          assert.equal(++going, 1, 'one look at a time')
          await new Promise((r) => real(r, 5))
          going--
        },
      },
    },
    { watch: { what: 'news', match: { text: { in: ['text'], help: 'words' } }, example: { text: 'hi' } } },
  )
  const c = manager(t)
  const connect = async () => {
    await c.connect('fixture', 'http://localhost')
    await waitFor(() => !!readLinked('fixture'), 3_000, 'connected')
  }
  const quiet = async () => {
    await new Promise((r) => real(r, 40))
    const before = looks
    await new Promise((r) => real(r, 60))
    return looks === before
  }
  await connect()
  assert.ok(await quiet(), 'not before igor has started')
  await c.start()
  await waitFor(() => looks > 2, 3_000, 'looks of what was connected before')
  await c.disconnect('fixture')
  assert.ok(await quiet(), 'nobody looks any more')
  const before = looks
  await connect()
  await waitFor(() => looks > before + 2, 3_000, 'looks again')
  await c.stop()
  assert.ok(await quiet())
  writeLinked('fixture', null)
})

test('the owner’s own connector keeps its id when a built-in comes with the same one', async (t) => {
  const c = manager(t)
  getDb().prepare('INSERT INTO custom_connector (id, name, created_at) VALUES (?, ?, ?)').run('drive', 'My Drive', now())
  const all = [...(await c.list()), ...(await c.plugins())].filter((x) => x.id === 'drive')
  assert.deepEqual(
    all.map((x) => [x.name, 'custom' in x]),
    [['My Drive', true]],
  )
  assert.equal(c.icon('drive'), null)
  await c.remove('drive')
  assert.ok((await c.plugins()).some((p) => p.id === 'drive'))
})

test('who is connected stays private where the API has no word for it', async (t) => {
  const c = manager(t)
  writeValues('beeper', { token: 'secret-token' })
  writeLinked('beeper', { account: 'sam@example.com', matrixId: '@sam:example.org' })
  const said = JSON.stringify(await c.detail('beeper'))
  assert.match(said, /sam@example\.com/)
  assert.doesNotMatch(said, /secret-token|@sam:example\.org/)
  writeLinked('beeper', null)
})
