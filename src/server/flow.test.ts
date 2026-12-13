// Connecting an app step by step (flow.ts), without any app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Flow, FlowStopped } from './flow'

const make = (from = 0) => new Flow(from, () => {}, '', 1)

test('an answer goes to the step it is for, trimmed, and only once', async () => {
  const f = make(7)
  const asked = f.ask({
    title: 'Sign in',
    fields: [
      { key: 'user', label: 'Email', kind: 'text' },
      { key: 'password', label: 'Password', kind: 'secret' },
    ],
  })
  const n = f.step!.n
  assert.equal(n, 8)
  assert.equal(f.answer(n - 1, { user: 'x' }), false)
  assert.equal(f.answer(n, { user: ' sam@example.com ', password: ' p ', other: 'x' }), true)
  assert.deepEqual(await asked, { user: 'sam@example.com', password: ' p ' })
  assert.equal(f.answer(n, { user: 'again' }), false)
  // busy until the next step, with nothing of what was typed
  assert.equal(f.step!.kind, 'working')
  assert.doesNotMatch(JSON.stringify(f.step), /sam@|" p "/)
})

test('a file is answered as it is, with its name beside it', async () => {
  const f = make()
  const asked = f.ask({ title: 'Your key', fields: [{ key: 'pem', label: 'Key file', kind: 'file' }] })
  assert.equal(f.answer(f.step!.n, { pem: 'a key\n', pemName: 'app.pem', other: 'x' }), true)
  assert.deepEqual(await asked, { pem: 'a key\n', pemName: 'app.pem' })
})

test('a choice is an answer of its own', async () => {
  const f = make()
  const asked = f.ask({ title: 'Its recovery key', fields: [{ key: 'key', label: 'Key', kind: 'secret' }], choices: [{ id: 'none', label: 'I don’t have it' }] })
  assert.equal(f.answer(f.step!.n, { choice: 'none', key: 'half' }), true)
  assert.deepEqual(await asked, { choice: 'none' })
  void f.ask({ title: 'Which?', choices: [{ id: 'a', label: 'A' }] }).catch(() => {})
  assert.equal(f.answer(f.step!.n, { choice: 'b' }), false)
  f.stop()
})

test('until looks by itself, and shows nothing when there is nothing to wait for', async () => {
  const f = make()
  await f.until({ title: 'Open it' }, () => true)
  assert.equal(f.step, null)
  let open = 0
  const done = f.until({ title: 'Open it', action: { label: 'Open', run: async () => (open = 1) } }, () => open === 1)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(f.step!.kind, 'you')
  assert.deepEqual(f.step!.action, { label: 'Open', url: null })
  assert.equal(await f.perform(f.step!.n), true)
  await done
})

test('cancelling ends whatever it waits for', async () => {
  const a = make()
  const asked = a.ask({ title: 'Sign in', fields: [] })
  a.stop()
  await assert.rejects(asked, FlowStopped)
  assert.throws(() => a.working('More'), FlowStopped)
  const b = make()
  const waiting = b.until({ title: 'Open it' }, () => false)
  await new Promise((r) => setTimeout(r, 5))
  b.stop()
  await assert.rejects(waiting, FlowStopped)
})

test('progress is the same step, and only said when it can be seen', () => {
  let news = 0
  const f = new Flow(0, () => news++, '', 1)
  f.working('Getting it', 0.101)
  f.working('Getting it', 0.102)
  assert.equal(news, 1)
  const n = f.step!.n
  f.working('Getting it', 0.2)
  assert.equal(news, 2)
  assert.equal(f.step!.n, n)
  f.fail(new Error('No internet.'))
  assert.equal(f.step!.kind, 'failed')
  assert.equal(f.step!.title, 'No internet.')
})

test('asked again because something was wrong, what was typed is still there (a password is not)', async () => {
  const f = make()
  const fields = [
    { key: 'user', label: 'Email', kind: 'text' as const },
    { key: 'password', label: 'Password', kind: 'secret' as const },
  ]
  const first = f.ask({ title: 'Sign in', fields })
  f.answer(f.step!.n, { user: 'sam', password: 'nope' })
  await first
  void f.ask({ title: 'Sign in', fields, error: 'Not right.' }).catch(() => {})
  assert.deepEqual(
    f.step!.fields.map((x) => x.value),
    ['sam', undefined],
  )
  void f.ask({ title: 'Sign in', fields: [{ ...fields[0], value: '' }], error: 'Not right.' }).catch(() => {})
  assert.equal(f.step!.fields[0].value, '', 'unless it is to start empty')
  f.stop()
})
