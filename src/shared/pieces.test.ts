import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { asPieces, pieces, whole } from './pieces'

describe('pieces', () => {
  test('a paragraph is a message', () => {
    assert.deepEqual(pieces('Done.\n\nThe table is for 21:00.\n\n\nWant a reminder?'), ['Done.', 'The table is for 21:00.', 'Want a reminder?'])
    assert.deepEqual(pieces('One line\nand the next'), ['One line\nand the next'])
    assert.deepEqual(pieces('  \n\n'), [])
  })

  test('what leads into something stays with it', () => {
    assert.deepEqual(pieces('## Monday\n\nFree until 10.\n\nThen the call.'), ['## Monday\n\nFree until 10.', 'Then the call.'])
    assert.deepEqual(pieces('Two options:\n\n- Corner Bistro\n- Harbour Kitchen\n\nI’d pick the first.'), ['Two options:\n\n- Corner Bistro\n- Harbour Kitchen', 'I’d pick the first.'])
  })

  test('a list stays whole, even with room between its items', () => {
    assert.deepEqual(pieces('1. Call them\n\n2. Pay\n\n   by card\n\nThat’s it.'), ['1. Call them\n\n2. Pay\n\n   by card', 'That’s it.'])
    assert.deepEqual(pieces('Sure.\n\n- a\n- b'), ['Sure.', '- a\n- b'])
  })

  test('code stays whole, also in a longer fence, and keeps its indent', () => {
    const four = '````md\n```\nin it\n\nstill\n```\n````'
    assert.deepEqual(pieces(`${four}\n\nAfter.`), [four, 'After.'])
    assert.deepEqual(pieces('Run:\n\n    npm i'), ['Run:\n\n    npm i'])
    assert.deepEqual(pieces('A.\n\n\u200B\n\nB.'), ['A.', 'B.'])
  })

  test('code stays whole', () => {
    const code = '```\nline one\n\nline three\n```'
    assert.deepEqual(pieces(`Here:\n\n${code}\n\nRun it.`), [`Here:\n\n${code}`, 'Run it.'])
    assert.deepEqual(pieces('```\nnot closed\n\nyet'), ['```\nnot closed\n\nyet'])
  })

  test('parts: each text becomes its messages, the rest stays', () => {
    const tool = { type: 'tool' as const, toolCallId: 't', name: 'x', args: '', status: 'done' as const }
    assert.deepEqual(asPieces([{ type: 'text', text: 'a\n\nb' }, tool, { type: 'text', text: 'c', private: true }]), [
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
      tool,
      { type: 'text', text: 'c', private: true },
    ])
  })
})

test('while it’s written: what’s whole', () => {
  assert.deepEqual(whole('I fou'), [])
  assert.deepEqual(whole('I found two.\n'), [])
  assert.deepEqual(whole('I found two.\n\nThe fir'), ['I found two.'])
  assert.deepEqual(whole('Done.\n\n- a\n\n-'), ['Done.'])
  assert.deepEqual(whole('Done.\n\n- a\n\nThat'), ['Done.', '- a'])
  assert.deepEqual(whole('Two:\n\nA'), [])
  assert.deepEqual(whole('```\nx\n\ny'), [])
})
