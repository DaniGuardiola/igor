import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Services } from '../services'
import { createTools, pausableDeadline, pauseDeadline } from './registry'
import type { ToolContext, ToolDef } from './types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const s = { agents: { get: () => undefined } } as unknown as Services
const tools = createTools(s)
const ctx = (): ToolContext => ({
  agentId: 'a',
  threadId: 't',
  mainThreadId: 't',
  runId: 'r',
  trigger: 'web',
  userInitiated: true,
  signal: new AbortController().signal,
  markSent() {},
  activity() {},
})
const tool = (run: ToolDef['run'], timeoutMs: number): ToolDef => ({ name: 'slow', origin: 'pass', effect: 'read', description: 'd', inputSchema: { type: 'object' }, run, timeoutMs })
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('')

test('the registry deadline pauses while the tool waits on an approval', async () => {
  const r = await tools.execute(
    tool(async (_a, cx) => {
      const resume = pauseDeadline(cx)
      await sleep(200) // the owner taking their time: longer than the tool's limit
      resume()
      await sleep(20)
      return { content: [{ type: 'text', text: 'deleted' }] }
    }, 100),
    {},
    ctx(),
  )
  assert.equal(textOf(r), 'deleted')
  assert.equal(r.isError, undefined)
})

test('without a pause the registry deadline still stops the tool, and honours timeoutMs', async () => {
  let aborted = false
  const r = await tools.execute(
    tool(async (_a, cx) => {
      cx.signal.addEventListener('abort', () => (aborted = true))
      await sleep(300)
      return { content: [{ type: 'text', text: 'late' }] }
    }, 60),
    {},
    ctx(),
  )
  assert.equal(r.isError, true)
  assert.match(textOf(r), /took longer than/)
  assert.equal(aborted, true)
})

test('pausableDeadline: paused time does not count, nested pauses, resume is idempotent', async () => {
  let fired = 0
  const d = pausableDeadline(80, 'late', () => fired++)
  const outcome = d.expired.catch((e: Error) => e.message)
  await sleep(40)
  const r1 = d.pause()
  const r2 = d.pause()
  await sleep(120)
  r1()
  r1()
  await sleep(60)
  assert.equal(fired, 0, 'still paused by the second holder')
  r2()
  await sleep(20)
  assert.equal(fired, 0, 'about 40 ms were left')
  await sleep(60)
  assert.equal(fired, 1)
  assert.equal(await outcome, 'late')
  d.clear()
})

test('pauseDeadline is a no-op on a context without a deadline', () => {
  const resume = pauseDeadline(ctx())
  assert.equal(typeof resume, 'function')
  resume()
})
