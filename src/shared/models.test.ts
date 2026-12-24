import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultFrom, modelLabel } from './models'

const listed = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6' },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' },
]

test('a model the brain no longer lists still gets a name', () => {
  assert.equal(modelLabel(listed, 'claude-sonnet-5-6'), 'Claude Sonnet 5.6')
  assert.equal(modelLabel(listed, 'claude-opus-5-5'), 'Claude Opus 5.5')
  assert.equal(modelLabel(undefined, 'gpt-6-luna'), 'gpt-6-luna')
})

test('the default is the setting while listed, otherwise the newest', () => {
  assert.equal(defaultFrom(listed, 'claude-sonnet-5-6'), 'claude-sonnet-5-6')
  assert.equal(defaultFrom(listed, 'claude-opus-5-5'), 'claude-opus-5-6')
  assert.equal(defaultFrom([], 'claude-opus-5-5'), 'claude-opus-5-5')
})
