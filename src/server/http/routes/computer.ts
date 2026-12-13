// The computer, and taking it over. Its panels are in computer-api.ts.
import type { Hono } from 'hono'
import { z } from 'zod'
import { bus } from '../../bus'
import { logger } from '../../log'
import type { Services } from '../../services'
import { withView } from '../computer-api'
import { withTimeout } from '../../timeout'
import { HttpError, json, notFound } from './common'

const log = logger('http')

export function computerRoutes(api: Hono, s: Services) {
  const checkComputer = () => withTimeout(s.computer.status(), 15_000, 'Checking the computer')
  api.get('/computer', async (c) => c.json(withView(c, await checkComputer())))
  api.post('/computer/start', async (c) => {
    // starting can take minutes (first image build): wait a little, then report whatever state it's in
    // the owner asked: a failed image is retried now instead of on its back-off
    const starting = s.computer.ensureRunning({ retryImage: true })
    starting.catch((e) => log.warn('computer did not start', e))
    await Promise.race([starting.catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
    bus.publish({ type: 'computer.changed' })
    return c.json(withView(c, await checkComputer()))
  })
  api.post('/computer/rollback', async (c) => {
    try {
      return c.json(withView(c, await s.computer.rollback()))
    } catch (e) {
      throw new HttpError(409, (e as Error)?.message || 'Couldn’t go back to the previous computer image.')
    }
  })
  api.post('/computer/apply-vm-config', async (c) => {
    try {
      return c.json(withView(c, await s.computer.applyVmConfig()))
    } catch (e) {
      throw new HttpError(409, (e as Error)?.message || 'Couldn’t apply the VM settings.')
    }
  })
  api.get('/takeovers/:token', (c) => {
    const t = s.computer.takeover(c.req.param('token'))
    if (!t) throw notFound('Takeover')
    return c.json(t)
  })
  api.post('/takeovers/:token/done', async (c) => {
    const body = await json(c.req, z.object({ note: z.string().max(4000).optional(), outcome: z.enum(['done', 'cant']) }))
    const t = await s.computer.finishTakeover(c.req.param('token'), body.outcome, body.note)
    if (!t) throw notFound('Takeover')
    return c.json(t)
  })
}
