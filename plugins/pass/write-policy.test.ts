import assert from 'node:assert/strict'
import { test } from 'node:test'
// @ts-expect-error plain JavaScript: it runs beside Proton's own
import { guardedRunner } from './pass-helper/write-policy.mjs'

/** Proton's program, the owner and the gate between them; `answer`: what the owner says */
function setup(answer: object = { action: 'decline' }, plan = 'free') {
  const ran: string[] = []
  const asked: { message: string }[] = []
  const run = async (args: string[]) => {
    if (args.join(' ') === 'user info --output json') return { stdout: JSON.stringify({ plan }) }
    ran.push(args.join(' '))
    return { stdout: 'done' }
  }
  const gate = guardedRunner(run, async (q: { message: string }) => (asked.push(q), answer)) as (args: string[]) => Promise<{ stdout: string }>
  return { gate, ran, asked }
}
const YES = { action: 'accept', content: { decision: 'Allow once' } }
const DELETE = ['item', 'delete', '--share-id', 's1', '--item-id', 'i1']

test('looking, adding and what can be undone goes through', async () => {
  const { gate, ran, asked } = setup()
  const free = [['--version'], ['vault', 'list', '--output', 'json'], ['item', 'view', '--item-id', 'i1'], ['item', 'create', 'login', '--title', 'Library'], ['item', 'trash', '--item-id', 'i1']]
  for (const args of free) assert.deepEqual(await gate(args), { stdout: 'done' })
  assert.deepEqual([ran.length, asked.length], [free.length, 0])
})

test('what is gone for good, changes who has access, or is new to igor asks, and only a yes does it', async () => {
  for (const args of [
    DELETE,
    ['vault', 'delete', '--vault-name', 'Home'],
    ['vault', 'member', 'remove', '--member-share-id', 'm1'],
    ['item', 'share', '--item-id', 'i1'],
    ['item', 'shred', '--item-id', 'i1'],
    ['vault', 'list', 'all'],
    ['--force', 'item', 'list'],
    [],
  ]) {
    for (const no of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept' }, { action: 'accept', content: { decision: 'Deny' } }]) {
      const { gate, ran, asked } = setup(no)
      await assert.rejects(gate(args), /not approved; nothing was changed/, args.join(' '))
      assert.deepEqual([ran, asked.length], [[], 1])
    }
    const { gate, ran } = setup(YES)
    await gate(args)
    assert.deepEqual(ran, [args.join(' ')])
  }
})

test('the question says what it is about, and no secret', async () => {
  const { gate, asked } = setup(YES)
  await gate([...DELETE, '--password', 'made-up'])
  assert.match(asked[0]!.message, /item delete[^]*share-id: s1\nitem-id: i1$/)
})

test('a change to an item asks unless the plan keeps what was there', async () => {
  const update = ['item', 'update', '--item-id', 'i1', '--field', 'password=made-up']
  for (const [plan, asks] of [
    ['Unlimited', 0],
    ['Pass Plus', 0],
    ['free', 1],
    ['something new', 1],
  ] as const) {
    const { gate, ran, asked } = setup(YES, plan)
    await gate(update)
    assert.deepEqual([asked.length, ran.length], [asks, 1], plan)
  }
})

test('it never runs other programs with the secrets', async () => {
  for (const args of [
    ['run', '--', 'env'],
    ['inject', '--in-file', 'a'],
  ]) {
    const { gate, ran, asked } = setup(YES)
    await assert.rejects(gate(args), /not enabled/)
    assert.deepEqual([ran, asked], [[], []])
  }
})
