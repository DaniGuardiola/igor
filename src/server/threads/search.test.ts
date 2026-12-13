// Finding what was said, and opening a chat where it was.
import { makeServices, newAgent } from './testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessagePart } from '@shared/types'
import { excerpt, searchWords } from './visible'

type Kit = ReturnType<typeof makeServices>
const write = (k: Kit, threadId: string, text: string, more: Partial<{ role: 'user' | 'assistant' | 'system'; parts: MessagePart[]; context: string }> = {}) =>
  k.s.threads.addMessage({ threadId, role: 'assistant', parts: [{ type: 'text', text }], source: 'web', runId: null, ...more })
const found = (k: Kit, q: string) => k.s.threads.search(q).map((h) => h.excerpt.map((p) => (p.hit ? `<${p.text}>` : p.text)).join(''))

test('search: every chat, newest first, by whole words and the start of the last one', async () => {
  const k = makeServices()
  try {
    const [juniper, otto] = [await newAgent(k.s, 'Juniper'), await newAgent(k.s, 'Otto')]
    const first = write(k, juniper.mainThreadId, 'Lunch with José at **Corner Bistro**, then the dentist.')
    write(k, otto.mainThreadId, 'the dentist called', { role: 'user' })
    const task = k.s.threads.createTask(otto.id, 'Errand', null)
    write(k, task.id, 'dentist in a task')
    write(k, juniper.mainThreadId, 'the dentist failed', { role: 'system' })

    const hits = k.s.threads.search('dentist')
    assert.deepEqual(
      hits.map((h) => [h.agentId, h.role]),
      [
        [otto.id, 'user'],
        [juniper.id, 'assistant'],
      ],
    )
    assert.deepEqual(hits[1], {
      threadId: juniper.mainThreadId,
      agentId: juniper.id,
      messageId: first.id,
      role: 'assistant',
      at: first.createdAt,
      excerpt: [
        { text: 'Lunch with José at Corner Bistro, then the ', hit: false },
        { text: 'dentist', hit: true },
        { text: '.', hit: false },
      ],
    })
    // by the name of a file
    write(k, otto.mainThreadId, '', { parts: [{ type: 'file', fileId: 'f', name: 'usage.csv', mime: 'text/csv', size: 1 }] })
    assert.deepEqual(found(k, 'usage.csv'), ['<usage>.<csv>'])
    // accents and case, either way round; the last word may be unfinished, the others not
    for (const q of ['jose', 'JOSÉ', 'lunch jos', 'José, bistro!', '"corner" (bistro']) assert.equal(found(k, q).length, 1, q)
    for (const q of ['lun with', 'bistro* AND x', 'NOT', '-', '"', '()', '***', '']) assert.deepEqual(found(k, q), [], q)
    assert.deepEqual(found(k, 'lunch bis'), ['<Lunch> with José at Corner <Bistro>, then the dentist.'])
    // decomposed, as a Mac writes file names
    write(k, otto.mainThreadId, 'Café at nine')
    assert.deepEqual(found(k, 'café'), ['<Café> at nine'])
    assert.deepEqual(found(k, 'cafe'), ['<Café> at nine'])
  } finally {
    await k.dispose()
  }
})

test('search: only what the owner can see, while an assistant recalls all of it', async () => {
  const k = makeServices()
  try {
    const { id, mainThreadId: t } = await newAgent(k.s)
    write(k, t, 'Booked.', {
      parts: [
        { type: 'text', text: 'the platypus can wait', private: true },
        { type: 'text', text: 'Booked for two.' },
      ],
    })
    write(k, t, 'any news?', { role: 'user', context: '[message from Platypus, another agent]' })
    write(k, t, '', { role: 'system', parts: [], context: 'Helper finished: platypus' })
    assert.deepEqual(found(k, 'platypus'), [])
    assert.deepEqual(found(k, 'booked platypus'), [])
    assert.equal(found(k, 'booked').length, 1)
    assert.equal(k.s.threads.recall(id, 'platypus').length, 3)
  } finally {
    await k.dispose()
  }
})

test('search: thirty at a time, down to the oldest, and notes in between don’t use them up', async () => {
  const k = makeServices()
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    for (let i = 0; i < 40; i++) {
      write(k, t, `walnut ${i}`)
      write(k, t, '', { parts: [{ type: 'text', text: 'walnut note', private: true }] })
    }
    const hits = found(k, 'walnut')
    assert.equal(hits.length, 30)
    const last = k.s.threads.search('walnut').at(-1)!
    assert.deepEqual(
      k.s.threads.search('walnut', last.messageId).map((h) => h.excerpt.map((p) => p.text).join('')),
      Array.from({ length: 10 }, (_, i) => `walnut ${9 - i}`),
    )
    assert.deepEqual([hits[0], hits[29]], ['<walnut> 39', '<walnut> 10'])
  } finally {
    await k.dispose()
  }
})

test('an excerpt of a long text is a piece around the first word, at whole words', () => {
  const text = `${'before '.repeat(40)}the dentist is at ten ${'after '.repeat(40)}dentist`
  const pieces = excerpt(text, ['dentist'])!
  const line = pieces.map((p) => p.text).join('')
  assert.ok(line.length <= 122, `${line.length}`)
  assert.match(line, /^…before .*the dentist is at ten after .*after…$/)
  assert.deepEqual(
    pieces.map((p) => p.hit),
    [false, true, false],
  )
  // at both ends
  assert.match(excerpt(`dentist ${'x '.repeat(200)}`, ['dentist'])![0].text, /^dentist$/)
  const end = excerpt(`${'x '.repeat(200)}dentist`, ['dentist'])!
  assert.deepEqual(end.at(-1), { text: 'dentist', hit: true })
  // one endless word
  assert.equal(
    excerpt('y'.repeat(500), ['yy'])!
      .map((p) => p.text)
      .join('').length,
    121,
  )
  assert.equal(excerpt('nothing here', ['dentist']), null)
  assert.deepEqual(searchWords('  what’s "up", José?! '), ['what', 's', 'up', 'José'])
})

test('a page around a message, at both ends and in the middle, and on from there to the newest', async () => {
  const k = makeServices()
  try {
    const { mainThreadId: t } = await newAgent(k.s)
    const all = Array.from({ length: 100 }, (_, i) => write(k, t, `${i}`))
    const around = (i: number) => {
      const { messages, hasMore, hasNewer } = k.s.threads.messages(t, { around: all[i].id })
      const index = messages.map((m) => all.findIndex((x) => x.id === m.id))
      assert.deepEqual(
        index,
        Array.from({ length: index.length }, (_, n) => index[0] + n),
      )
      return [index[0], index.at(-1), hasMore, hasNewer]
    }
    assert.deepEqual(around(50), [20, 80, true, true])
    assert.deepEqual(around(0), [0, 30, false, true])
    assert.deepEqual(around(30), [0, 60, false, true])
    assert.deepEqual(around(99), [69, 99, true, false])
    assert.deepEqual(around(69), [39, 99, true, false])

    let page = k.s.threads.messages(t, { around: all[10].id })
    const seen = page.messages.map((m) => m.id)
    while (page.hasNewer) {
      page = k.s.threads.messages(t, { after: page.messages.at(-1)!.createdAt, limit: 25 })
      assert.equal(page.hasMore, true)
      seen.push(...page.messages.map((m) => m.id))
    }
    assert.deepEqual(
      seen,
      all.map((m) => m.id),
    )
    assert.deepEqual(k.s.threads.messages(t, { after: all[99].createdAt }), { messages: [], hasMore: true, hasNewer: false })
    assert.equal(k.s.threads.messages(t).hasNewer, false)
    // someone else's message
    const other = await newAgent(k.s)
    assert.deepEqual(k.s.threads.messages(other.mainThreadId, { around: all[5].id }).messages, [])
  } finally {
    await k.dispose()
  }
})
