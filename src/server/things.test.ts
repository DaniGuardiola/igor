import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findThings, type Has } from './things'

const as = <T>(x: unknown) => x as T
const mine = (has: Partial<Has>): Has => ({ agent: { id: 'a', slug: 'wren' }, schedules: [], watches: [], todos: [], tasks: [], notes: [], ...has })

test('what an assistant keeps track of is found by name, accents and case either way', () => {
  const all = [
    mine({
      schedules: as([{ id: 's1', title: 'Call the café' }]),
      watches: as([{ id: 'w1', description: 'New cafes nearby' }]),
      todos: as([
        { id: 't1', text: 'Pay the Café' },
        { id: 't2', text: 'Milk' },
      ]),
      // a run of what's planned is on its page
      tasks: as([
        { id: 'r1', title: 'Call the café', from: { id: 's1' } },
        { id: 'r2', title: 'Compare cafés', from: null },
      ]),
    }),
  ]
  assert.deepEqual(
    findThings('cafe', all).map((t) => t.href),
    ['/a/wren?panel=todos', '/a/wren?panel=later&open=s1', '/a/wren?panel=later&open=w1', '/a/wren/t/r2'],
  )
  assert.deepEqual(findThings('  ', all), [])
})

test('a note with it in its title comes before one with it inside, and a shared one comes once', () => {
  const notes: Has['notes'] = as([
    { path: 'shared/USER.md', title: 'About you' },
    { path: 'shared/memory/ferry.md', title: 'Ferry times' },
  ])
  const found = findThings('ferry', [mine({ notes }), mine({ agent: { id: 'b', slug: 'otto' }, notes })])
  assert.deepEqual(
    found.map((t) => [t.agentId, t.href]),
    [
      ['a', '/a/wren/settings/memory?note=shared%2Fmemory%2Fferry.md'],
      ['a', '/settings/you'],
    ],
  )
})
