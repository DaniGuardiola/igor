import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readDraft, writeDraft } from './draft'
import { setHost } from './host'

test('a draft comes back as it was left, also one from when only its text was kept', () => {
  const store = new Map<string, string | null>()
  setHost({
    address: '',
    headers: () => ({}),
    awake: () => true,
    onAwake: () => () => {},
    error: () => {},
    undo() {},
    removed() {},
    cache: null,
    store: { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v) },
  })
  const none = { text: '', files: [], reply: null }
  assert.deepEqual(readDraft('t'), none)
  const draft = { ...none, text: 'Book the ferry', files: [{ id: 'f', name: 'a.txt', mime: 'text/plain', size: 1 }] }
  writeDraft('t', draft)
  assert.deepEqual(readDraft('t'), draft)
  const answer = { ...draft, reply: { type: 'reply' as const, messageId: 'a1', mine: false, text: 'Where to?' } }
  writeDraft('t', answer)
  assert.deepEqual(readDraft('t'), answer)
  store.set('igor.draft.t', JSON.stringify({ ...draft, reply: { who: 'Juniper', text: 'Where to?' } }))
  assert.deepEqual(readDraft('t'), draft, 'from when a reply was only words')
  for (const text of ['half a thought', '42', '"quoted"', '{"a":1}', 'null']) {
    store.set('igor.draft.t', text)
    assert.deepEqual(readDraft('t'), { ...none, text })
  }
})
