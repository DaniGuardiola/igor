// An OK for a background task, from its card in the chat to the tool it lets through, also for good: real
// conversations, approvals, tools and connectors, a fake brain and the MCP fixture.
import { makeServices, newAgent, waitFor } from '../threads/testkit'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import type { Approval, ConnectorDetail, Message, SearchResult, TaskOrigin } from '@shared/types'
import type { MessagesPage } from '@shared/api'
import { createConnectors } from '../connectors/connectors'
import { createApprovals } from '../tools/approvals'
import { createTools } from '../tools/registry'
import { startHttp } from './server'
import { localKey } from './auth'

const FIXTURE = path.resolve(import.meta.dirname, '../connectors/test-fixtures/mcp-fixture.mjs')
let k: ReturnType<typeof makeServices>
let server: Server
let agentId = ''
let main = ''

before(async () => {
  k = makeServices({
    brain: {
      // "task <tool> <args>"
      script: (t) => {
        const [, tool, args] = /^(\S+) (.*)$/.exec(t.input.text.split('\n').at(-1)!) ?? []
        return tool ? [{ tool, args: JSON.parse(args) }] : []
      },
      execute: (tool, args, ctx) => k.s.tools.execute(tool, args, ctx),
    },
  })
  k.s.connectors = createConnectors(k.s)
  k.s.approvals = createApprovals(k.s)
  k.s.tools = createTools(k.s)
  k.s.tools.addProvider('connectors', (agent) => k.s.connectors.tools(agent.connectors))
  server = await startHttp(k.s, 0)
  const { id } = await k.s.connectors.create({ name: 'Post', description: '', transport: { kind: 'command', command: process.execPath, args: [FIXTURE], env: {} } })
  assert.equal(id, 'post')
  const agent = await newAgent(k.s, 'Juniper')
  await k.s.agents.update(agent.id, { connectors: ['post'] })
  agentId = agent.id
  main = agent.mainThreadId
  await waitFor(() => k.s.connectors.words('post_slow') !== null)
})
after(async () => {
  await k.dispose()
  await k.s.connectors.stop()
  server.closeAllConnections()
  server.close()
})

async function api<T = any>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${p}`, {
    method,
    headers: { 'x-igor-key': localKey(), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as T }
}

const start = (task: string, kind: TaskOrigin = 'schedule') => k.s.conversation.startTask(agentId, { title: 'Morning', task, from: { kind, id: 's' } })
const asked = async (threadId: string) => {
  await waitFor(() => k.s.approvals.pending(agentId).some((a) => a.threadId === threadId), 10_000, 'the question')
  return (await api<Approval[]>('GET', `/approvals?agentId=${agentId}`)).json.find((a) => a.threadId === threadId)!
}
const result = async (threadId: string) => {
  await waitFor(() => !k.s.conversation.isRunning(threadId), 10_000)
  const [tool] = k.s.threads.messages(threadId).messages.flatMap((m) => m.parts.filter((p) => p.type === 'tool'))
  return [tool?.status, tool?.result]
}
/** the states of an approval as the chat saw them */
const inChat = (id: string) =>
  k.s.threads
    .eventsAfter(main, 0)
    .map((e) => e.data as { name?: string; value?: Approval })
    .filter((d) => d.name === 'igor.approval' && d.value?.id === id)
    .map((d) => d.value!.status)

test('“always” lets the tool through now, in what still runs, and the next time', async () => {
  const t = await start('post_slow {"ms":1}')
  const a = await asked(t)
  assert.deepEqual([a.toolName, a.effect, a.canAlways, a.words?.from], ['post_slow', 'external', true, 'post'])
  assert.equal((await api('POST', `/approvals/${a.id}`, { approved: false, always: true })).status, 400)
  assert.deepEqual(inChat(a.id), ['pending'])

  const yes = await api<Approval>('POST', `/approvals/${a.id}`, { approved: true, always: true })
  assert.deepEqual([yes.status, yes.json.status, yes.json.resolvedVia], [200, 'approved', 'web'])
  assert.deepEqual(await result(t), ['done', 'slow done'])
  assert.deepEqual(inChat(a.id), ['pending', 'approved'])
  const { tools } = (await api<ConnectorDetail>('GET', '/connectors/post')).json
  assert.equal(tools.find((x) => x.name === 'slow')!.policy, 'allow')

  assert.deepEqual(await result(await start('post_slow {"ms":2}')), ['done', 'slow done'])
  assert.deepEqual(k.s.approvals.pending(), [])
  // others still ask, and the owner can take it back
  const other = await start('post_fail {}')
  await api('POST', `/approvals/${(await asked(other)).id}`, { approved: false })
  assert.equal((await result(other))[0], 'denied')
  await api('PUT', '/connectors/post/tools', { tools: ['slow'], policy: 'default' })
  const again = await start('post_slow {"ms":3}')
  await api('POST', `/approvals/${(await asked(again)).id}`, { approved: false })
  assert.equal((await result(again))[0], 'denied')
})

test('not for what can’t be undone, and not once it’s answered', async () => {
  const t = await start('post_ask {}')
  const a = await asked(t)
  assert.deepEqual([a.effect, a.canAlways], ['destructive', false])
  assert.equal((await api('POST', `/approvals/${a.id}`, { approved: true, always: true })).status, 400)
  assert.equal((await api('POST', `/approvals/${a.id}`, { approved: false })).json.status, 'denied')

  const u = await start('post_fail {}')
  const b = await asked(u)
  await api('POST', `/approvals/${b.id}`, { approved: false })
  const late = await api<Approval>('POST', `/approvals/${b.id}`, { approved: true, always: true })
  assert.deepEqual([late.status, late.json.status], [200, 'denied'], 'the first answer counts')
  const { tools } = (await api<ConnectorDetail>('GET', '/connectors/post')).json
  assert.deepEqual([tools.find((x) => x.name === 'fail')!.policy, tools.find((x) => x.name === 'ask')!.policy], ['default', 'default'])
  assert.equal((await api('POST', '/approvals/nope', { approved: true, always: true })).status, 404)
})

test('what was answered, and which turns were stopped, comes with the messages of that time', async () => {
  const page = async (threadId: string, query = '') => (await api<MessagesPage>('GET', `/threads/${threadId}/messages${query}`)).json
  const t = await start('post_fail {}')
  const a = await asked(t)
  assert.deepEqual((await page(t)).approvals, [], 'it still waits')
  assert.equal((await api('POST', `/threads/${t}/interrupt`)).status, 200)
  await waitFor(() => !k.s.conversation.isRunning(t))

  const task = await page(t)
  assert.deepEqual(
    task.approvals.map((x) => [x.id, x.status, x.always]),
    [[a.id, 'expired', false]],
  )
  assert.partialDeepStrictEqual(task.outcomes, { [a.runId!]: { status: 'interrupted', error: null } })

  // the main chat has those of its background tasks, the good ones too, but not their turns
  const { approvals, outcomes, messages } = await page(main)
  assert.equal(approvals.at(-1)!.id, a.id)
  assert.deepEqual(
    approvals.filter((x) => x.always).map((x) => [x.toolName, x.status]),
    [['post_slow', 'approved']],
  )
  assert.deepEqual([outcomes, messages], [{}, []])
  // each is on one page
  const mark = k.s.threads.addMessage({ threadId: main, role: 'user', parts: [{ type: 'text', text: 'ok' }], source: 'web', runId: null })
  assert.equal((await page(main, `?before=${mark.createdAt}`)).approvals.length, approvals.length)
  assert.deepEqual((await page(main, `?after=${mark.createdAt}`)).approvals, [])
})

test('search, the page around a hit, what was read, and the last runs of one schedule', async () => {
  const said = Array.from({ length: 40 }, (_, i) => k.s.threads.addMessage({ threadId: main, role: 'assistant', parts: [{ type: 'text', text: `walnut ${i}` }], source: 'schedule', runId: null }))
  assert.deepEqual((await api('GET', '/search?q=w')).json, { things: [], messages: [] })
  assert.deepEqual((await api('GET', '/search')).json, { things: [], messages: [] })
  const [hit, ...more] = (await api<SearchResult>('GET', `/search?q=${encodeURIComponent('walnut 4')}`)).json.messages
  assert.deepEqual([hit.messageId, hit.agentId, more.length], [said[4].id, agentId, 0])
  const page = (await api<MessagesPage>('GET', `/threads/${main}/messages?around=${hit.messageId}`)).json
  assert.ok(page.messages.some((m) => m.id === hit.messageId) && page.hasNewer)
  const next = (await api<MessagesPage>('GET', `/threads/${main}/messages?after=${page.messages.at(-1)!.createdAt}`)).json
  assert.equal(next.messages.at(-1)!.id, said[39].id)
  assert.equal(next.hasNewer, false)
  assert.equal((await api('GET', `/threads/${main}/messages?around=nope`)).status, 404)
  const task = (await api<{ id: string }[]>('GET', `/agents/${agentId}/tasks`)).json
  assert.equal(task.length, 1)
  assert.equal((await api('GET', `/threads/${task[0].id}/messages?around=${hit.messageId}`)).status, 404)
  assert.ok((await api<unknown[]>('GET', `/agents/${agentId}/tasks?of=s`)).json.length > 3)

  assert.equal((await api('GET', `/threads/${main}`)).json.unread, 40)
  assert.equal((await api('POST', `/threads/${main}/read`, { at: said[9].createdAt })).status, 200)
  assert.equal((await api('GET', `/threads/${main}`)).json.unread, 30)
  // writing here is reading
  const m = (await api<Message>('POST', `/threads/${main}/messages`, { text: 'thanks' })).json
  assert.equal((await api('GET', `/threads/${main}`)).json.unread, 0)
  assert.deepEqual([m.taskId, m.context], [null, null])
})
