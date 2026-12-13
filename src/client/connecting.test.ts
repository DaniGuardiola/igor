import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FlowStep } from '@shared/types'
import { stepToShow, whereItIs } from './connecting'

const step: FlowStep = { n: 3, kind: 'you', title: 'Sign in to Proton', detail: null, progress: null, action: null, code: null, fields: [], choices: [], error: null }

test('a step from before this one started is not shown', () => {
  assert.deepEqual(whereItIs({ going: false, error: null }, step, false), { step: null, done: false })
  assert.deepEqual(whereItIs({ going: true, error: null }, step, false), { step, done: false })
})

test('without a step it is done, or it was stopped: never a wait for nothing', () => {
  assert.deepEqual(whereItIs({ going: true, error: null }, null, true), { step: null, done: true })
  assert.equal(whereItIs({ going: true, error: null }, null, false).step?.kind, 'failed')
  assert.equal(whereItIs({ going: false, error: 'Can’t reach igor.' }, null, true).step?.title, 'Can’t reach igor.')
})

test('what igor does is only said when it takes a moment, and a question stays while its answer is looked at', () => {
  const ask: FlowStep = { ...step, kind: 'ask', title: 'Sign in' }
  const same: FlowStep = { ...step, kind: 'working', title: 'Sign in' }
  const other: FlowStep = { ...step, kind: 'working', title: 'Getting Tides' }
  assert.deepEqual(stepToShow(null, other, false), { step: null, checking: false })
  assert.deepEqual(stepToShow(null, other, true), { step: other, checking: false })
  assert.deepEqual(stepToShow(ask, same, true), { step: ask, checking: true })
  assert.deepEqual(stepToShow(ask, other, false), { step: ask, checking: true })
  assert.deepEqual(stepToShow(ask, other, true), { step: other, checking: false })
  assert.deepEqual(stepToShow(other, same, false), { step: same, checking: false })
  assert.deepEqual(stepToShow(step, null, false), { step: null, checking: false })
})
