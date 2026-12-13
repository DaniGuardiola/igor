import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { QueryClient } from '@tanstack/react-query'
import type { Todo } from '@shared/types'
import { setHost } from './host'
import { newTodos, unsentTodos } from './new-todos'
import { planActions } from './plans'
import { keys } from './queries'
import { saved } from './saving'

// ---- an igor with a few todos, on a line where each request waits to be let through ---------------------

let there: Todo[]
let line: { what: string; go(): void; fail(): void }[]
let store: Map<string, string>
let told: string[]
let qc: QueryClient
const realFetch = globalThis.fetch
after(() => void (globalThis.fetch = realFetch))

const todo = (id: string): Todo => ({ id, agentId: 'a', text: id, due: null, done: false, createdAt: '2026-12-13T08:00:00.000Z', doneAt: null })
const key = keys.todos('a')
const shown = () => qc.getQueryData<Todo[]>(key)!.map((t) => (t.done ? `${t.text} ✓` : t.text))
const tick = () => new Promise((r) => setTimeout(r))

beforeEach(() => {
  there = [todo('milk'), todo('eggs'), todo('tea')]
  line = []
  told = []
  store = new Map()
  setHost({
    address: 'http://igor.test',
    headers: () => ({}),
    awake: () => true,
    onAwake: () => () => {},
    error: (m) => void told.push(m),
    undo() {},
    removed() {},
    cache: null,
    store: { get: (k) => store.get(k) ?? null, set: (k, v) => void (v === null ? store.delete(k) : store.set(k, v)) },
  })
  qc = new QueryClient()
  qc.setQueryData(key, there)
  globalThis.fetch = ((url: string, { method, body }: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const given = JSON.parse(String(body))
      const id = given.id ?? url.split('/').at(-1)
      line.push({
        what: `${method} ${given.text ?? id}`,
        fail: () => reject(new TypeError('offline')),
        go() {
          const it = { ...(there.find((t) => t.id === id) ?? todo(id)), ...given }
          there = [...there.filter((t) => t.id !== id), it]
          resolve(Response.json(it))
        },
      })
    })) as typeof fetch
})

test('two added quickly on a bad line: the one that failed waits to be tried again, and is there once', async () => {
  const todos = newTodos(qc, 'a')
  todos.add({ text: 'bread', due: null })
  todos.add({ text: 'jam', due: null })
  await tick()
  assert.deepEqual(
    unsentTodos('a').map((t) => [t.text, t.error]),
    [
      ['bread', null],
      ['jam', null],
    ],
  )
  line[0].fail()
  line[1].go()
  await tick()
  assert.deepEqual(shown(), ['milk', 'eggs', 'tea', 'jam'])
  const [bread, ...more] = unsentTodos('a')
  assert.equal(more.length, 0)
  assert.ok(bread.text === 'bread' && bread.error)
  assert.match(store.get('igor.todos.a')!, /bread/, 'also after a reload')
  assert.deepEqual(told, [], 'it says so itself')

  todos.retry(bread)
  await tick()
  line[2].go()
  await tick()
  assert.deepEqual(shown(), ['milk', 'eggs', 'tea', 'jam', 'bread'])
  assert.equal(there.find((t) => t.text === 'bread')!.id, bread.id)
  assert.deepEqual([unsentTodos('a'), store.size], [[], 0])
})

test('two ticked quickly, one after the other at igor: only what failed is taken back', async () => {
  const { changeTodo } = planActions(qc, 'a')
  const both = [changeTodo(there[0], { done: true }), changeTodo(there[1], { done: true })]
  await tick()
  assert.deepEqual(shown(), ['milk ✓', 'eggs ✓', 'tea'])
  assert.equal(line.length, 1)
  let isRead = false
  void saved(key).then(() => (isRead = true))
  line[0].fail()
  await tick()
  assert.deepEqual(shown(), ['milk', 'eggs ✓', 'tea'])
  assert.equal(isRead, false, 'the list isn’t read while one is on its way')
  line[1].go()
  assert.deepEqual(await Promise.all(both), [false, true])
  await tick()
  assert.ok(isRead)
  assert.equal(told.length, 1)
})

test('one changed while the assistant deletes it: gone again when igor says so, and never half of one', async () => {
  const milk = there[0]
  qc.setQueryData(key, there.slice(1))
  const changed = planActions(qc, 'a').changeTodo(milk, { text: 'oat milk' })
  await tick()
  assert.deepEqual(qc.getQueryData<Todo[]>(key)!.at(-1), { ...milk, text: 'oat milk' })
  line[0].fail()
  assert.equal(await changed, false)
  assert.deepEqual(shown(), ['eggs', 'tea'])
})
