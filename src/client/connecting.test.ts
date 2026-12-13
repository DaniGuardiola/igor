import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FlowStep } from '@shared/types'
import { whereItIs } from './connecting'

const step: FlowStep = { n: 3, kind: 'you', title: 'Sign in to Proton', detail: null, progress: null, action: null, fields: [], choices: [], error: null }

test('a step from before this one started is not shown', () => {
  assert.deepEqual(whereItIs({ going: false, error: null }, step, false), { step: null, done: false })
  assert.deepEqual(whereItIs({ going: true, error: null }, step, false), { step, done: false })
})

test('without a step it is done, or it was stopped: never a wait for nothing', () => {
  assert.deepEqual(whereItIs({ going: true, error: null }, null, true), { step: null, done: true })
  assert.equal(whereItIs({ going: true, error: null }, null, false).step?.kind, 'failed')
  assert.equal(whereItIs({ going: false, error: 'Can’t reach igor.' }, null, true).step?.title, 'Can’t reach igor.')
})
