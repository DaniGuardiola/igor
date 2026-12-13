// The assistants’ Matrix accounts.
import type { Hono } from 'hono'
import { z } from 'zod'
import { MatrixAccountError } from '../../channels/matrix/errors'
import type { Services } from '../../services'
import { backPage } from '../back-page'
import { withTimeout } from '../../timeout'
import { homeOf, HttpError, json, stepNumber } from './common'

export function matrixRoutes(api: Hono, s: Services) {
  const matrixCall = async <T>(what: () => Promise<T>): Promise<T> => {
    try {
      return await what()
    } catch (e) {
      if (e instanceof MatrixAccountError) throw new HttpError(e.message === 'Matrix account not found.' ? 404 : e.status, e.message)
      throw e
    }
  }
  api.get('/matrix/accounts', (c) => c.json(s.matrix.accounts()))
  // adding one: it answers at once, each step comes as agents.changed
  api.get('/matrix/setup', (c) => c.json(s.matrix.setup.current()))
  api.post('/matrix/setup', async (c) => {
    const { origin, ...o } = await json(c.req, z.object({ origin: z.string().max(300), again: z.string().max(200).optional(), name: z.string().trim().min(1).max(100).optional() }))
    if (origin !== homeOf(c)) throw new HttpError(400, 'Open igor at its own address first.')
    return c.json(await matrixCall(async () => s.matrix.setup.start(origin, o)))
  })
  api.post('/matrix/setup/answer', async (c) => {
    const { n, values } = await json(c.req, z.object({ n: stepNumber, values: z.record(z.string().max(60), z.string().max(4_000)) }))
    return c.json(await matrixCall(async () => s.matrix.setup.answer(n, values)))
  })
  api.post('/matrix/setup/act', async (c) => {
    const { n } = await json(c.req, z.object({ n: stepNumber }))
    return c.json(await matrixCall(() => s.matrix.setup.act(n)))
  })
  api.delete('/matrix/setup', (c) => c.json(s.matrix.setup.cancel()))
  api.get('/matrix/setup/back/:key', (c) => backPage(s.matrix.setup.back(c.req.param('key'), c.req.query('loginToken') ?? '')))
  api.post('/matrix/accounts/:id/invite', async (c) => c.json(await matrixCall(() => withTimeout(s.matrix.invite(c.req.param('id')), 30_000, 'Inviting you'))))
  api.delete('/matrix/accounts/:id', async (c) => {
    await matrixCall(() => withTimeout(s.matrix.removeAccount(c.req.param('id')), 60_000, 'Removing the Matrix account'))
    return c.json({ ok: true })
  })
}
