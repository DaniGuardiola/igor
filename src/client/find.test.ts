import assert from 'node:assert/strict'
import { test } from 'node:test'
import { find } from './find'

const all = [
  { name: 'Juniper' },
  { name: 'Otto' },
  { name: 'Juniper: Later', words: 'reminders schedules' },
  { name: 'Juniper: Todos', words: 'tasks' },
  { name: 'Juniper: Settings', words: 'memory model' },
  { name: 'Health', words: 'computer disk' },
  { name: 'Proton Mail', words: 'email' },
  { name: 'Gmail', words: 'email google' },
  { name: 'Voice notes', words: 'settings microphone' },
  { name: 'Café Über', words: '' },
]
const names = (query: string) => find(all, query).map((f) => f.name)

test('words are found by how they begin, names before other words', () => {
  assert.deepEqual(names('juniper settings'), ['Juniper: Settings'])
  assert.deepEqual(names('todo'), ['Juniper: Todos'])
  assert.deepEqual(names('mail'), ['Proton Mail'])
  assert.deepEqual(names('settings'), ['Juniper: Settings', 'Voice notes'])
  assert.deepEqual(names('jun'), ['Juniper', 'Juniper: Later', 'Juniper: Todos', 'Juniper: Settings'])
  assert.deepEqual(names('set jun'), ['Juniper: Settings'])
})

test('accents and capitals don’t matter; letters in the middle don’t count', () => {
  assert.deepEqual(names('CAFE ub'), ['Café Über'])
  assert.deepEqual(names('oice'), [])
  assert.deepEqual(names('jnpr'), [])
  assert.deepEqual(names(' - '), [])
})
