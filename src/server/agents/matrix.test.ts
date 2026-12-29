// A new assistant with a Matrix account.
import { makeServices, waitFor } from '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixAccountError } from '../channels/matrix/errors'

const ADA = { name: 'Ada', description: '', instructions: '', brain: 'claude' as const, matrixBotId: 'matrix-1' }
/** what it told the owner, without the turns it came from */
const told = (k: ReturnType<typeof makeServices>, threadId: string) =>
  k.s.threads.messages(threadId, { limit: 10 }).messages.filter((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'text' && !p.private))
const text = (m: { parts: { type: string; text?: string }[] }) => m.parts.map((p) => p.text ?? '').join('')

test('its first words go to Matrix, too, and so does every reply to the owner', async () => {
  const k = makeServices()
  try {
    const ada = await k.s.agents.create({ ...ADA, hello: true })
    await waitFor(() => k.matrix.sent.length > 0 && !k.s.conversation.isRunning(ada.mainThreadId))
    const [hello] = told(k, ada.mainThreadId)
    assert.deepEqual(
      k.matrix.sent.map((o) => [o.agentId, o.message.id]),
      [[ada.id, hello.id]],
    )
    await k.s.conversation.post(ada.mainThreadId, { text: 'hi', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(ada.mainThreadId))
    const all = told(k, ada.mainThreadId)
    assert.deepEqual([all.length, text(all[1])], [2, 'You said: hi'])
    assert.deepEqual(
      k.matrix.sent.map((o) => o.message.id),
      [hello.id, all[1].id],
      'a question asked in the app is answered on Matrix too',
    )
  } finally {
    await k.dispose()
  }
})

test('a chat on Matrix that opens after it said hello gets a hello of its own, not the same words again', async () => {
  const k = makeServices()
  k.matrix.room = false
  try {
    const ada = await k.s.agents.create({ ...ADA, hello: true })
    await waitFor(() => k.s.threads.messages(ada.mainThreadId, { limit: 10 }).messages.length > 0 && !k.s.conversation.isRunning(ada.mainThreadId))
    assert.equal(k.matrix.sent.length, 0, 'no chat there yet')
    const [first] = told(k, ada.mainThreadId)

    k.matrix.room = true
    await k.s.agents.helloOnMatrix(ada.id)
    await waitFor(() => k.matrix.sent.length > 0 && !k.s.conversation.isRunning(ada.mainThreadId))
    const messages = told(k, ada.mainThreadId)
    assert.equal(messages.length, 2, 'one thread: the hello for Matrix shows in igor too')
    assert.deepEqual(
      k.matrix.sent.map((o) => o.message.id),
      [messages[1]!.id],
    )
    assert.notEqual(messages[1]!.id, first.id)
  } finally {
    await k.dispose()
  }
})

test('a new chat on Matrix before it has said anything gets no extra hello', async () => {
  const k = makeServices()
  try {
    const ada = await k.s.agents.create(ADA)
    await k.s.agents.helloOnMatrix(ada.id)
    assert.equal(k.s.conversation.isRunning(ada.mainThreadId), false)
    assert.equal(k.s.threads.messages(ada.mainThreadId, { limit: 10 }).messages.length, 0)
  } finally {
    await k.dispose()
  }
})

test('when its account can’t be attached it is made all the same, and its chat says so', async () => {
  const k = makeServices()
  k.matrix.attach = async () => {
    throw new MatrixAccountError('Otto already uses that Matrix account.', 409)
  }
  try {
    const ada = await k.s.agents.create(ADA)
    assert.deepEqual(k.s.threads.messages(ada.mainThreadId, { limit: 10 }).messages.map(text), ['Ada isn’t on Matrix. Otto already uses that Matrix account.'])
  } finally {
    await k.dispose()
  }
})
