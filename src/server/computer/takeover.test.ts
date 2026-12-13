import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'
import { getDb, openDb } from '../db'
import { createTakeovers, finishText, openTakeover, TAKEOVER_FLAG, TAKEOVER_TTL_MS, takeoverFlagArgv } from './takeover'

const events: any[] = []
const posted: any[] = []
const s: any = {
  threads: { appendEvent: (threadId: string, _run: any, ev: any) => events.push({ threadId, ev }) },
  conversation: { post: async (threadId: string, msg: any) => posted.push({ threadId, msg }) },
  agents: { get: (id: string) => ({ id, mainThreadId: ({ a1: 'main-1', a2: 'm', a3: 'main-3' } as any)[id] ?? '' }) },
}

before(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-takeover-'))
  openDb(path.join(dir, 'test.db'))
})

test('request → open → done, with events and the follow-up message', async () => {
  const t = createTakeovers(s)
  const { takeover, created } = t.request({ agentId: 'a1', threadId: 'task-1', mainThreadId: 'main-1', reason: 'Solve the captcha' })
  assert.ok(created)
  assert.equal(takeover.status, 'requested')
  assert.match(takeover.url, /^\/takeover\/[A-Za-z0-9_-]{32}$/)
  // shows in the task thread and the main thread
  assert.deepEqual(
    events.map((e) => e.threadId),
    ['task-1', 'main-1'],
  )
  assert.equal(events[0].ev.name, 'igor.takeover')
  assert.equal(openTakeover()?.id, takeover.id)

  // asking again re-uses the open one
  const again = t.request({ agentId: 'a1', threadId: 'task-1', mainThreadId: 'main-1', reason: 'other' })
  assert.equal(again.created, false)
  assert.equal(again.takeover.id, takeover.id)

  const token = takeover.url.split('/').pop()!
  events.length = 0
  assert.equal(t.open(token)?.status, 'active')
  assert.equal(t.open(token)?.status, 'active')
  // the main thread's card sees the takeover go active, then end
  assert.deepEqual(
    events.map((e) => [e.threadId, e.ev.value.threadId, e.ev.value.status]),
    [
      ['task-1', 'task-1', 'active'],
      ['main-1', 'main-1', 'active'],
    ],
  )
  events.length = 0
  const done = await t.finish(token, 'done', 'all good')
  assert.equal(done?.status, 'done')
  assert.deepEqual(
    events.map((e) => [e.threadId, e.ev.value.status]),
    [
      ['task-1', 'done'],
      ['main-1', 'done'],
    ],
  )
  assert.equal(posted.length, 1)
  assert.equal(posted[0].threadId, 'task-1')
  assert.equal(posted[0].msg.source, 'takeover')
  assert.match(posted[0].msg.context, /^The user finished on the computer: done/)
  assert.match(posted[0].msg.context, /all good/)
  // idempotent
  await t.finish(token, 'cant')
  assert.equal(posted.length, 1)
  assert.equal(openTakeover(), null)
})

test("can't → cancelled", async () => {
  const t = createTakeovers(s)
  const { takeover } = t.request({ agentId: 'a2', threadId: 'm', mainThreadId: 'm', reason: 'Log in' })
  events.length = 0
  const r = await t.finish(takeover.url.split('/').pop()!, 'cant')
  assert.equal(r?.status, 'cancelled')
  // a takeover in the main thread itself is posted there once
  assert.deepEqual(
    events.map((e) => e.threadId),
    ['m'],
  )
  assert.match(posted.at(-1).msg.context, /couldn't do it/)
})

test('unknown or malformed tokens', async () => {
  const t = createTakeovers(s)
  assert.equal(t.open('nope'), null)
  assert.equal(t.open("x' OR 1=1 --"), null)
  assert.equal(await t.finish('A'.repeat(32), 'done'), null)
})

test('old open takeovers expire with a note to the agent', async () => {
  const t = createTakeovers(s)
  const { takeover } = t.request({ agentId: 'a3', threadId: 'task-3', mainThreadId: 'main-3', reason: 'Pay' })
  const old = new Date(Date.now() - TAKEOVER_TTL_MS - 1000).toISOString()
  getDb().prepare('UPDATE takeover SET created_at = ? WHERE id = ?').run(old, takeover.id)
  events.length = 0
  await t.expireOld()
  // the main thread's "needs your hands" card is told it's over too
  assert.deepEqual(
    events.map((e) => [e.threadId, e.ev.value.status]),
    [
      ['task-3', 'cancelled'],
      ['main-3', 'cancelled'],
    ],
  )
  assert.equal(openTakeover(), null)
  assert.match(posted.at(-1).msg.context, /expired/)
})

test('finishText variants', () => {
  assert.match(finishText('done', 'x'), /done/)
  assert.match(finishText('cant', 'x', ' '), /couldn't/)
  assert.doesNotMatch(finishText('cant', 'x', ' '), /note/)
})

test('the computer flag follows takeovers: onChange on request and finish; argv writes or removes it', async () => {
  let changes = 0
  const t = createTakeovers(s, { onChange: () => changes++ })
  const { takeover } = t.request({ agentId: 'a3', threadId: 'main-3', mainThreadId: 'main-3', reason: "Log in; it's 2FA" })
  assert.equal(changes, 1)
  assert.deepEqual(takeoverFlagArgv(openTakeover()), ['sh', '-c', 'printf "%s\\n" "$1" > "$2.tmp" && mv -f "$2.tmp" "$2"', 'takeover-flag', "Log in; it's 2FA", TAKEOVER_FLAG])
  await t.finish(takeover.url.split('/').pop()!, 'done')
  assert.equal(changes, 2)
  assert.equal(openTakeover(), null)
  assert.deepEqual(takeoverFlagArgv(null), ['rm', '-f', '/run/igor/takeover'])
})
