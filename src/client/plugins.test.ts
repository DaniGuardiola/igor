import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ConnectorInfo, ConnectorTool, ToolEffect, ToolPolicy } from '@shared/types'
import { found, isYours, lineOf, needsYou, policyOf, steady, todoOf, toolGroups, updateSays } from './plugins'

const link = { via: 'Tides', account: 'Porto', extra: '3 places', fix: null, again: 'Use another account', step: null }
const plugin = (more: Partial<ConnectorInfo> = {}): ConnectorInfo => ({
  id: 'tides',
  name: 'Tides',
  description: 'High and low water.',
  icon: null,
  state: 'ready',
  stateDetail: null,
  toolCount: 1,
  custom: false,
  by: null,
  source: null,
  version: '1.0.0',
  unofficial: false,
  try: null,
  update: null,
  link,
  ...more,
})

test('a row says as whom, or what’s wrong, and has a button only when there’s something to do', () => {
  const says = (more: Partial<ConnectorInfo>) => {
    const c = plugin(more)
    return [lineOf(c), todoOf(c)?.label ?? null, isYours(c) && needsYou(c)]
  }
  assert.deepEqual(says({}), ['Porto · 3 places', null, false])
  assert.deepEqual(says({ state: 'disabled' }), ['High and low water.', 'Connect', false])
  assert.deepEqual(says({ state: 'needs_setup', stateDetail: 'Signed out.', link: { ...link, fix: { kind: 'connect', label: 'Sign in again' } } }), ['Signed out.', 'Sign in again', true])
  assert.deepEqual(says({ state: 'error', stateDetail: 'No answer.' }), ['No answer.', 'Try again', true])
  assert.deepEqual(says({ state: 'error', stateDetail: 'Stopped.', link: { ...link, fix: { kind: 'disconnect', label: 'Disconnect' } } }), ['Stopped.', null, true])
  assert.deepEqual(says({ stateDetail: 'Ends on Friday.', link: { ...link, fix: { kind: 'connect', label: 'Sign in again' } } }), ['Ends on Friday.', 'Sign in again', true])
  assert.deepEqual(says({ update: ['Can now delete place', 'Talks to x.example.com'] }), ['Can now delete place', 'Review', true])
  assert.deepEqual(says({ custom: true, link: undefined }), ['Connected', null, false])
  assert.deepEqual(says({ custom: true, link: undefined, state: 'disabled' }), ['Off', null, false])
})

test('an update says what it can do more', () => {
  assert.deepEqual(updateSays('Tides', ['Can now delete place', 'Talks to x.example.com']), ['Tides can now delete place', 'Talks to x.example.com'])
  assert.deepEqual(updateSays('Tides', ['Talks to x.example.com']), ['Tides now talks to x.example.com'])
})

test('searching looks in the name, the line, the category and the maker', () => {
  const p = { name: 'Café Finder', description: 'Where to have one.', category: 'travel', by: 'acme' }
  for (const q of ['', 'cafe', 'CAFÉ', 'one find', 'travel', 'acme  where']) assert.ok(found(q, p), q)
  assert.ok(!found('cafe hotel', p))
})

test('what’s looked at stays in its place', () => {
  assert.deepEqual(steady([], ['b', 'a']), ['b', 'a'])
  assert.deepEqual(steady(['b', 'a', 'c'], ['a', 'b', 'c']), ['b', 'a', 'c'], 'b works again')
  assert.deepEqual(steady(['b', 'a', 'c'], ['a', 'c']), ['a', 'c'])
  assert.deepEqual(steady(['b', 'a'], ['new', 'a', 'next', 'b']), ['new', 'b', 'a', 'next'])
})

test('tools by what happens, and what most of them are set to', () => {
  const tool = (name: string, effect: ToolEffect, policy: ToolPolicy = 'default'): ConnectorTool => ({ name, label: name, description: '', effect, policy })
  const groups = toolGroups([tool('delete', 'destructive'), tool('find', 'read'), tool('send', 'external'), tool('pay', 'money')])
  assert.deepEqual(
    groups.map((g) => [g.title, g.tools.map((t) => t.name)]),
    [
      ['Looks things up', ['find']],
      ['Sends, pays and deletes', ['send', 'pay', 'delete']],
    ],
  )
  assert.equal(toolGroups([tool('send', 'external')])[0]!.title, 'Sends')
  assert.equal(policyOf([tool('a', 'write', 'ask'), tool('b', 'write', 'ask'), tool('c', 'write')]), 'ask')
  assert.equal(policyOf([tool('a', 'write', 'off'), tool('b', 'write')]), 'default')
})
