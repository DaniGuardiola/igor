// A new assistant with a Matrix account.
import { makeServices, waitFor } from '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixAccountError } from '../channels/matrix/errors'

const ADA = { name: 'Ada', description: '', instructions: '', brain: 'claude' as const, matrixBotId: 'matrix-1' }
const text = (m: { parts: { type: string; text?: string }[] }) => m.parts.map((p) => p.text ?? '').join('')

test('its first words go to Matrix, too, and only those', async () => {
  const k = makeServices()
  try {
    const ada = await k.s.agents.create({ ...ADA, hello: true })
    await waitFor(() => k.matrix.sent.length > 0 && !k.s.conversation.isRunning(ada.mainThreadId))
    const { messages } = k.s.threads.messages(ada.mainThreadId, { limit: 10 })
    assert.deepEqual(
      k.matrix.sent.map((o) => [o.agentId, o.message.id]),
      [[ada.id, messages[0].id]],
    )
    await k.s.conversation.post(ada.mainThreadId, { text: 'hi', source: 'web' })
    await waitFor(() => !k.s.conversation.isRunning(ada.mainThreadId))
    assert.equal(k.matrix.sent.length, 1)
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
