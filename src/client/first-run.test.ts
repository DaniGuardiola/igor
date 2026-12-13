import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRemembered } from './remembered'
import { firstRunSearch, stepFor, STEPS } from './first-run'
import { setHost } from './host'
import { suggestionsFor } from './suggestions'

test('the address says which step, and what is open in it', () => {
  assert.deepEqual(firstRunSearch({}), {})
  assert.deepEqual(firstRunSearch({ step: 'you' }), {}, 'the first one has nothing in the address')
  assert.deepEqual(firstRunSearch({ step: 'connections', open: 'drive' }), { step: 'connections', open: 'drive' })
  assert.deepEqual(firstRunSearch({ step: 'assistant', open: 'drive' }), { step: 'assistant' }, 'nothing opens there')
  assert.deepEqual(firstRunSearch({ open: 'claude' }), { open: 'claude' }, 'a later assistant, with no provider yet')
  assert.deepEqual(firstRunSearch({ step: 'nope', open: '../x' }), {})
})

test('a step waits for the names before it', () => {
  for (const s of STEPS) {
    assert.equal(stepFor(s, '', 'Juniper'), 'you')
    assert.equal(stepFor(s, 'Sam', ' '), s === 'you' ? 'you' : 'assistant')
    assert.equal(stepFor(s, 'Sam', 'Juniper'), s)
  }
})

test('what was typed comes back as it was left, and if it’s broken, blank', () => {
  let kept: string | null = null
  setHost({
    address: '',
    headers: () => ({}),
    awake: () => true,
    onAwake: () => () => {},
    error: () => {},
    undo() {},
    removed() {},
    cache: null,
    store: { get: () => kept, set: (_, v) => void (kept = v) },
  })
  const blank = { name: '', job: '' }
  assert.deepEqual(readRemembered('x', blank), blank)
  kept = '{"name":"Juni"}'
  assert.deepEqual(readRemembered('x', blank), { name: 'Juni', job: '' }, 'what a newer igor added is blank')
  kept = '{"name'
  assert.deepEqual(readRemembered('x', blank), blank)
})

test('first things to ask: the morning comes first with mail or a calendar', () => {
  const MORNING = 'Every weekday at 8, tell me what needs me today'
  const of = (...connectors: string[]) => suggestionsFor({ connectors })
  assert.deepEqual(of('mail'), [MORNING, 'Anything in my inbox I should deal with?', 'Remind me tomorrow at 6 to …'])
  assert.deepEqual(of('calendar'), [MORNING, 'What’s on my calendar today?', 'Remind me tomorrow at 6 to …'])
  assert.deepEqual(of('googlecalendar', 'email', 'beeper'), [MORNING, 'What’s on my calendar today?', 'Anything in my inbox I should deal with?'])
  assert.deepEqual(of('local-files'), ['Remind me tomorrow at 6 to …'], 'not every “cal” is a calendar')
  assert.deepEqual(of(), ['Remind me tomorrow at 6 to …'])
})
