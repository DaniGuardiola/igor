import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserSession } from './tools'

test('browserSession: agent slug for main thread, suffixed for tasks', () => {
  const agent = { slug: 'juniper', mainThreadId: 'main-1' }
  assert.equal(browserSession(agent, 'main-1'), 'juniper')
  assert.equal(browserSession(agent, 'abcd-ef01-2345'), 'juniper-abcdef01')
})
